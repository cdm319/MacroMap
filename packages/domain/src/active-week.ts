import type {
  GroceryListMutation,
  PlannedMealSnapshot,
  RecipeNutrition,
  RecipeNutritionProvenance,
  RecipeSnapshot,
  WeeklyPlanMutation,
} from '@macromap/contracts';
import {
  generateGroceryItems,
  groceryItemKey,
  type GroceryNutritionMatch,
  type GroceryRecipe,
} from './grocery-list.js';
import type { GeneratedWeeklyPlan } from './planner.js';
import { buildWeeklyPlanDiagnostics } from './planner.js';

export interface StoredGroceryItem {
  readonly checked: boolean;
  readonly generatedKey: string | null;
  readonly id: string;
  readonly name: string;
  readonly overridden: boolean;
  readonly quantity: number;
  readonly removed: boolean;
  readonly required?: boolean;
  readonly reviewRequired: boolean;
  readonly source: 'generated' | 'user';
  readonly unit: string;
}

type ActiveMealChange = Exclude<
  WeeklyPlanMutation,
  { readonly action: 'set-pin' }
>;

export function createMealSnapshots(
  plan: GeneratedWeeklyPlan,
  recipes: ReadonlyArray<RecipeSnapshot>,
): PlannedMealSnapshot[] {
  const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));

  return plan.days.flatMap((day) =>
    day.slots.flatMap((slot) => {
      if (slot.meal === null) return [];
      const recipe = recipesById.get(slot.meal.recipeId);
      if (recipe === undefined) {
        throw new RangeError(
          `Recipe data is unavailable for ${slot.meal.recipeTitle}.`,
        );
      }
      return [
        {
          date: day.date,
          mealType: slot.mealType,
          recipe: structuredClone(recipe),
        },
      ];
    }),
  );
}

export function createActiveGroceryItems(
  plan: GeneratedWeeklyPlan,
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
  createId: () => string,
): StoredGroceryItem[] {
  const recipes = uniqueRecipes(snapshots).map(snapshotGroceryRecipe);
  return generateGroceryItems(plan, recipes).map((item) => ({
    ...item,
    checked: false,
    generatedKey: groceryItemKey(item.name, item.unit),
    id: createId(),
    overridden: false,
    removed: false,
    required: true,
    source: 'generated',
  }));
}

export function reviseActiveWeek(
  plan: GeneratedWeeklyPlan,
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
  change: ActiveMealChange,
  replacement: RecipeSnapshot | null,
  people: ReadonlyArray<{ readonly displayName: string; readonly id: string }>,
): {
  readonly plan: GeneratedWeeklyPlan;
  readonly snapshots: ReadonlyArray<PlannedMealSnapshot>;
} {
  const revisedPlan = changeActiveMeal(plan, change, replacement);
  const revisedSnapshots =
    change.action === 'replace-meal'
      ? replaceSnapshot(snapshots, change, replacement)
      : [...snapshots];
  const days = revisedPlan.days.map((day) => ({
    ...day,
    macros: day.macros.map(({ personId, target }) => ({
      personId,
      planned: plannedMacros(day, revisedSnapshots, personId),
      target,
    })),
    slots: day.slots.map((slot) => ({ ...slot, pinned: false })),
  }));
  const diagnosticRecipes = revisedSnapshots.map(({ recipe }) => ({
    id: recipe.id,
    mealTypes: recipe.mealTypes,
    nutritionConfidence: recipe.nutritionProvenance?.confidence ?? 'confirmed',
    title: recipe.title,
  }));
  return {
    plan: {
      days,
      diagnostics: buildWeeklyPlanDiagnostics(days, diagnosticRecipes, people),
      seed: revisedPlan.seed,
      weekStart: revisedPlan.weekStart,
    },
    snapshots: revisedSnapshots,
  };
}

