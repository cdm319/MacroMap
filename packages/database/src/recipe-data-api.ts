import { RDSDataClient } from '@aws-sdk/client-rds-data';
import {
  recipeNutritionProvenanceSchema,
  type MealType,
  type RecipeInput,
  type RecipeListMealTypeFilter,
  type RecipeListSort,
  type RecipeNutrition,
  type RecipeNutritionProvenance,
} from '@macromap/contracts';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/aws-data-api/pg';
import type { DataApiDatabaseConfig } from './data-api.js';
import {
  accountIdentities,
  recipeIngredients,
  recipes,
  recipeSteps,
  recipeTags,
} from './schema.js';

export type RecipePageCursor =
  | {
      readonly id: string;
      readonly sort: 'updated';
      readonly updatedAt: Date;
    }
  | {
      readonly id: string;
      readonly sort: 'title';
      readonly titleKey: string;
    };

export interface RecipeListOptions {
  readonly cursor?: RecipePageCursor;
  readonly mealType?: RecipeListMealTypeFilter;
  readonly search?: string;
  readonly sort: RecipeListSort;
}

export interface RecipePage {
  readonly items: ReadonlyArray<StoredRecipeSummary>;
  readonly nextCursor: RecipePageCursor | null;
}

export interface StoredRecipeSummary {
  readonly id: string;
  readonly mealTypes: ReadonlyArray<MealType>;
  readonly nutrition: RecipeNutrition | null;
  readonly nutritionProvenance: RecipeNutritionProvenance | null;
  readonly photoUpdatedAt: string | null;
  readonly planningStatus: 'library-only' | 'needs-nutrition' | 'ready';
  readonly servingCount: number;
  readonly title: string;
  readonly updatedAt: string;
}

export type StoredRecipe = RecipeInput & StoredRecipeSummary;

export interface RecipeRepository {
  archive(subject: string, recipeId: string): Promise<boolean>;
  find(subject: string, recipeId: string): Promise<StoredRecipe | undefined>;
  list(
    subject: string,
    options: RecipeListOptions,
  ): Promise<RecipePage | undefined>;
  save(
    subject: string,
    recipeId: string,
    recipe: RecipeInput,
    nutritionProvenance: RecipeNutritionProvenance | null,
  ): Promise<StoredRecipe | undefined>;
  setPhoto(
    subject: string,
    recipeId: string,
    updatedAt: Date | null,
  ): Promise<boolean>;
  updateMealTypes(
    subject: string,
    recipeIds: ReadonlyArray<string>,
    add: ReadonlyArray<MealType>,
    remove: ReadonlyArray<MealType>,
  ): Promise<boolean | undefined>;
}

export class RecipeNotFoundError extends Error {
  public constructor() {
    super('Recipe not found.');
    this.name = 'RecipeNotFoundError';
  }
}

const pageSize = 50;

