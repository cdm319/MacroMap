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
          matchedIngredient(
            'Chicken breasts',
            400,
            'g',
            'chicken breast',
            'cofid:18-290',
            400,
          ),
          matchedIngredient(
            'olive oil',
            1,
            'tbsp',
            'olive oil',
            'cofid:17-038',
            13.65,
          ),
          ingredient('garlic', 2, 'cloves'),
          ingredient('lime', 1, 'item'),
        ],
        servingCount: 2,
      },
      {
        id: secondRecipeId,
        ingredients: [
          matchedIngredient(
            'chicken breast fillets',
            1,
            'lb',
            'chicken breast',
            'cofid:18-290',
            453.59237,
          ),
          matchedIngredient(
            'extra virgin olive oil',
            20,
            'ml',
            'olive oil',
            'cofid:17-038',
            18.2,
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
      { name: 'garlic', quantity: 13.5, reviewRequired: false, unit: 'g' },
      { name: 'lime', quantity: 77, reviewRequired: false, unit: 'g' },
      {
        name: 'olive oil',
        quantity: 36.25,
        reviewRequired: false,
        unit: 'ml',
      },
    ]);
  });

  it('merges approved solid variants by weight and keeps true liquids in millilitres', () => {
    const ingredients = [
      matchedIngredient(
        'chicken breast',
        1,
        'item',
        'chicken breast',
        'cofid:18-290',
        200,
        'medium',
      ),
      matchedIngredient(
        'chicken breasts',
        300,
        'g',
        'chicken breast',
        'cofid:18-290',
        300,
      ),
      matchedIngredient(
        'butter',
        1,
        'tbsp',
        'butter',
        'cofid:17-685',
        14.4,
        'medium',
      ),
      matchedIngredient(
        'melted butter',
        20,
        'g',
        'butter',
        'cofid:17-685',
        20,
        'medium',
      ),
      matchedIngredient('egg', 1, 'item', 'egg', 'cofid:12-937', 60, 'medium'),
      matchedIngredient(
        'large eggs',
        2,
        'items',
        'egg',
        'cofid:12-937',
        140,
        'medium',
      ),
      ingredient('coriander', 1, 'tbsp'),
      ingredient('baking powder', 1, 'tbsp'),
      matchedIngredient(
        'curry powder',
        1,
        'tbsp',
        'curry powder',
        'label:generic-curry-powder',
        6,
      ),
      matchedIngredient(
        'chilli flakes',
        1,
        'tsp',
        'chilli flake',
        'label:generic-chilli-flakes',
        2,
      ),
      ingredient('coconut oil', 1, 'tbsp'),
      ingredient('cornflour', 1, 'tbsp'),
      ingredient('golden caster sugar', 1, 'tbsp'),
      ingredient('plain flour', 1, 'cup'),
      ingredient('honey', 1, 'tbsp'),
      ingredient('olive oil', 1, 'tbsp'),
      ingredient('milk', 100, 'ml'),
    ];

    const items = generateGroceryItems(
      weeklyPlan([meal(firstRecipeId, 'Everything', 1)]),
      [{ id: firstRecipeId, ingredients, servingCount: 1 }],
    );

    expect(items).toHaveLength(14);
    expect(items).toEqual(
      expect.arrayContaining([
        {
          name: 'chicken breast',
          quantity: 500,
          reviewRequired: false,
          unit: 'g',
        },
        { name: 'butter', quantity: 34.4, reviewRequired: false, unit: 'g' },
        { name: 'egg', quantity: 200, reviewRequired: false, unit: 'g' },
        { name: 'coriander', quantity: 1.05, reviewRequired: false, unit: 'g' },
        {
          name: 'baking powder',
          quantity: 15,
          reviewRequired: true,
          unit: 'g',
        },
        { name: 'curry powder', quantity: 6, reviewRequired: false, unit: 'g' },
        { name: 'chilli flake', quantity: 2, reviewRequired: false, unit: 'g' },
        {
          name: 'coconut oil',
          quantity: 13.8,
          reviewRequired: false,
          unit: 'g',
        },
        { name: 'cornflour', quantity: 8.25, reviewRequired: false, unit: 'g' },
        {
          name: 'golden caster sugar',
          quantity: 12.75,
          reviewRequired: false,
          unit: 'g',
        },
        {
          name: 'plain flour',
          quantity: 127.2,
          reviewRequired: false,
          unit: 'g',
        },
        { name: 'honey', quantity: 15, reviewRequired: false, unit: 'ml' },
        { name: 'olive oil', quantity: 15, reviewRequired: false, unit: 'ml' },
        { name: 'milk', quantity: 100, reviewRequired: false, unit: 'ml' },
      ]),
    );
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
        quantity: 60,
        reviewRequired: true,
        unit: 'g',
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
): GroceryRecipe['ingredients'][number] {
  return { name, nutritionMatch: null, quantity, unit };
}

function matchedIngredient(
  name: string,
  quantity: number,
  unit: string,
  canonicalName: string,
  id: string,
  grams: number,
  matchConfidence: 'high' | 'low' | 'medium' = 'high',
  reviewRequired = false,
): GroceryRecipe['ingredients'][number] {
  return {
    name,
    nutritionMatch: {
      grams,
      id,
      matchConfidence,
      name: canonicalName,
      reviewRequired,
    },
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
