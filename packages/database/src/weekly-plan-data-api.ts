import { randomUUID } from 'node:crypto';
import { RDSDataClient } from '@aws-sdk/client-rds-data';
import type {
  MealType,
  PlannedMealSnapshot,
  RecipeSnapshot,
  RecipeNutrition,
  RecipeNutritionProvenance,
} from '@macromap/contracts';
import { recipeNutritionProvenanceSchema } from '@macromap/contracts';
import type {
  GeneratedWeeklyPlan,
  GroceryNutritionMatch,
  GroceryRecipe,
  PlanningRecipe,
  StoredGroceryItem,
} from '@macromap/domain';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
} from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/aws-data-api/pg';
import type { DataApiDatabaseConfig } from './data-api.js';
import {
  accountIdentities,
  groceryLists,
  households,
  people,
  recipeIngredients,
  recipes,
  recipeSteps,
  recipeTags,
  weeklyPlans,
} from './schema.js';

const planningRecipeBatchSize = 250;

export interface WeeklyPlanContext {
  readonly people: ReadonlyArray<{
    readonly displayName: string;
    readonly id: string;
    readonly macroTargets: RecipeNutrition | null;
  }>;
  readonly recentDinnerRecipeIds: ReadonlyArray<string>;
  readonly recipes: ReadonlyArray<PlanningRecipe>;
  readonly snackReserve: number;
}

export type StoredWeeklyPlan = GeneratedWeeklyPlan & {
  readonly approvedAt: string | null;
  readonly generatedAt: string;
  readonly id: string;
  readonly status: 'draft' | 'approved';
  readonly version: number;
};

export interface StoredActiveGroceryList {
  readonly items: ReadonlyArray<StoredGroceryItem>;
  readonly planVersion: number;
  readonly version: number;
  readonly weekStart: string;
}

export interface StoredActiveWeek {
  readonly groceryList: StoredActiveGroceryList;
  readonly people: ReadonlyArray<{
    readonly displayName: string;
    readonly id: string;
  }>;
  readonly plan: StoredWeeklyPlan;
  readonly snapshots: ReadonlyArray<PlannedMealSnapshot>;
}

export interface ApprovedWeeklyPlanSummary {
  readonly approvedAt: string;
  readonly weekStart: string;
}

export class WeeklyPlanVersionConflictError extends Error {
  constructor() {
    super('This plan changed in another browser. Refresh it and try again.');
    this.name = 'WeeklyPlanVersionConflictError';
  }
}

export class WeeklyPlanApprovedError extends Error {
  constructor() {
    super('This plan is already active.');
    this.name = 'WeeklyPlanApprovedError';
  }
}

export class GroceryListVersionConflictError extends Error {
  constructor() {
    super(
      'This grocery list changed in another browser. Refresh it and try again.',
    );
    this.name = 'GroceryListVersionConflictError';
  }
}