export function createDataApiRecipeRepository(
  config: DataApiDatabaseConfig,
  client: RDSDataClient = new RDSDataClient({}),
): RecipeRepository {
  const database = drizzle(client, {
    database: config.databaseName,
    resourceArn: config.resourceArn,
    schema: {
      accountIdentities,
      recipeIngredients,
      recipes,
      recipeSteps,
      recipeTags,
    },
    secretArn: config.secretArn,
  });

  return {
    async archive(subject, recipeId) {
      const [identity] = await database
        .select({ householdId: accountIdentities.householdId })
        .from(accountIdentities)
        .where(eq(accountIdentities.cognitoSubject, subject));
      if (identity === undefined) return false;

      const archived = await database
        .update(recipes)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(recipes.id, recipeId),
            eq(recipes.householdId, identity.householdId),
            isNull(recipes.archivedAt),
          ),
        )
        .returning({ id: recipes.id });
      return archived.length === 1;
    },

    async find(subject, recipeId) {
      const [recipe] = await database
        .select(recipeColumns)
        .from(recipes)
        .innerJoin(
          accountIdentities,
          eq(accountIdentities.householdId, recipes.householdId),
        )
        .where(
          and(
            eq(accountIdentities.cognitoSubject, subject),
            eq(recipes.id, recipeId),
            isNull(recipes.archivedAt),
          ),
        );
      if (recipe === undefined) return undefined;

      const [ingredients, steps, tags] = await Promise.all([
        database
          .select({
            name: recipeIngredients.name,
            preparationNote: recipeIngredients.preparationNote,
            quantity: recipeIngredients.quantity,
            unit: recipeIngredients.unit,
          })
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, recipeId))
          .orderBy(asc(recipeIngredients.sortOrder)),
        database
          .select({ instruction: recipeSteps.instruction })
          .from(recipeSteps)
          .where(eq(recipeSteps.recipeId, recipeId))
          .orderBy(asc(recipeSteps.sortOrder)),
        database
          .select({ category: recipeTags.category, value: recipeTags.value })
          .from(recipeTags)
          .where(eq(recipeTags.recipeId, recipeId))
          .orderBy(asc(recipeTags.category), asc(recipeTags.value)),
      ]);

      return readRecipe(recipe, ingredients, steps, tags);
    },

    async list(subject, { cursor, mealType, search, sort }) {
      if (cursor !== undefined && cursor.sort !== sort) {
        throw new Error('Recipe cursor and sort order do not match.');
      }

      const [identity] = await database
        .select({ householdId: accountIdentities.householdId })
        .from(accountIdentities)
        .where(eq(accountIdentities.cognitoSubject, subject));
      if (identity === undefined) return undefined;

      const cursorFilter =
        cursor === undefined
          ? undefined
          : cursor.sort === 'updated'
            ? or(
                lt(recipes.updatedAt, cursor.updatedAt),
                and(
                  eq(recipes.updatedAt, cursor.updatedAt),
                  lt(recipes.id, cursor.id),
                ),
              )
            : or(
                gt(titleKey, cursor.titleKey),
                and(eq(titleKey, cursor.titleKey), gt(recipes.id, cursor.id)),
              );
      const searchFilter =
        search === undefined
          ? undefined
          : or(
              ilike(recipes.title, searchPattern(search)),
              exists(
                database
                  .select({ recipeId: recipeIngredients.recipeId })
                  .from(recipeIngredients)
                  .where(
                    and(
                      eq(recipeIngredients.recipeId, recipes.id),
                      ilike(recipeIngredients.name, searchPattern(search)),
                    ),
                  ),
              ),
            );
      const mealTypeTags = database
        .select({ recipeId: recipeTags.recipeId })
        .from(recipeTags)
        .where(
          and(
            eq(recipeTags.recipeId, recipes.id),
            eq(recipeTags.category, 'meal_type'),
            mealType === undefined || mealType === 'library-only'
              ? undefined
              : eq(recipeTags.value, mealType),
          ),
        );
      const mealTypeFilter =
        mealType === undefined
          ? undefined
          : mealType === 'library-only'
            ? notExists(mealTypeTags)
            : exists(mealTypeTags);
      const order =
        sort === 'updated'
          ? [desc(recipes.updatedAt), desc(recipes.id)]
          : [asc(titleKey), asc(recipes.id)];
      const rows = await database
        .select({ ...recipeColumns, titleKey })
        .from(recipes)
        .where(
          and(
            eq(recipes.householdId, identity.householdId),
            isNull(recipes.archivedAt),
            mealTypeFilter,
            searchFilter,
            cursorFilter,
          ),
        )
        .orderBy(...order)
        .limit(pageSize + 1);

      const visibleRows = rows.slice(0, pageSize);
      const ids = visibleRows.map(({ id }) => id);
      const mealTypes =
        ids.length === 0
          ? []
          : await database
              .select({
                recipeId: recipeTags.recipeId,
                value: recipeTags.value,
              })
              .from(recipeTags)
              .where(
                and(
                  inArray(recipeTags.recipeId, ids),
                  eq(recipeTags.category, 'meal_type'),
                ),
              )
              .orderBy(asc(recipeTags.value));

      const last = visibleRows.at(-1);
      return {
        items: visibleRows.map((recipe) => {
          const recipeMealTypes = mealTypes
            .filter(({ recipeId }) => recipeId === recipe.id)
            .map(({ value }) => value as MealType);
          return readRecipeSummary(recipe, recipeMealTypes);
        }),
        nextCursor:
          rows.length > pageSize && last !== undefined
            ? sort === 'updated'
              ? { id: last.id, sort, updatedAt: last.updatedAt }
              : { id: last.id, sort, titleKey: last.titleKey }
            : null,
      };
    },

    async updateMealTypes(subject, recipeIds, add, remove) {
      return database.transaction(async (transaction) => {
        const [identity] = await transaction
          .select({ householdId: accountIdentities.householdId })
          .from(accountIdentities)
          .where(eq(accountIdentities.cognitoSubject, subject));
        if (identity === undefined) return undefined;

        const selected = await transaction
          .update(recipes)
          .set({ updatedAt: new Date() })
          .where(
            and(
              eq(recipes.householdId, identity.householdId),
              isNull(recipes.archivedAt),
              inArray(recipes.id, [...recipeIds]),
            ),
          )
          .returning({ id: recipes.id });
        if (selected.length !== recipeIds.length) {
          throw new RecipeNotFoundError();
        }

        if (remove.length > 0) {
          await transaction
            .delete(recipeTags)
            .where(
              and(
                inArray(recipeTags.recipeId, [...recipeIds]),
                eq(recipeTags.category, 'meal_type'),
                inArray(recipeTags.value, [...remove]),
              ),
            );
        }
        if (add.length > 0) {
          await transaction
            .insert(recipeTags)
            .values(
              recipeIds.flatMap((recipeId) =>
                add.map((value) => ({
                  category: 'meal_type',
                  recipeId,
                  value,
                })),
              ),
            )
            .onConflictDoNothing();
        }
        return true;
      });
    },

    async save(subject, recipeId, input, nutritionProvenance) {
      if ((input.nutrition === null) !== (nutritionProvenance === null)) {
        throw new Error(
          'Recipe nutrition and provenance must be saved together.',
        );
      }
      return database.transaction(async (transaction) => {
        const [identity] = await transaction
          .select({ householdId: accountIdentities.householdId })
          .from(accountIdentities)
          .where(eq(accountIdentities.cognitoSubject, subject));
        if (identity === undefined) return undefined;

        const [existing] = await transaction
          .select({
            archivedAt: recipes.archivedAt,
            householdId: recipes.householdId,
            photoUpdatedAt: recipes.photoUpdatedAt,
          })
          .from(recipes)
          .where(eq(recipes.id, recipeId));
        if (
          existing !== undefined &&
          (existing.householdId !== identity.householdId ||
            existing.archivedAt !== null)
        ) {
          throw new RecipeNotFoundError();
        }

        const updatedAt = new Date();
        const values = {
          description: input.description,
          householdId: identity.householdId,
          nutritionCarbsGrams: numeric(input.nutrition?.carbsGrams),
          nutritionFatGrams: numeric(input.nutrition?.fatGrams),
          nutritionKcal: numeric(input.nutrition?.kcal),
          nutritionProteinGrams: numeric(input.nutrition?.proteinGrams),
          nutritionProvenance,
          servingCount: String(input.servingCount),
          sourceName: input.source?.name ?? null,
          sourceUrl: input.source?.url ?? null,
          title: input.title,
          updatedAt,
        };
        if (existing === undefined) {
          await transaction.insert(recipes).values({ id: recipeId, ...values });
        } else {
          await transaction
            .update(recipes)
            .set(values)
            .where(
              and(
                eq(recipes.id, recipeId),
                eq(recipes.householdId, identity.householdId),
              ),
            );
          await transaction
            .delete(recipeIngredients)
            .where(eq(recipeIngredients.recipeId, recipeId));
          await transaction
            .delete(recipeSteps)
            .where(eq(recipeSteps.recipeId, recipeId));
          await transaction
            .delete(recipeTags)
            .where(eq(recipeTags.recipeId, recipeId));
        }

        await transaction.insert(recipeIngredients).values(
          input.ingredients.map((ingredient, sortOrder) => ({
            ...ingredient,
            quantity: String(ingredient.quantity),
            recipeId,
            sortOrder,
          })),
        );
        if (input.instructions.length > 0) {
          await transaction.insert(recipeSteps).values(
            input.instructions.map((instruction, sortOrder) => ({
              instruction,
              recipeId,
              sortOrder,
            })),
          );
        }
        const tags = [
          ...input.mealTypes.map((value) => ({
            category: 'meal_type',
            recipeId,
            value,
          })),
          ...input.tags.cuisines.map((value) => ({
            category: 'cuisine',
            recipeId,
            value,
          })),
          ...input.tags.proteins.map((value) => ({
            category: 'protein',
            recipeId,
            value,
          })),
          ...input.tags.flavours.map((value) => ({
            category: 'flavour',
            recipeId,
            value,
          })),
        ];
        if (tags.length > 0) {
          await transaction.insert(recipeTags).values(tags);
        }

        return {
          ...input,
          id: recipeId,
          mealTypes: input.mealTypes,
          nutritionProvenance,
          photoUpdatedAt: existing?.photoUpdatedAt?.toISOString() ?? null,
          planningStatus: planningStatus(input.mealTypes, input.nutrition),
          updatedAt: updatedAt.toISOString(),
        };
      });
    },

    async setPhoto(subject, recipeId, updatedAt) {
      const [identity] = await database
        .select({ householdId: accountIdentities.householdId })
        .from(accountIdentities)
        .where(eq(accountIdentities.cognitoSubject, subject));
      if (identity === undefined) return false;

      const updated = await database
        .update(recipes)
        .set({ photoUpdatedAt: updatedAt, updatedAt: new Date() })
        .where(
          and(
            eq(recipes.id, recipeId),
            eq(recipes.householdId, identity.householdId),
            isNull(recipes.archivedAt),
          ),
        )
        .returning({ id: recipes.id });
      return updated.length === 1;
    },
  };
}

