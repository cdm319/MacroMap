import type {
  GroceryListMutation,
  PlannedMealSnapshot,
  RecipeNutritionProvenance,
  RecipeSnapshot,
} from '@macromap/contracts';
import {
  generateGroceryItems,
  groceryItemKey,
  type GroceryNutritionMatch,
  type GroceryRecipe,
} from './grocery-list.js';
import type { GeneratedWeeklyPlan } from './planner.js';

export interface StoredGroceryItem {
  readonly checked: boolean;
  readonly generatedKey: string | null;
  readonly id: string;
  readonly name: string;
  readonly overridden: boolean;
  readonly quantity: number;
  readonly removed: boolean;
  readonly reviewRequired: boolean;
  readonly source: 'generated' | 'user';
  readonly unit: string;
}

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
    source: 'generated',
  }));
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
    .filter((item) => !item.removed)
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