export function reconcileActiveGroceryItems(
  plan: GeneratedWeeklyPlan,
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
  current: ReadonlyArray<StoredGroceryItem>,
  createId: () => string,
): StoredGroceryItem[] {
  const existing = new Map(
    current.flatMap((item) =>
      item.source === 'generated' && item.generatedKey !== null
        ? [[item.generatedKey, item] as const]
        : [],
    ),
  );
  const requiredKeys = new Set<string>();
  const generated = createActiveGroceryItems(plan, snapshots, createId).map(
    (item) => {
      const key = item.generatedKey!;
      requiredKeys.add(key);
      const previous = existing.get(key);
      if (previous === undefined) return item;
      if (previous.overridden || previous.removed) {
        return { ...previous, required: true };
      }
      return {
        ...item,
        checked: previous.checked,
        id: previous.id,
      };
    },
  );
  const dormant = current
    .filter(
      (item) =>
        item.source === 'generated' &&
        item.generatedKey !== null &&
        !requiredKeys.has(item.generatedKey),
    )
    .map((item) => ({ ...item, required: false }));
  const userItems = current.filter((item) => item.source === 'user');
  return [...generated, ...dormant, ...userItems];
}

export function applyGroceryMutation(
  items: ReadonlyArray<StoredGroceryItem>,
  mutation: GroceryListMutation,
  createId: () => string,
): StoredGroceryItem[] {
  if (mutation.action === 'add-item') {
    return [
      ...items,
      {
        checked: false,
        generatedKey: null,
        id: createId(),
        name: mutation.name,
        overridden: true,
        quantity: mutation.quantity,
        removed: false,
        reviewRequired: false,
        source: 'user',
        unit: mutation.unit,
      },
    ];
  }

  let found = false;
  const updated = items.flatMap((item) => {
    if (item.id !== mutation.itemId) return [item];
    found = true;
    if (mutation.action === 'remove-item') {
      return item.source === 'generated' ? [{ ...item, removed: true }] : [];
    }
    if (mutation.action === 'set-checked') {
      return [{ ...item, checked: mutation.checked }];
    }
    return [
      {
        ...item,
        name: mutation.name,
        overridden: true,
        quantity: mutation.quantity,
        unit: mutation.unit,
      },
    ];
  });
  if (!found) throw new RangeError('Grocery item not found.');
  return updated;
}

export function visibleGroceryItems(
  items: ReadonlyArray<StoredGroceryItem>,
): Array<
  Pick<
    StoredGroceryItem,
    | 'checked'
    | 'id'
    | 'name'
    | 'quantity'
    | 'reviewRequired'
    | 'source'
    | 'unit'
  >
> {
  return items
    .filter((item) => !item.removed && item.required !== false)
    .map(({ checked, id, name, quantity, reviewRequired, source, unit }) => ({
      checked,
      id,
      name,
      quantity,
      reviewRequired,
      source,
      unit,
    }));
}

export function londonDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Europe/London',
    year: 'numeric',
  }).formatToParts(now);
  const value = new Map(parts.map(({ type, value }) => [type, value]));
  return `${value.get('year')}-${value.get('month')}-${value.get('day')}`;
}

export function unpinPlan(plan: GeneratedWeeklyPlan): GeneratedWeeklyPlan {
  return {
    days: plan.days.map((day) => ({
      ...day,
      slots: day.slots.map((slot) => ({ ...slot, pinned: false })),
    })),
    diagnostics: plan.diagnostics,
    seed: plan.seed,
    weekStart: plan.weekStart,
  };
}

function uniqueRecipes(
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
): RecipeSnapshot[] {
  return [
    ...new Map(
      snapshots.map(({ recipe }) => [recipe.id, recipe] as const),
    ).values(),
  ];
}

function snapshotGroceryRecipe(recipe: RecipeSnapshot): GroceryRecipe {
  const matches = nutritionMatches(recipe.nutritionProvenance);
  return {
    id: recipe.id,
    ingredients: recipe.ingredients.map((ingredient, index) => ({
      name: ingredient.name,
      nutritionMatch: matches.get(index) ?? null,
      quantity: ingredient.quantity,
      unit: ingredient.unit,
    })),
    servingCount: recipe.servingCount,
  };
}