export interface WeeklyPlanRepository {
  approve(
    subject: string,
    plan: GeneratedWeeklyPlan,
    snapshots: ReadonlyArray<PlannedMealSnapshot>,
    groceryItems: ReadonlyArray<StoredGroceryItem>,
    expectedVersion: number,
  ): Promise<StoredWeeklyPlan | undefined>;
  find(
    subject: string,
    weekStart: string,
  ): Promise<StoredWeeklyPlan | undefined>;
  findActiveWeek(
    subject: string,
    weekStart: string,
  ): Promise<StoredActiveWeek | undefined>;
  loadContext(
    subject: string,
    weekStart: string,
  ): Promise<WeeklyPlanContext | undefined>;
  loadGroceryRecipes(
    subject: string,
    recipeIds: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<GroceryRecipe>>;
  loadSnapshotRecipes(
    subject: string,
    recipeIds: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<RecipeSnapshot>>;
  findActiveGroceryList(
    subject: string,
    weekStart: string,
  ): Promise<StoredActiveGroceryList | undefined>;
  listPlanningSubjects(): Promise<ReadonlyArray<string>>;
  listApproved(
    subject: string,
  ): Promise<ReadonlyArray<ApprovedWeeklyPlanSummary>>;
  replace(
    subject: string,
    plan: GeneratedWeeklyPlan,
    expectedVersion: number | undefined,
  ): Promise<StoredWeeklyPlan | undefined>;
  saveGroceryList(
    subject: string,
    weekStart: string,
    items: ReadonlyArray<StoredGroceryItem>,
    expectedVersion: number,
  ): Promise<StoredActiveGroceryList | undefined>;
  saveActiveWeek(
    subject: string,
    plan: GeneratedWeeklyPlan,
    snapshots: ReadonlyArray<PlannedMealSnapshot>,
    groceryItems: ReadonlyArray<StoredGroceryItem>,
    expectedPlanVersion: number,
    expectedGroceryVersion: number,
  ): Promise<StoredWeeklyPlan | undefined>;
}

export function createDataApiWeeklyPlanRepository(
  config: DataApiDatabaseConfig,
  client: RDSDataClient = new RDSDataClient({}),
): WeeklyPlanRepository {
  const database = drizzle(client, {
    database: config.databaseName,
    resourceArn: config.resourceArn,
    schema: {
      accountIdentities,
      groceryLists,
      households,
      people,
      recipeIngredients,
      recipes,
      recipeSteps,
      recipeTags,
      weeklyPlans,
    },
    secretArn: config.secretArn,
  });

  return {
    async approve(subject, plan, snapshots, groceryItems, expectedVersion) {
      const now = new Date();
      const stored = await database.transaction(async (transaction) => {
        const [identity] = await transaction
          .select({ householdId: accountIdentities.householdId })
          .from(accountIdentities)
          .where(eq(accountIdentities.cognitoSubject, subject));
        if (identity === undefined) return undefined;

        const [existing] = await transaction
          .select({
            id: weeklyPlans.id,
            status: weeklyPlans.status,
            version: weeklyPlans.version,
          })
          .from(weeklyPlans)
          .where(
            and(
              eq(weeklyPlans.householdId, identity.householdId),
              eq(weeklyPlans.weekStart, plan.weekStart),
            ),
          );
        if (existing === undefined) return undefined;
        if (existing.status === 'approved') throw new WeeklyPlanApprovedError();
        if (existing.version !== expectedVersion) {
          throw new WeeklyPlanVersionConflictError();
        }

        const version = expectedVersion + 1;
        const [updated] = await transaction
          .update(weeklyPlans)
          .set({
            approvedAt: now,
            draft: plan,
            mealSnapshots: [...snapshots],
            status: 'approved',
            updatedAt: now,
            version,
          })
          .where(
            and(
              eq(weeklyPlans.id, existing.id),
              eq(weeklyPlans.version, expectedVersion),
              eq(weeklyPlans.status, 'draft'),
            ),
          )
          .returning({ id: weeklyPlans.id });
        if (updated === undefined) throw new WeeklyPlanVersionConflictError();

        await transaction.insert(groceryLists).values({
          items: [...groceryItems],
          weeklyPlanId: existing.id,
        });
        return { id: existing.id, version };
      });

      return stored === undefined
        ? undefined
        : {
            ...plan,
            approvedAt: now.toISOString(),
            generatedAt: now.toISOString(),
            id: stored.id,
            status: 'approved',
            version: stored.version,
          };
    },

    async find(subject, weekStart) {
      const [row] = await database
        .select({
          approvedAt: weeklyPlans.approvedAt,
          draft: weeklyPlans.draft,
          generatedAt: weeklyPlans.updatedAt,
          id: weeklyPlans.id,
          status: weeklyPlans.status,
          version: weeklyPlans.version,
        })
        .from(weeklyPlans)
        .innerJoin(
          accountIdentities,
          eq(accountIdentities.householdId, weeklyPlans.householdId),
        )
        .where(
          and(
            eq(accountIdentities.cognitoSubject, subject),
            eq(weeklyPlans.weekStart, weekStart),
          ),
        );
      if (row === undefined) return undefined;
      if (row.status !== 'draft' && row.status !== 'approved') {
        throw new Error('Persisted weekly plan status is invalid.');
      }
      return {
        ...row.draft,
        approvedAt: row.approvedAt?.toISOString() ?? null,
        generatedAt: row.generatedAt.toISOString(),
        id: row.id,
        status: row.status,
        version: row.version,
      };
    },

    async findActiveWeek(subject, weekStart) {
      const [row] = await database
        .select({
          approvedAt: weeklyPlans.approvedAt,
          draft: weeklyPlans.draft,
          groceryItems: groceryLists.items,
          groceryVersion: groceryLists.version,
          householdId: weeklyPlans.householdId,
          id: weeklyPlans.id,
          mealSnapshots: weeklyPlans.mealSnapshots,
          planVersion: weeklyPlans.version,
          updatedAt: weeklyPlans.updatedAt,
          weekStart: weeklyPlans.weekStart,
        })
        .from(weeklyPlans)
        .innerJoin(groceryLists, eq(groceryLists.weeklyPlanId, weeklyPlans.id))
        .innerJoin(
          accountIdentities,
          eq(accountIdentities.householdId, weeklyPlans.householdId),
        )
        .where(
          and(
            eq(accountIdentities.cognitoSubject, subject),
            eq(weeklyPlans.weekStart, weekStart),
            eq(weeklyPlans.status, 'approved'),
          ),
        );
      if (row === undefined) return undefined;
      if (row.approvedAt === null || row.mealSnapshots === null) {
        throw new Error('Persisted active week is incomplete.');
      }
      const peopleRows = await database
        .select({ displayName: people.displayName, id: people.id })
        .from(people)
        .where(eq(people.householdId, row.householdId))
        .orderBy(asc(people.sortOrder));
      return {
        groceryList: {
          items: row.groceryItems,
          planVersion: row.planVersion,
          version: row.groceryVersion,
          weekStart: row.weekStart,
        },
        people: peopleRows,
        plan: {
          ...row.draft,
          approvedAt: row.approvedAt.toISOString(),
          generatedAt: row.updatedAt.toISOString(),
          id: row.id,
          status: 'approved',
          version: row.planVersion,
        },
        snapshots: row.mealSnapshots,
      };
    },

    async findActiveGroceryList(subject, weekStart) {
      const [row] = await database
        .select({
          items: groceryLists.items,
          planVersion: weeklyPlans.version,
          version: groceryLists.version,
          weekStart: weeklyPlans.weekStart,
        })
        .from(groceryLists)
        .innerJoin(weeklyPlans, eq(weeklyPlans.id, groceryLists.weeklyPlanId))
        .innerJoin(
          accountIdentities,
          eq(accountIdentities.householdId, weeklyPlans.householdId),
        )
        .where(
          and(
            eq(accountIdentities.cognitoSubject, subject),
            eq(weeklyPlans.weekStart, weekStart),
            eq(weeklyPlans.status, 'approved'),
          ),
        );
      return row;
    },

    async loadContext(subject, weekStart) {
      const [identity] = await database
        .select({
          householdId: accountIdentities.householdId,
          snackReserve: households.snackReserve,
        })
        .from(accountIdentities)
        .innerJoin(households, eq(households.id, accountIdentities.householdId))
        .where(eq(accountIdentities.cognitoSubject, subject));
      if (identity === undefined) return undefined;

      const [profileRows, recipeRows, recentPlans] = await Promise.all([
        database
          .select({
            displayName: people.displayName,
            id: people.id,
            targetCarbsGrams: people.targetCarbsGrams,
            targetFatGrams: people.targetFatGrams,
            targetKcal: people.targetKcal,
            targetProteinGrams: people.targetProteinGrams,
          })
          .from(people)
          .where(
            and(
              eq(people.householdId, identity.householdId),
              eq(people.active, true),
            ),
          )
          .orderBy(asc(people.sortOrder)),
        database
          .select({
            carbsGrams: recipes.nutritionCarbsGrams,
            fatGrams: recipes.nutritionFatGrams,
            id: recipes.id,
            kcal: recipes.nutritionKcal,
            nutritionProvenance: recipes.nutritionProvenance,
            proteinGrams: recipes.nutritionProteinGrams,
            title: recipes.title,
          })
          .from(recipes)
          .where(
            and(
              eq(recipes.householdId, identity.householdId),
              isNull(recipes.archivedAt),
              isNotNull(recipes.nutritionKcal),
              isNotNull(recipes.nutritionProteinGrams),
              isNotNull(recipes.nutritionCarbsGrams),
              isNotNull(recipes.nutritionFatGrams),
            ),
          ),
        database
          .select({ draft: weeklyPlans.draft })
          .from(weeklyPlans)
          .where(
            and(
              eq(weeklyPlans.householdId, identity.householdId),
              gte(weeklyPlans.weekStart, addDays(weekStart, -14)),
              lt(weeklyPlans.weekStart, weekStart),
            ),
          ),
      ]);
      const recipeIds = recipeRows.map(({ id }) => id);
      const recipeIdBatches = batchesOf(recipeIds, planningRecipeBatchSize);
      const details = await Promise.all(
        recipeIdBatches.map(async (batch) => {
          const [ingredients, tags] = await Promise.all([
            database
              .select({
                name: recipeIngredients.name,
                recipeId: recipeIngredients.recipeId,
              })
              .from(recipeIngredients)
              .where(inArray(recipeIngredients.recipeId, batch)),
            database
              .select({
                category: recipeTags.category,
                recipeId: recipeTags.recipeId,
                value: recipeTags.value,
              })
              .from(recipeTags)
              .where(inArray(recipeTags.recipeId, batch)),
          ]);
          return { ingredients, tags };
        }),
      );
      const ingredientsByRecipe = groupByRecipeId(
        details.flatMap(({ ingredients }) => ingredients),
      );
      const tagsByRecipe = groupByRecipeId(details.flatMap(({ tags }) => tags));

      return {
        people: profileRows.map((profile) => ({
          displayName: profile.displayName,
          id: profile.id,
          macroTargets: readMacroTargets(profile),
        })),
        recentDinnerRecipeIds: recentPlans.flatMap(({ draft }) =>
          draft.days.flatMap(({ slots }) =>
            slots.flatMap(({ meal, mealType }) =>
              mealType === 'dinner' && meal !== null ? [meal.recipeId] : [],
            ),
          ),
        ),
        recipes: recipeRows.flatMap((recipe) => {
          const tags = tagsByRecipe.get(recipe.id) ?? [];
          const mealTypes = tagValues(tags, 'meal_type') as MealType[];
          if (mealTypes.length === 0) return [];
          return [
            {
              id: recipe.id,
              ingredients: (ingredientsByRecipe.get(recipe.id) ?? []).map(
                ({ name }) => name,
              ),
              mealTypes,
              nutrition: readRecipeNutrition(recipe),
              nutritionConfidence:
                recipe.nutritionProvenance?.confidence ?? 'confirmed',
              tags: {
                cuisines: tagValues(tags, 'cuisine'),
                flavours: tagValues(tags, 'flavour'),
                proteins: tagValues(tags, 'protein'),
              },
              title: recipe.title,
            },
          ];
        }),
        snackReserve: Number(identity.snackReserve),
      };
    },

    async listPlanningSubjects() {
      const rows = await database
        .select({ subject: accountIdentities.cognitoSubject })
        .from(accountIdentities)
        .orderBy(asc(accountIdentities.cognitoSubject));
      return rows.map(({ subject }) => subject);
    },

    async listApproved(subject) {
      const rows = await database
        .select({
          approvedAt: weeklyPlans.approvedAt,
          weekStart: weeklyPlans.weekStart,
        })
        .from(weeklyPlans)
        .innerJoin(
          accountIdentities,
          eq(accountIdentities.householdId, weeklyPlans.householdId),
        )
        .where(
          and(
            eq(accountIdentities.cognitoSubject, subject),
            eq(weeklyPlans.status, 'approved'),
          ),
        )
        .orderBy(desc(weeklyPlans.weekStart));
      return rows.map((row) => {
        if (row.approvedAt === null) {
          throw new Error('Persisted approved plan is incomplete.');
        }
        return {
          approvedAt: row.approvedAt.toISOString(),
          weekStart: row.weekStart,
        };
      });
    },

    async loadGroceryRecipes(subject, recipeIds) {
      const ids = [...new Set(recipeIds)];
      if (ids.length === 0) return [];
      const authorisedRecipes = and(
        eq(accountIdentities.cognitoSubject, subject),
        inArray(recipes.id, ids),
      );
      const [recipeRows, ingredientRows] = await Promise.all([
        database
          .select({
            id: recipes.id,
            nutritionProvenance: recipes.nutritionProvenance,
            servingCount: recipes.servingCount,
          })
          .from(recipes)
          .innerJoin(
            accountIdentities,
            eq(accountIdentities.householdId, recipes.householdId),
          )
          .where(authorisedRecipes),
        database
          .select({
            ingredientIndex: recipeIngredients.sortOrder,
            name: recipeIngredients.name,
            quantity: recipeIngredients.quantity,
            recipeId: recipeIngredients.recipeId,
            unit: recipeIngredients.unit,
          })
          .from(recipeIngredients)
          .innerJoin(recipes, eq(recipes.id, recipeIngredients.recipeId))
          .innerJoin(
            accountIdentities,
            eq(accountIdentities.householdId, recipes.householdId),
          )
          .where(authorisedRecipes)
          .orderBy(
            asc(recipeIngredients.recipeId),
            asc(recipeIngredients.sortOrder),
          ),
      ]);
      const ingredientsByRecipe = groupByRecipeId(ingredientRows);

      return recipeRows.map((recipe) => {
        const nutritionMatches = groceryNutritionMatches(
          recipe.nutritionProvenance,
        );
        return {
          id: recipe.id,
          ingredients: (ingredientsByRecipe.get(recipe.id) ?? []).map(
            (ingredient) => ({
              name: ingredient.name,
              nutritionMatch:
                nutritionMatches.get(ingredient.ingredientIndex) ?? null,
              quantity: Number(ingredient.quantity),
              unit: ingredient.unit,
            }),
          ),
          servingCount: Number(recipe.servingCount),
        };
      });
    },

    async loadSnapshotRecipes(subject, recipeIds) {
      const ids = [...new Set(recipeIds)];
      if (ids.length === 0) return [];
      const authorisedRecipes = and(
        eq(accountIdentities.cognitoSubject, subject),
        inArray(recipes.id, ids),
        isNull(recipes.archivedAt),
        isNotNull(recipes.nutritionKcal),
        isNotNull(recipes.nutritionProteinGrams),
        isNotNull(recipes.nutritionCarbsGrams),
        isNotNull(recipes.nutritionFatGrams),
      );
      const [recipeRows, ingredientRows, stepRows, tagRows] = await Promise.all(
        [
          database
            .select({
              description: recipes.description,
              id: recipes.id,
              nutritionCarbsGrams: recipes.nutritionCarbsGrams,
              nutritionFatGrams: recipes.nutritionFatGrams,
              nutritionKcal: recipes.nutritionKcal,
              nutritionProteinGrams: recipes.nutritionProteinGrams,
              nutritionProvenance: recipes.nutritionProvenance,
              servingCount: recipes.servingCount,
              sourceName: recipes.sourceName,
              sourceUrl: recipes.sourceUrl,
              title: recipes.title,
            })
            .from(recipes)
            .innerJoin(
              accountIdentities,
              eq(accountIdentities.householdId, recipes.householdId),
            )
            .where(authorisedRecipes),
          database
            .select({
              name: recipeIngredients.name,
              preparationNote: recipeIngredients.preparationNote,
              quantity: recipeIngredients.quantity,
              recipeId: recipeIngredients.recipeId,
              sortOrder: recipeIngredients.sortOrder,
              unit: recipeIngredients.unit,
            })
            .from(recipeIngredients)
            .innerJoin(recipes, eq(recipes.id, recipeIngredients.recipeId))
            .innerJoin(
              accountIdentities,
              eq(accountIdentities.householdId, recipes.householdId),
            )
            .where(authorisedRecipes)
            .orderBy(
              asc(recipeIngredients.recipeId),
              asc(recipeIngredients.sortOrder),
            ),
          database
            .select({
              instruction: recipeSteps.instruction,
              recipeId: recipeSteps.recipeId,
              sortOrder: recipeSteps.sortOrder,
            })
            .from(recipeSteps)
            .innerJoin(recipes, eq(recipes.id, recipeSteps.recipeId))
            .innerJoin(
              accountIdentities,
              eq(accountIdentities.householdId, recipes.householdId),
            )
            .where(authorisedRecipes)
            .orderBy(asc(recipeSteps.recipeId), asc(recipeSteps.sortOrder)),
          database
            .select({
              category: recipeTags.category,
              recipeId: recipeTags.recipeId,
              value: recipeTags.value,
            })
            .from(recipeTags)
            .innerJoin(recipes, eq(recipes.id, recipeTags.recipeId))
            .innerJoin(
              accountIdentities,
              eq(accountIdentities.householdId, recipes.householdId),
            )
            .where(authorisedRecipes)
            .orderBy(
              asc(recipeTags.recipeId),
              asc(recipeTags.category),
              asc(recipeTags.value),
            ),
        ],
      );
      const ingredientsByRecipe = groupByRecipeId(ingredientRows);
      const stepsByRecipe = groupByRecipeId(stepRows);
      const tagsByRecipe = groupByRecipeId(tagRows);

      return recipeRows.map((recipe) => {
        const nutrition = readOptionalRecipeNutrition(recipe);
        const tags = tagsByRecipe.get(recipe.id) ?? [];
        return {
          description: recipe.description,
          id: recipe.id,
          ingredients: (ingredientsByRecipe.get(recipe.id) ?? []).map(
            ({ name, preparationNote, quantity, unit }) => ({
              name,
              preparationNote,
              quantity: Number(quantity),
              unit,
            }),
          ),
          instructions: (stepsByRecipe.get(recipe.id) ?? []).map(
            ({ instruction }) => instruction,
          ),
          mealTypes: tagValues(tags, 'meal_type') as MealType[],
          nutrition,
          nutritionProvenance:
            nutrition === null
              ? null
              : recipe.nutritionProvenance === null
                ? { confidence: 'confirmed', source: 'manual' as const }
                : recipeNutritionProvenanceSchema.parse(
                    recipe.nutritionProvenance,
                  ),
          servingCount: Number(recipe.servingCount),
          source:
            recipe.sourceName === null && recipe.sourceUrl === null
              ? null
              : { name: recipe.sourceName ?? '', url: recipe.sourceUrl },
          tags: {
            cuisines: tagValues(tags, 'cuisine'),
            flavours: tagValues(tags, 'flavour'),
            proteins: tagValues(tags, 'protein'),
          },
          title: recipe.title,
        };
      });
    },

    async replace(subject, plan, expectedVersion) {
      const now = new Date();
      const stored = await database.transaction(async (transaction) => {
        const [identity] = await transaction
          .select({ householdId: accountIdentities.householdId })
          .from(accountIdentities)
          .where(eq(accountIdentities.cognitoSubject, subject));
        if (identity === undefined) return undefined;

        const [existing] = await transaction
          .select({
            id: weeklyPlans.id,
            status: weeklyPlans.status,
            version: weeklyPlans.version,
          })
          .from(weeklyPlans)
          .where(
            and(
              eq(weeklyPlans.householdId, identity.householdId),
              eq(weeklyPlans.weekStart, plan.weekStart),
            ),
          );
        const id = existing?.id ?? randomUUID();
        const version = (existing?.version ?? 0) + 1;
        if (existing === undefined) {
          if (expectedVersion !== undefined) {
            throw new WeeklyPlanVersionConflictError();
          }
          await transaction.insert(weeklyPlans).values({
            draft: plan,
            householdId: identity.householdId,
            id,
            status: 'draft',
            weekStart: plan.weekStart,
          });
        } else {
          if (existing.status === 'approved') {
            throw new WeeklyPlanApprovedError();
          }
          if (expectedVersion !== existing.version) {
            throw new WeeklyPlanVersionConflictError();
          }
          const [updated] = await transaction
            .update(weeklyPlans)
            .set({ draft: plan, status: 'draft', updatedAt: now, version })
            .where(
              and(
                eq(weeklyPlans.id, id),
                eq(weeklyPlans.version, expectedVersion),
              ),
            )
            .returning({ id: weeklyPlans.id });
          if (updated === undefined) {
            throw new WeeklyPlanVersionConflictError();
          }
        }
        return { id, version };
      });

      return stored === undefined
        ? undefined
        : {
            ...plan,
            approvedAt: null,
            generatedAt: now.toISOString(),
            id: stored.id,
            status: 'draft',
            version: stored.version,
          };
    },

    async saveGroceryList(subject, weekStart, items, expectedVersion) {
      const now = new Date();
      return database.transaction(async (transaction) => {
        const [existing] = await transaction
          .select({
            planVersion: weeklyPlans.version,
            version: groceryLists.version,
            weeklyPlanId: groceryLists.weeklyPlanId,
          })
          .from(groceryLists)
          .innerJoin(weeklyPlans, eq(weeklyPlans.id, groceryLists.weeklyPlanId))
          .innerJoin(
            accountIdentities,
            eq(accountIdentities.householdId, weeklyPlans.householdId),
          )
          .where(
            and(
              eq(accountIdentities.cognitoSubject, subject),
              eq(weeklyPlans.weekStart, weekStart),
              eq(weeklyPlans.status, 'approved'),
            ),
          );
        if (existing === undefined) return undefined;
        if (existing.version !== expectedVersion) {
          throw new GroceryListVersionConflictError();
        }

        const version = expectedVersion + 1;
        const [updated] = await transaction
          .update(groceryLists)
          .set({ items: [...items], updatedAt: now, version })
          .where(
            and(
              eq(groceryLists.weeklyPlanId, existing.weeklyPlanId),
              eq(groceryLists.version, expectedVersion),
            ),
          )
          .returning({ weeklyPlanId: groceryLists.weeklyPlanId });
        if (updated === undefined) throw new GroceryListVersionConflictError();
        return {
          items: [...items],
          planVersion: existing.planVersion,
          version,
          weekStart,
        };
      });
    },

    async saveActiveWeek(
      subject,
      plan,
      snapshots,
      groceryItems,
      expectedPlanVersion,
      expectedGroceryVersion,
    ) {
      const now = new Date();
      return database.transaction(async (transaction) => {
        const [existing] = await transaction
          .select({
            approvedAt: weeklyPlans.approvedAt,
            groceryVersion: groceryLists.version,
            id: weeklyPlans.id,
            planVersion: weeklyPlans.version,
          })
          .from(weeklyPlans)
          .innerJoin(
            groceryLists,
            eq(groceryLists.weeklyPlanId, weeklyPlans.id),
          )
          .innerJoin(
            accountIdentities,
            eq(accountIdentities.householdId, weeklyPlans.householdId),
          )
          .where(
            and(
              eq(accountIdentities.cognitoSubject, subject),
              eq(weeklyPlans.weekStart, plan.weekStart),
              eq(weeklyPlans.status, 'approved'),
            ),
          );
        if (existing === undefined || existing.approvedAt === null) {
          return undefined;
        }
        if (existing.planVersion !== expectedPlanVersion) {
          throw new WeeklyPlanVersionConflictError();
        }
        if (existing.groceryVersion !== expectedGroceryVersion) {
          throw new GroceryListVersionConflictError();
        }

        const version = expectedPlanVersion + 1;
        const [updatedPlan] = await transaction
          .update(weeklyPlans)
          .set({
            draft: plan,
            mealSnapshots: [...snapshots],
            updatedAt: now,
            version,
          })
          .where(
            and(
              eq(weeklyPlans.id, existing.id),
              eq(weeklyPlans.version, expectedPlanVersion),
              eq(weeklyPlans.status, 'approved'),
            ),
          )
          .returning({ id: weeklyPlans.id });
        if (updatedPlan === undefined) {
          throw new WeeklyPlanVersionConflictError();
        }
        const [updatedList] = await transaction
          .update(groceryLists)
          .set({
            items: [...groceryItems],
            updatedAt: now,
            version: expectedGroceryVersion + 1,
          })
          .where(
            and(
              eq(groceryLists.weeklyPlanId, existing.id),
              eq(groceryLists.version, expectedGroceryVersion),
            ),
          )
          .returning({ weeklyPlanId: groceryLists.weeklyPlanId });
        if (updatedList === undefined) {
          throw new GroceryListVersionConflictError();
        }
        return {
          ...plan,
          approvedAt: existing.approvedAt.toISOString(),
          generatedAt: now.toISOString(),
          id: existing.id,
          status: 'approved',
          version,
        };
      });
    },
  };
}

function groceryNutritionMatches(
  provenance: RecipeNutritionProvenance | null,
): Map<number, GroceryNutritionMatch> {
  const matches = new Map<number, GroceryNutritionMatch>();
  if (provenance === null || !('matches' in provenance)) {
    return matches;
  }
  for (const match of provenance.matches) {
    matches.set(match.ingredientIndex, {
      grams: match.grams,
      id:
        'cofidCode' in match
          ? `cofid:${match.cofidCode}`
          : `${match.foodSource}:${match.foodCode}`,
      matchConfidence: match.matchConfidence,
      name: match.canonicalName,
      reviewRequired:
        match.matchConfidence === 'low' ||
        match.quantitySource === 'estimated_count',
    });
  }
  return matches;
}

function batchesOf<T>(values: ReadonlyArray<T>, size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    batches.push(values.slice(index, index + size));
  }
  return batches;
}

function groupByRecipeId<T extends { readonly recipeId: string }>(
  rows: ReadonlyArray<T>,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const recipeRows = grouped.get(row.recipeId) ?? [];
    recipeRows.push(row);
    grouped.set(row.recipeId, recipeRows);
  }
  return grouped;
}