const recipeColumns = {
  description: recipes.description,
  id: recipes.id,
  nutritionCarbsGrams: recipes.nutritionCarbsGrams,
  nutritionFatGrams: recipes.nutritionFatGrams,
  nutritionKcal: recipes.nutritionKcal,
  nutritionProteinGrams: recipes.nutritionProteinGrams,
  nutritionProvenance: recipes.nutritionProvenance,
  photoUpdatedAt: recipes.photoUpdatedAt,
  servingCount: recipes.servingCount,
  sourceName: recipes.sourceName,
  sourceUrl: recipes.sourceUrl,
  title: recipes.title,
  updatedAt: recipes.updatedAt,
};

const titleKey = sql<string>`lower(${recipes.title})`;

function searchPattern(search: string): string {
  return `%${search.replace(/[\\%_]/gu, '\\$&')}%`;
}

interface RecipeRow {
  readonly description: string;
  readonly id: string;
  readonly nutritionCarbsGrams: string | null;
  readonly nutritionFatGrams: string | null;
  readonly nutritionKcal: string | null;
  readonly nutritionProteinGrams: string | null;
  readonly nutritionProvenance: unknown;
  readonly photoUpdatedAt: Date | null;
  readonly servingCount: string;
  readonly sourceName: string | null;
  readonly sourceUrl: string | null;
  readonly title: string;
  readonly updatedAt: Date;
}

