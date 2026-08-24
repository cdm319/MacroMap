import { describe, expect, it } from 'vitest';
import {
  generateWeeklyPlan,
  setWeeklyPlanMealPinned,
  type PlanningRecipe,
  type WeeklyPlanningInput,
} from './planner.js';
import { reviseWeeklyPlan } from './weekly-plan-revision.js';

const chickenId = '00000000-0000-4000-8000-000000000201';
const vegetableId = '00000000-0000-4000-8000-000000000202';
const omeletteId = '00000000-0000-4000-8000-000000000203';
const muffinId = '00000000-0000-4000-8000-000000000204';
const overnightOatsId = '00000000-0000-4000-8000-000000000205';
const chocolateOatsId = '00000000-0000-4000-8000-000000000206';
const personId = '00000000-0000-4000-8000-000000000101';

const chicken = recipe(chickenId, 'Chicken bowl');
const vegetables = recipe(vegetableId, 'Summer vegetable bowl');

describe('weekly plan revision', () => {
  it('replaces only the requested slot with an eligible saved recipe', () => {
    const current = generateWeeklyPlan(planningInput([chicken]));
    const input = planningInput([chicken, vegetables]);
    const result = reviseWeeklyPlan(input, current, {
      confidence: 'high',
      operations: [
        {
          candidateRecipeIds: [vegetableId],
          date: '2026-08-26',
          mealType: 'dinner',
          type: 'replace-slot',
        },
      ],
      schemaVersion: 2,
      summary: 'Replace Wednesday dinner.',
    });

    expect(result.changes).toEqual([
      'Wednesday dinner: Chicken bowl → Summer vegetable bowl.',
    ]);
    expect(
      recipeIds(result.plan).filter((id) => id === vegetableId),
    ).toHaveLength(1);
    expect(result.plan.days[2]?.slots[2]).toMatchObject({
      meal: { recipeId: vegetableId },
      pinned: true,
    });
  });

  it('makes the minimum number of changes for a broad limit', () => {
    const current = generateWeeklyPlan(planningInput([chicken]));
    const result = reviseWeeklyPlan(
      planningInput([chicken, vegetables]),
      current,
      {
        confidence: 'high',
        operations: [
          {
            maximumOccurrences: 20,
            recipeIds: [chickenId],
            type: 'limit-recipes',
          },
        ],
        schemaVersion: 2,
        summary: 'Use chicken once less.',
      },
    );

    expect(result.changes).toHaveLength(1);
    expect(
      recipeIds(result.plan).filter((id) => id === chickenId),
    ).toHaveLength(20);
    expect(
      recipeIds(result.plan).filter((id) => id === vegetableId),
    ).toHaveLength(1);
  });

  it('uses only saved overnight oats for breakfast without changing other meals', () => {
    const omelette = recipe(omeletteId, 'Omelette', ['breakfast']);
    const muffin = recipe(muffinId, 'Breakfast muffin', ['breakfast']);
    const lunch = recipe(chickenId, 'Chicken bowl', ['lunch']);
    const dinner = recipe(vegetableId, 'Summer vegetable bowl', ['dinner']);
    const overnightOats = recipe(overnightOatsId, 'Blueberry overnight oats', [
      'breakfast',
    ]);
    const chocolateOats = recipe(chocolateOatsId, 'Chocolate overnight oats', [
      'breakfast',
    ]);
    const current = generateWeeklyPlan(
      planningInput([omelette, muffin, lunch, dinner]),
    );
    const result = reviseWeeklyPlan(
      planningInput([
        omelette,
        muffin,
        overnightOats,
        chocolateOats,
        lunch,
        dinner,
      ]),
      current,
      {
        confidence: 'high',
        operations: [
          {
            candidateRecipeIds: [overnightOatsId, chocolateOatsId],
            mealType: 'breakfast',
            type: 'restrict-meal-type',
          },
        ],
        schemaVersion: 2,
        summary: 'Use only overnight oats recipes for breakfast.',
      },
    );

    expect(result.changes).toHaveLength(7);
    const allowedBreakfasts = new Set([overnightOatsId, chocolateOatsId]);
    for (const [index, day] of result.plan.days.entries()) {
      expect(allowedBreakfasts.has(day.slots[0]!.meal!.recipeId)).toBe(true);
      expect(day.slots[0]!.pinned).toBe(true);
      expect(day.slots.slice(1)).toEqual(current.days[index]!.slots.slice(1));
    }
  });

  it('keeps pins authoritative for broad requests', () => {
    const generated = generateWeeklyPlan(planningInput([chicken]));
    const current = setWeeklyPlanMealPinned(generated, {
      date: '2026-08-24',
      mealType: 'breakfast',
      pinned: true,
    });

    expect(() =>
      reviseWeeklyPlan(planningInput([chicken, vegetables]), current, {
        confidence: 'high',
        operations: [
          {
            maximumOccurrences: 0,
            recipeIds: [chickenId],
            type: 'limit-recipes',
          },
        ],
        schemaVersion: 2,
        summary: 'Remove chicken.',
      }),
    ).toThrow('Pinned meals prevent MacroMap');
  });

  it('keeps pins authoritative for meal-type restrictions', () => {
    const omelette = recipe(omeletteId, 'Omelette', ['breakfast']);
    const overnightOats = recipe(overnightOatsId, 'Blueberry overnight oats', [
      'breakfast',
    ]);
    const current = setWeeklyPlanMealPinned(
      generateWeeklyPlan(
        planningInput([
          omelette,
          recipe(chickenId, 'Chicken bowl', ['lunch']),
          recipe(vegetableId, 'Summer vegetable bowl', ['dinner']),
        ]),
      ),
      {
        date: '2026-08-24',
        mealType: 'breakfast',
        pinned: true,
      },
    );

    expect(() =>
      reviseWeeklyPlan(
        planningInput([
          omelette,
          overnightOats,
          recipe(chickenId, 'Chicken bowl', ['lunch']),
          recipe(vegetableId, 'Summer vegetable bowl', ['dinner']),
        ]),
        current,
        {
          confidence: 'high',
          operations: [
            {
              candidateRecipeIds: [overnightOatsId],
              mealType: 'breakfast',
              type: 'restrict-meal-type',
            },
          ],
          schemaVersion: 2,
          summary: 'Use only overnight oats for breakfast.',
        },
      ),
    ).toThrow('Pinned meals prevent MacroMap');
  });

  it('rejects a high-confidence interpretation with no changes', () => {
    const current = generateWeeklyPlan(planningInput([chicken]));
    expect(() =>
      reviseWeeklyPlan(planningInput([chicken]), current, {
        confidence: 'high',
        operations: [],
        schemaVersion: 2,
        summary: 'Breakfast updated.',
      }),
    ).toThrow('did not identify a plan change');
  });

  it('does not execute a low-confidence interpretation', () => {
    const current = generateWeeklyPlan(planningInput([chicken]));
    expect(() =>
      reviseWeeklyPlan(planningInput([chicken, vegetables]), current, {
        confidence: 'low',
        operations: [],
        schemaVersion: 2,
        summary: 'The request is ambiguous.',
      }),
    ).toThrow('more specific instruction');
  });
});

function planningInput(
  recipes: ReadonlyArray<PlanningRecipe>,
): WeeklyPlanningInput {
  return {
    people: [
      {
        displayName: 'Chris',
        id: personId,
        macroTargets: {
          carbsGrams: 200,
          fatGrams: 60,
          kcal: 1_765,
          proteinGrams: 130,
        },
      },
    ],
    recentDinnerRecipeIds: [],
    recipes,
    snackReserve: 0.15,
    weekStart: '2026-08-24',
  };
}

function recipe(
  id: string,
  title: string,
  mealTypes: PlanningRecipe['mealTypes'] = ['breakfast', 'lunch', 'dinner'],
): PlanningRecipe {
  return {
    id,
    ingredients: [title],
    mealTypes,
    nutrition: {
      carbsGrams: 50,
      fatGrams: 15,
      kcal: 500,
      proteinGrams: 40,
    },
    nutritionConfidence: 'high',
    tags: { cuisines: [], flavours: [], proteins: [] },
    title,
  };
}

function recipeIds(plan: ReturnType<typeof generateWeeklyPlan>): string[] {
  return plan.days.flatMap((day) =>
    day.slots.flatMap((slot) =>
      slot.meal === null ? [] : [slot.meal.recipeId],
    ),
  );
}