function readMacroTargets(row: {
  targetCarbsGrams: string | null;
  targetFatGrams: string | null;
  targetKcal: number | null;
  targetProteinGrams: string | null;
}): RecipeNutrition | null {
  const values = [
    row.targetCarbsGrams,
    row.targetFatGrams,
    row.targetKcal,
    row.targetProteinGrams,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) {
    throw new Error('Persisted macro targets are incomplete.');
  }
  return {
    carbsGrams: Number(row.targetCarbsGrams),
    fatGrams: Number(row.targetFatGrams),
    kcal: Number(row.targetKcal),
    proteinGrams: Number(row.targetProteinGrams),
  };
}

function readRecipeNutrition(row: {
  carbsGrams: string | null;
  fatGrams: string | null;
  kcal: string | null;
  proteinGrams: string | null;
}): RecipeNutrition {
  if (
    row.carbsGrams === null ||
    row.fatGrams === null ||
    row.kcal === null ||
    row.proteinGrams === null
  ) {
    throw new Error('Persisted recipe nutrition is incomplete.');
  }
  return {
    carbsGrams: Number(row.carbsGrams),
    fatGrams: Number(row.fatGrams),
    kcal: Number(row.kcal),
    proteinGrams: Number(row.proteinGrams),
  };
}

function readOptionalRecipeNutrition(row: {
  nutritionCarbsGrams: string | null;
  nutritionFatGrams: string | null;
  nutritionKcal: string | null;
  nutritionProteinGrams: string | null;
}): RecipeNutrition | null {
  const values = [
    row.nutritionCarbsGrams,
    row.nutritionFatGrams,
    row.nutritionKcal,
    row.nutritionProteinGrams,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) {
    throw new Error('Persisted recipe nutrition is incomplete.');
  }
  return {
    carbsGrams: Number(row.nutritionCarbsGrams),
    fatGrams: Number(row.nutritionFatGrams),
    kcal: Number(row.nutritionKcal),
    proteinGrams: Number(row.nutritionProteinGrams),
  };
}

function tagValues(
  tags: ReadonlyArray<{ category: string; value: string }>,
  category: string,
): string[] {
  return tags
    .filter((tag) => tag.category === category)
    .map(({ value }) => value);
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