function numeric(value: number | undefined): string | null {
  return value === undefined ? null : String(value);
}

function readRecipeSummary(
  recipe: RecipeRow,
  mealTypes: MealType[],
): StoredRecipeSummary {
  const nutrition = readNutrition(recipe);
  return {
    id: recipe.id,
    mealTypes,
    nutrition,
    nutritionProvenance:
      nutrition === null
        ? null
        : recipe.nutritionProvenance === null
          ? { confidence: 'confirmed', source: 'manual' }
          : recipeNutritionProvenanceSchema.parse(recipe.nutritionProvenance),
    photoUpdatedAt: recipe.photoUpdatedAt?.toISOString() ?? null,
    planningStatus: planningStatus(mealTypes, nutrition),
    servingCount: Number(recipe.servingCount),
    title: recipe.title,
    updatedAt: recipe.updatedAt.toISOString(),
  };
}

function readNutrition(recipe: RecipeRow): RecipeNutrition | null {
  const values = [
    recipe.nutritionKcal,
    recipe.nutritionProteinGrams,
    recipe.nutritionCarbsGrams,
    recipe.nutritionFatGrams,
  ];
  if (values.every((value) => value === null)) return null;
  if (values.some((value) => value === null)) {
    throw new Error('Persisted recipe nutrition is incomplete.');
  }
  return {
    carbsGrams: Number(recipe.nutritionCarbsGrams),
    fatGrams: Number(recipe.nutritionFatGrams),
    kcal: Number(recipe.nutritionKcal),
    proteinGrams: Number(recipe.nutritionProteinGrams),
  };
}

function readRecipe(
  recipe: RecipeRow,
  ingredients: ReadonlyArray<{
    name: string;
    preparationNote: string;
    quantity: string;
    unit: string;
  }>,
  steps: ReadonlyArray<{ instruction: string }>,
  tags: ReadonlyArray<{ category: string; value: string }>,
): StoredRecipe {
  const mealTypes = tagValues(tags, 'meal_type') as MealType[];
  return {
    ...readRecipeSummary(recipe, mealTypes),
    description: recipe.description,
    ingredients: ingredients.map((ingredient) => ({
      ...ingredient,
      quantity: Number(ingredient.quantity),
    })),
    instructions: steps.map(({ instruction }) => instruction),
    mealTypes,
    source:
      recipe.sourceName === null && recipe.sourceUrl === null
        ? null
        : { name: recipe.sourceName ?? '', url: recipe.sourceUrl },
    tags: {
      cuisines: tagValues(tags, 'cuisine'),
      flavours: tagValues(tags, 'flavour'),
      proteins: tagValues(tags, 'protein'),
    },
  };
}

function planningStatus(
  mealTypes: ReadonlyArray<MealType>,
  nutrition: RecipeNutrition | null,
): StoredRecipeSummary['planningStatus'] {
  if (mealTypes.length === 0) return 'library-only';
  return nutrition === null ? 'needs-nutrition' : 'ready';
}

function tagValues(
  tags: ReadonlyArray<{ category: string; value: string }>,
  category: string,
): string[] {
  return tags
    .filter((tag) => tag.category === category)
    .map(({ value }) => value);
}