function nutritionMatches(
  provenance: RecipeNutritionProvenance | null,
): Map<number, GroceryNutritionMatch> {
  const matches = new Map<number, GroceryNutritionMatch>();
  if (provenance === null || !('matches' in provenance)) return matches;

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

function changeActiveMeal(
  plan: GeneratedWeeklyPlan,
  change: ActiveMealChange,
  replacement: RecipeSnapshot | null,
): GeneratedWeeklyPlan {
  let changed = false;
  const days = plan.days.map((day) => ({
    ...day,
    slots: day.slots.map((slot) => {
      if (day.date !== change.date || slot.mealType !== change.mealType) {
        return slot;
      }
      if (slot.meal === null) {
        throw new RangeError('An empty active meal cannot be changed.');
      }
      changed = true;
      if (change.action === 'replace-meal') {
        if (
          replacement === null ||
          replacement.nutrition === null ||
          !replacement.mealTypes.includes(change.mealType)
        ) {
          throw new RangeError('Choose a planning-ready recipe for this meal.');
        }
        return {
          ...slot,
          meal: {
            ...slot.meal,
            recipeId: replacement.id,
            recipeTitle: replacement.title,
          },
        };
      }
      if (![0.5, 0.75, 1, 1.5, 2].includes(change.servings)) {
        throw new RangeError(
          'Choose a valid portion between 0.5 and 2 servings.',
        );
      }
      if (
        !slot.meal.portions.some(({ personId }) => personId === change.personId)
      ) {
        throw new RangeError('Choose a profile in this weekly plan.');
      }
      const portions = slot.meal.portions.map((portion) =>
        portion.personId === change.personId
          ? { ...portion, servings: change.servings }
          : portion,
      );
      return {
        ...slot,
        meal: {
          ...slot.meal,
          batchServings: portions.reduce(
            (total, portion) => total + portion.servings,
            0,
          ),
          portions,
        },
      };
    }),
  }));
  if (!changed) throw new RangeError('Choose a meal in this weekly plan.');
  return { ...plan, days };
}

function replaceSnapshot(
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
  change: Extract<WeeklyPlanMutation, { action: 'replace-meal' }>,
  replacement: RecipeSnapshot | null,
): PlannedMealSnapshot[] {
  if (replacement === null) {
    throw new RangeError('Choose a planning-ready recipe for this meal.');
  }
  let replaced = false;
  const updated = snapshots.map((snapshot) => {
    if (
      snapshot.date !== change.date ||
      snapshot.mealType !== change.mealType
    ) {
      return snapshot;
    }
    replaced = true;
    return { ...snapshot, recipe: structuredClone(replacement) };
  });
  if (!replaced) throw new RangeError('Recipe snapshot is unavailable.');
  return updated;
}

function plannedMacros(
  day: GeneratedWeeklyPlan['days'][number],
  snapshots: ReadonlyArray<PlannedMealSnapshot>,
  personId: string,
): RecipeNutrition {
  const total = emptyMacros();
  for (const slot of day.slots) {
    if (slot.meal === null) continue;
    const snapshot = snapshots.find(
      (item) => item.date === day.date && item.mealType === slot.mealType,
    );
    const nutrition = snapshot?.recipe.nutrition;
    if (nutrition === null || nutrition === undefined) {
      throw new RangeError('Recipe snapshot nutrition is unavailable.');
    }
    const servings = slot.meal.portions.find(
      (portion) => portion.personId === personId,
    )?.servings;
    if (servings === undefined) continue;
    total.carbsGrams += nutrition.carbsGrams * servings;
    total.fatGrams += nutrition.fatGrams * servings;
    total.kcal += nutrition.kcal * servings;
    total.proteinGrams += nutrition.proteinGrams * servings;
  }
  return {
    carbsGrams: roundMacro(total.carbsGrams),
    fatGrams: roundMacro(total.fatGrams),
    kcal: roundMacro(total.kcal),
    proteinGrams: roundMacro(total.proteinGrams),
  };
}

function emptyMacros(): {
  carbsGrams: number;
  fatGrams: number;
  kcal: number;
  proteinGrams: number;
} {
  return { carbsGrams: 0, fatGrams: 0, kcal: 0, proteinGrams: 0 };
}

function roundMacro(value: number): number {
  return Math.round(value * 10) / 10;
}
