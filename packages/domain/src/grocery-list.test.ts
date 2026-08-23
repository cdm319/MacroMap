import { describe, expect, it } from 'vitest';
import { generateGroceryItems, type GroceryRecipe } from './grocery-list.js';
import type { GeneratedWeeklyPlan, PlannedMeal } from './planner.js';

const firstRecipeId = '00000000-0000-4000-8000-000000000201';
const secondRecipeId = '00000000-0000-4000-8000-000000000202';

describe('grocery list generation', () => {
  it('scales recipes and consolidates compatible quantities deterministically', () => {
    const recipes: GroceryRecipe[] = [
      {
        id: firstRecipeId,
        ingredients: [
          ingredient(
            'Chicken breasts',
            400,
            'g',
            'chicken breast',
            'cofid:18-290',
          ),
          ingredient('olive oil', 1, 'tbsp', 'olive oil', 'cofid:17-821'),
          ingredient('garlic', 2, 'cloves'),
          ingredient('lime', 1, 'item'),
        ],
        servingCount: 2,
      },
      {
        id: secondRecipeId,
        ingredients: [
          ingredient(
            'chicken breast fillets',
            1,
            'lb',
            'chicken breast',
            'cofid:18-290',
          ),
          ingredient(
            'extra virgin olive oil',
            20,
            'ml',
            'olive oil',
            'cofid:17-821',
          ),
          ingredient('garlic', 6, 'g'),
        ],
        servingCount: 4,
      },
    ];
    const plan = weeklyPlan([
      meal(firstRecipeId, 'Chicken dinner', 1.5),
      meal(firstRecipeId, 'Chicken dinner', 2),
      meal(secondRecipeId, 'Chicken lunch', 2),
    ]);

    const items = generateGroceryItems(plan, [...recipes].reverse());

    expect(items).toEqual([
      {
        name: 'chicken breast',
        quantity: 926.796185,
        reviewRequired: false,
        unit: 'g',
      },
      { name: 'garlic', quantity: 3.5, reviewRequired: true, unit: 'clove' },
      { name: 'garlic', quantity: 3, reviewRequired: true, unit: 'g' },
      { name: 'lime', quantity: 1.75, reviewRequired: false, unit: 'item' },
      {
        name: 'olive oil',
        quantity: 36.25,
        reviewRequired: false,
        unit: 'ml',
      },
    ]);
  });

  it('keeps unfamiliar incompatible measures separate for review', () => {
    const recipe: GroceryRecipe = {
      id: firstRecipeId,
      ingredients: [
        ingredient('spinach', 1, 'bag'),
        ingredient('spinach', 2, 'handfuls'),
      ],
      servingCount: 1,
    };

    expect(
      generateGroceryItems(weeklyPlan([meal(firstRecipeId, 'Spinach', 1)]), [
        recipe,
      ]),
    ).toEqual([
      { name: 'spinach', quantity: 1, reviewRequired: true, unit: 'bag' },
      {
        name: 'spinach',
        quantity: 2,
        reviewRequired: true,
        unit: 'handful',
      },
    ]);
  });

  it('fails rather than silently omitting a planned recipe', () => {
    expect(() =>
      generateGroceryItems(
        weeklyPlan([meal(firstRecipeId, 'Missing recipe', 1)]),
        [],
      ),
    ).toThrow('Recipe data is unavailable for Missing recipe.');
  });
});

function ingredient(
  name: string,
  quantity: number,
  unit: string,
  canonicalName: string | null = null,
  canonicalId: string | null = null,
): GroceryRecipe['ingredients'][number] {
  return {
    canonical:
      canonicalId === null || canonicalName === null
        ? null
        : { id: canonicalId, name: canonicalName },
    name,
    quantity,
    unit,
  };
}

function meal(
  recipeId: string,
  recipeTitle: string,
  batchServings: number,
): PlannedMeal {
  return { batchServings, portions: [], recipeId, recipeTitle };
}

function weeklyPlan(meals: ReadonlyArray<PlannedMeal>): GeneratedWeeklyPlan {
  let mealIndex = 0;
  return {
    days: Array.from({ length: 7 }, (_, day) => ({
      date: `2026-08-${String(24 + day).padStart(2, '0')}`,
      macros: [],
      slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
        meal: meals[mealIndex++] ?? null,
        mealType,
        pinned: false,
      })),
    })),
    diagnostics: [],
    seed: '2026-08-24',
    weekStart: '2026-08-24',
  };
}
