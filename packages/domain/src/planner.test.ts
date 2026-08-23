import { describe, expect, it } from 'vitest';
import {
  generateWeeklyPlan,
  replaceWeeklyPlanMeal,
  setWeeklyPlanMealPinned,
  setWeeklyPlanMealPortion,
  type PlanningRecipe,
  type WeeklyPlanningInput,
} from './planner.js';

const people = [
  {
    displayName: 'Chris',
    id: '00000000-0000-4000-8000-000000000101',
    macroTargets: {
      carbsGrams: 200,
      fatGrams: 80,
      kcal: 2_000,
      proteinGrams: 200,
    },
  },
  {
    displayName: 'Alex',
    id: '00000000-0000-4000-8000-000000000102',
    macroTargets: {
      carbsGrams: 150,
      fatGrams: 60,
      kcal: 1_500,
      proteinGrams: 150,
    },
  },
] as const;

function recipe(
  id: number,
  title: string,
  mealType: 'breakfast' | 'lunch' | 'dinner',
  nutrition: PlanningRecipe['nutrition'],
  options: Partial<PlanningRecipe> = {},
): PlanningRecipe {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    ingredients: [`ingredient ${id}`, 'olive oil'],
    mealTypes: [mealType],
    nutrition,
    nutritionConfidence: 'high',
    tags: {
      cuisines: [`cuisine ${id}`],
      flavours: [`flavour ${id}`],
      proteins: [`protein ${id}`],
    },
    title,
    ...options,
  };
}

function planningInput(
  recipes: ReadonlyArray<PlanningRecipe>,
  recentDinnerRecipeIds: ReadonlyArray<string> = [],
): WeeklyPlanningInput {
  return {
    people,
    recentDinnerRecipeIds,
    recipes,
    snackReserve: 0.15,
    weekStart: '2026-08-24',
  };
}

const breakfast = recipe(1, 'Oats', 'breakfast', {
  carbsGrams: 42.5,
  fatGrams: 17,
  kcal: 425,
  proteinGrams: 50,
});
const lunch = recipe(2, 'Chicken bowl', 'lunch', {
  carbsGrams: 51,
  fatGrams: 20.4,
  kcal: 510,
  proteinGrams: 60,
});
const dinnerNutrition = {
  carbsGrams: 76.5,
  fatGrams: 30.6,
  kcal: 765,
  proteinGrams: 90,
};

function scaleNutrition(
  nutrition: PlanningRecipe['nutrition'],
  factor: number,
): PlanningRecipe['nutrition'] {
  return {
    carbsGrams: nutrition.carbsGrams * factor,
    fatGrams: nutrition.fatGrams * factor,
    kcal: nutrition.kcal * factor,
    proteinGrams: nutrition.proteinGrams * factor,
  };
}

