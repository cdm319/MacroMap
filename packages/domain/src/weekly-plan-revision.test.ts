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
      schemaVersion: 1,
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
        schemaVersion: 1,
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
        schemaVersion: 1,
        summary: 'Remove chicken.',
      }),
    ).toThrow('Pinned meals prevent MacroMap');
  });

  it('does not execute a low-confidence interpretation', () => {
    const current = generateWeeklyPlan(planningInput([chicken]));
    expect(() =>
      reviseWeeklyPlan(planningInput([chicken, vegetables]), current, {
        confidence: 'low',
        operations: [],
        schemaVersion: 1,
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

function recipe(id: string, title: string): PlanningRecipe {
  return {
    id,
    ingredients: [title],
    mealTypes: ['breakfast', 'lunch', 'dinner'],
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