describe('weekly planner', () => {
  it('builds the complete week deterministically with quarter servings', () => {
    const recipes = [
      breakfast,
      lunch,
      ...Array.from({ length: 5 }, (_, index) =>
        recipe(index + 10, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
      ),
    ];

    const first = generateWeeklyPlan(planningInput(recipes));
    const second = generateWeeklyPlan(planningInput([...recipes].reverse()));

    expect(first).toEqual(second);
    expect(first.days).toHaveLength(7);
    expect(first.days[0]?.date).toBe('2026-08-24');
    expect(first.days[6]?.date).toBe('2026-08-30');
    expect(first.days.every(({ slots }) => slots.length === 3)).toBe(true);
    expect(
      first.days
        .flatMap(({ slots }) => slots)
        .every(({ meal }) =>
          meal?.portions.every(({ servings }) => (servings * 4) % 1 === 0),
        ),
    ).toBe(true);
    expect(first.days[0]?.macros).toEqual([
      {
        personId: people[0].id,
        planned: {
          carbsGrams: 170,
          fatGrams: 68,
          kcal: 1_700,
          proteinGrams: 200,
        },
        target: {
          carbsGrams: 200,
          fatGrams: 80,
          kcal: 1_700,
          proteinGrams: 200,
        },
      },
      {
        personId: people[1].id,
        planned: {
          carbsGrams: 127.5,
          fatGrams: 51,
          kcal: 1_275,
          proteinGrams: 150,
        },
        target: {
          carbsGrams: 150,
          fatGrams: 60,
          kcal: 1_275,
          proteinGrams: 150,
        },
      },
    ]);
    expect(first.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'DAILY_MACROS_OUTSIDE_TARGET' }),
    );
  });

  it('uses recipe identifiers to break seeded hash collisions', () => {
    const recipes = [79_599, 262_382].map((id) =>
      recipe(id, `Recipe ${id}`, 'breakfast', breakfast.nutrition, {
        mealTypes: ['breakfast', 'lunch', 'dinner'],
      }),
    );

    expect(generateWeeklyPlan(planningInput(recipes))).toEqual(
      generateWeeklyPlan(planningInput([...recipes].reverse())),
    );
  });

  it('uses five distinct dinners and avoids recent dinners when equivalents exist', () => {
    const dinners = Array.from({ length: 8 }, (_, index) =>
      recipe(index + 10, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
    );
    const plan = generateWeeklyPlan(
      planningInput([breakfast, lunch, ...dinners], [dinners[0]!.id]),
    );
    const plannedDinners = plan.days.map(
      ({ slots }) => slots.find(({ mealType }) => mealType === 'dinner')!.meal!,
    );

    expect(
      new Set(plannedDinners.map(({ recipeId }) => recipeId)).size,
    ).toBeGreaterThanOrEqual(5);
    expect(
      plannedDinners.filter(({ recipeId }) => recipeId === dinners[0]!.id),
    ).toHaveLength(0);
  });

  it('varies meals when their macro fits differ slightly', () => {
    const breakfastFactors = [1, 0.95, 1.05, 0.9];
    const lunchFactors = [1, 0.95, 1.05, 0.9, 1.1];
    const dinnerFactors = [1, 0.95, 1.05, 0.9, 1.1, 0.92, 1.08];
    const breakfasts = breakfastFactors.map((factor, index) =>
      recipe(
        index + 20,
        `Breakfast ${index + 1}`,
        'breakfast',
        scaleNutrition(breakfast.nutrition, factor),
      ),
    );
    const lunches = lunchFactors.map((factor, index) =>
      recipe(
        index + 30,
        `Lunch ${index + 1}`,
        'lunch',
        scaleNutrition(lunch.nutrition, factor),
      ),
    );
    const dinners = dinnerFactors.map((factor, index) =>
      recipe(
        index + 40,
        `Dinner ${index + 1}`,
        'dinner',
        scaleNutrition(dinnerNutrition, factor),
      ),
    );
    const plan = generateWeeklyPlan(
      planningInput([...breakfasts, ...lunches, ...dinners]),
    );

    expectVariationTargets(plan);
  });

  it('keeps normal variety when recipes need complementary meals', () => {
    const breakfasts = [1, 0.7, 1.3, 0.8].map((factor, index) =>
      recipe(
        index + 50,
        `Breakfast ${index + 1}`,
        'breakfast',
        scaleNutrition(breakfast.nutrition, factor),
      ),
    );
    const lunches = [1, 0.7, 1.3, 0.8, 1.2].map((factor, index) =>
      recipe(
        index + 60,
        `Lunch ${index + 1}`,
        'lunch',
        scaleNutrition(lunch.nutrition, factor),
      ),
    );
    const dinners = [1, 0.8, 1.2, 0.85, 1.15, 0.9].map((factor, index) =>
      recipe(
        index + 70,
        `Dinner ${index + 1}`,
        'dinner',
        scaleNutrition(dinnerNutrition, factor),
      ),
    );

    const plan = generateWeeklyPlan(
      planningInput([...breakfasts, ...lunches, ...dinners]),
    );

    expectVariationTargets(plan);
    expect(plan.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'DAILY_MACROS_OUTSIDE_TARGET' }),
    );
  });

  it('keeps a macro-suitable meal when the alternatives are materially worse', () => {
    const poorBreakfasts = Array.from({ length: 3 }, (_, index) =>
      recipe(index + 60, `Poor breakfast ${index + 1}`, 'breakfast', {
        carbsGrams: 5,
        fatGrams: 1,
        kcal: 50,
        proteinGrams: 1,
      }),
    );
    const plan = generateWeeklyPlan(
      planningInput([
        breakfast,
        ...poorBreakfasts,
        lunch,
        recipe(70, 'Dinner', 'dinner', dinnerNutrition),
      ]),
    );

    expect([...recipeCounts(plan, 'breakfast').keys()]).toEqual([breakfast.id]);
  });

  it('never automatically allocates more than one serving to a person', () => {
    const lightMeal = recipe(
      80,
      'Light meal',
      'breakfast',
      {
        carbsGrams: 10,
        fatGrams: 3,
        kcal: 120,
        proteinGrams: 10,
      },
      { mealTypes: ['breakfast', 'lunch', 'dinner'] },
    );
    const plan = generateWeeklyPlan(planningInput([lightMeal]));

    expect(
      plan.days
        .flatMap(({ slots }) => slots)
        .flatMap(({ meal }) => meal?.portions ?? [])
        .every(({ servings }) => servings <= 1),
    ).toBe(true);
  });

  it('reports unavoidable breakfast and lunch repetition', () => {
    const plan = generateWeeklyPlan(
      planningInput([
        breakfast,
        lunch,
        recipe(10, 'Only dinner', 'dinner', dinnerNutrition),
      ]),
    );

    expect(plan.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'BREAKFAST_REPEATED',
        'BREAKFAST_VARIETY_LOW',
        'LUNCH_REPEATED',
        'LUNCH_VARIETY_LOW',
      ]),
    );
  });

  it('handles a 500-recipe library without candidate-score explosion', () => {
    const recipes = Array.from({ length: 500 }, (_, index) =>
      recipe(index + 100, `Recipe ${index + 1}`, 'breakfast', dinnerNutrition, {
        ingredients: Array.from(
          { length: 12 },
          (_, ingredient) => `ingredient ${index}-${ingredient}`,
        ),
        mealTypes: ['breakfast', 'lunch', 'dinner'],
      }),
    );

    const plan = generateWeeklyPlan(planningInput(recipes));
    const reordered = generateWeeklyPlan(planningInput([...recipes].reverse()));
    const fixedSlots = plan.days.flatMap((day, dayIndex) =>
      day.slots.flatMap((slot, mealIndex) =>
        (dayIndex * 3 + mealIndex) % 2 === 0
          ? [
              {
                date: day.date,
                meal: slot.meal,
                mealType: slot.mealType,
                pinned: true,
              },
            ]
          : [],
      ),
    );
    const pinnedPlan = generateWeeklyPlan({
      ...planningInput(recipes),
      fixedSlots,
    });
    const adjustedPlan = setWeeklyPlanMealPortion(
      planningInput(recipes),
      plan,
      {
        date: '2026-08-24',
        mealType: 'breakfast',
        personId: people[0].id,
        servings: 0.5,
      },
    );

    expect(reordered).toEqual(plan);
    expect(
      pinnedPlan.days
        .flatMap(({ slots }) => slots)
        .filter(({ pinned }) => pinned),
    ).toHaveLength(fixedSlots.length);
    const adjustedSlot = adjustedPlan.days[0]?.slots[0];
    expect(adjustedSlot?.pinned).toBe(true);
    expect(
      adjustedSlot?.meal?.portions.find(
        ({ personId }) => personId === people[0].id,
      ),
    ).toEqual({ personId: people[0].id, servings: 0.5 });
    expect(plan.days).toHaveLength(7);
    expect(plan.days.every(({ slots }) => slots.length === 3)).toBe(true);
    expect(recipeCounts(plan, 'breakfast').size).toBeGreaterThanOrEqual(3);
    expect(recipeCounts(plan, 'lunch').size).toBeGreaterThanOrEqual(4);
    expect(recipeCounts(plan, 'dinner').size).toBeGreaterThanOrEqual(5);
    expect(
      plan.days.every((day) => {
        const recipeIds = day.slots.flatMap(({ meal }) =>
          meal === null ? [] : [meal.recipeId],
        );
        return new Set(recipeIds).size === recipeIds.length;
      }),
    ).toBe(true);
  }, 15_000);

  it('reports unavoidable same-day repetition', () => {
    const onlyRecipe = recipe(10, 'Every meal', 'breakfast', dinnerNutrition, {
      mealTypes: ['breakfast', 'lunch', 'dinner'],
    });
    const plan = generateWeeklyPlan(planningInput([onlyRecipe]));

    expect(plan.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'SAME_DAY_REPEATED' }),
    );
  });

  it('returns the best draft with honest diagnostics when constraints conflict', () => {
    const onlyDinner = recipe(10, 'Only dinner', 'dinner', dinnerNutrition, {
      nutritionConfidence: 'low',
    });
    const plan = generateWeeklyPlan(planningInput([onlyDinner]));

    expect(plan.days[0]?.slots.map(({ meal }) => meal === null)).toEqual([
      true,
      true,
      false,
    ]);
    expect(plan.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        'MEAL_TYPE_UNAVAILABLE',
        'DINNER_VARIETY_LOW',
        'DINNER_REPEATED',
        'DAILY_MACROS_OUTSIDE_TARGET',
        'LOW_CONFIDENCE_NUTRITION',
      ]),
    );
  });

  it('plans every unpinned slot around a future pinned meal', () => {
    const pinnedRecipe = recipe(
      90,
      'Pinned Sunday dinner',
      'dinner',
      dinnerNutrition,
      { mealTypes: ['breakfast', 'lunch', 'dinner'] },
    );
    const recipes = [
      pinnedRecipe,
      ...Array.from({ length: 4 }, (_, index) =>
        recipe(
          index + 100,
          `Breakfast ${index + 1}`,
          'breakfast',
          breakfast.nutrition,
        ),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        recipe(index + 110, `Lunch ${index + 1}`, 'lunch', lunch.nutrition),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        recipe(index + 120, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
      ),
    ];
    const fixedMeal = {
      batchServings: 1.75,
      portions: [
        { personId: people[0].id, servings: 1 },
        { personId: people[1].id, servings: 0.75 },
      ],
      recipeId: pinnedRecipe.id,
      recipeTitle: pinnedRecipe.title,
    };
    const input = {
      ...planningInput(recipes),
      fixedSlots: [
        {
          date: '2026-08-30',
          meal: fixedMeal,
          mealType: 'dinner' as const,
          pinned: true,
        },
      ],
    };

    const plan = generateWeeklyPlan(input);
    const reordered = generateWeeklyPlan({
      ...input,
      recipes: [...recipes].reverse(),
    });
    const sunday = plan.days[6]!;

    expect(reordered).toEqual(plan);
    expect(sunday.slots[2]).toEqual({
      meal: fixedMeal,
      mealType: 'dinner',
      pinned: true,
    });
    expect(
      sunday.slots
        .slice(0, 2)
        .every(({ meal }) => meal?.recipeId !== pinnedRecipe.id),
    ).toBe(true);
  });

  it('keeps conflicting pins and reports the resulting repetition', () => {
    const pinnedRecipe = recipe(91, 'Pinned dinner', 'dinner', dinnerNutrition);
    const fixedMeal = {
      batchServings: 1.75,
      portions: [
        { personId: people[0].id, servings: 1 },
        { personId: people[1].id, servings: 0.75 },
      ],
      recipeId: pinnedRecipe.id,
      recipeTitle: pinnedRecipe.title,
    };
    const plan = generateWeeklyPlan({
      ...planningInput([
        breakfast,
        lunch,
        pinnedRecipe,
        ...Array.from({ length: 5 }, (_, index) =>
          recipe(index + 130, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
        ),
      ]),
      fixedSlots: ['2026-08-24', '2026-08-25', '2026-08-26'].map((date) => ({
        date,
        meal: fixedMeal,
        mealType: 'dinner' as const,
        pinned: true,
      })),
    });

    expect(
      plan.days.slice(0, 3).map(({ slots }) => slots[2]?.meal?.recipeId),
    ).toEqual([pinnedRecipe.id, pinnedRecipe.id, pinnedRecipe.id]);
    expect(plan.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'DINNER_REPEATED' }),
    );
  });

  it('replaces and pins exactly one meal', () => {
    const replacement = recipe(
      95,
      'Replacement lunch',
      'lunch',
      lunch.nutrition,
    );
    const input = planningInput([
      breakfast,
      lunch,
      replacement,
      ...Array.from({ length: 5 }, (_, index) =>
        recipe(index + 10, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
      ),
    ]);
    const original = generateWeeklyPlan(input);

    const revised = replaceWeeklyPlanMeal(input, original, {
      date: '2026-08-24',
      mealType: 'lunch',
      recipeId: replacement.id,
    });

    expect(revised.days[0]?.slots[1]).toMatchObject({
      meal: { recipeId: replacement.id },
      pinned: true,
    });
    expect(
      revised.days.flatMap(({ slots }) => slots).filter((slot) => slot.pinned),
    ).toHaveLength(1);
    expect(revised.days.slice(1)).toEqual(original.days.slice(1));
    expect(revised.days[0]?.slots[0]).toEqual(original.days[0]?.slots[0]);
    expect(revised.days[0]?.slots[2]).toEqual(original.days[0]?.slots[2]);
  });

  it('changes one person portion, recalculates macros, and pins the meal', () => {
    const input = planningInput([
      breakfast,
      lunch,
      ...Array.from({ length: 5 }, (_, index) =>
        recipe(index + 10, `Dinner ${index + 1}`, 'dinner', dinnerNutrition),
      ),
    ]);
    const original = generateWeeklyPlan(input);

    const revised = setWeeklyPlanMealPortion(input, original, {
      date: '2026-08-24',
      mealType: 'dinner',
      personId: people[0].id,
      servings: 1.5,
    });

    expect(revised.days[0]?.slots[2]).toMatchObject({
      meal: {
        batchServings: 2.25,
        portions: [
          { personId: people[0].id, servings: 1.5 },
          { personId: people[1].id, servings: 0.75 },
        ],
      },
      pinned: true,
    });
    expect(revised.days[0]?.macros[0]?.planned).toEqual({
      carbsGrams: 208.3,
      fatGrams: 83.3,
      kcal: 2_082.5,
      proteinGrams: 245,
    });
    expect(revised.days[0]?.macros[1]).toEqual(original.days[0]?.macros[1]);
    expect(revised.days.slice(1)).toEqual(original.days.slice(1));
    expect(revised.days[0]?.slots.slice(0, 2)).toEqual(
      original.days[0]?.slots.slice(0, 2),
    );
    expect(() =>
      setWeeklyPlanMealPortion(input, original, {
        date: '2026-08-24',
        mealType: 'dinner',
        personId: people[0].id,
        servings: 0.25,
      }),
    ).toThrow('Choose a valid portion between 0.5 and 2 servings.');
  });

  it('toggles a pin without changing the planned meal', () => {
    const plan = generateWeeklyPlan(
      planningInput([
        breakfast,
        lunch,
        recipe(10, 'Dinner', 'dinner', dinnerNutrition),
      ]),
    );

    const pinned = setWeeklyPlanMealPinned(plan, {
      date: '2026-08-24',
      mealType: 'dinner',
      pinned: true,
    });

    expect(pinned.days[0]?.slots[2]).toEqual({
      ...plan.days[0]?.slots[2],
      pinned: true,
    });
    expect(pinned.days[0]?.macros).toEqual(plan.days[0]?.macros);
  });

  it('rejects a week that does not start on Monday', () => {
    expect(() =>
      generateWeeklyPlan({
        ...planningInput([breakfast, lunch]),
        weekStart: '2026-08-25',
      }),
    ).toThrow('Week start must be a Monday');
  });
});

function recipeCounts(
  plan: ReturnType<typeof generateWeeklyPlan>,
  mealType: 'breakfast' | 'lunch' | 'dinner',
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const day of plan.days) {
    const recipeId = day.slots.find((slot) => slot.mealType === mealType)?.meal
      ?.recipeId;
    if (recipeId !== undefined) {
      counts.set(recipeId, (counts.get(recipeId) ?? 0) + 1);
    }
  }
  return counts;
}

function expectVariationTargets(
  plan: ReturnType<typeof generateWeeklyPlan>,
): void {
  const breakfastCounts = recipeCounts(plan, 'breakfast');
  const lunchCounts = recipeCounts(plan, 'lunch');
  const dinnerCounts = recipeCounts(plan, 'dinner');

  expect(breakfastCounts.size).toBeGreaterThanOrEqual(3);
  expect(Math.max(...breakfastCounts.values())).toBeLessThanOrEqual(3);
  expect(lunchCounts.size).toBeGreaterThanOrEqual(4);
  expect(Math.max(...lunchCounts.values())).toBeLessThanOrEqual(2);
  expect(dinnerCounts.size).toBeGreaterThanOrEqual(5);
  expect(Math.max(...dinnerCounts.values())).toBeLessThanOrEqual(2);
}
