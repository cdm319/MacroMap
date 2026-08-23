import {
  WeeklyPlanVersionConflictError,
  type StoredWeeklyPlan,
  type WeeklyPlanContext,
  type WeeklyPlanRepository,
} from '@macromap/database';
import type { GeneratedWeeklyPlan } from '@macromap/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handlePlannerRequest } from './planner-handler.js';
import {
  generateScheduledWeeklyDrafts,
  nextMondayInLondon,
} from './scheduled-plans.js';

const subject = 'subject-1';
const recipeId = '00000000-0000-4000-8000-000000000201';
const context: WeeklyPlanContext = {
  people: [
    {
      displayName: 'Chris',
      id: '00000000-0000-4000-8000-000000000101',
      macroTargets: {
        carbsGrams: 200,
        fatGrams: 80,
        kcal: 2_000,
        proteinGrams: 180,
      },
    },
  ],
  recentDinnerRecipeIds: [],
  recipes: [
    {
      id: recipeId,
      ingredients: ['oats'],
      mealTypes: ['breakfast', 'lunch', 'dinner'],
      nutrition: {
        carbsGrams: 50,
        fatGrams: 20,
        kcal: 500,
        proteinGrams: 45,
      },
      nutritionConfidence: 'high',
      tags: { cuisines: [], flavours: [], proteins: [] },
      title: 'Planning recipe',
    },
  ],
  snackReserve: 0.15,
};

describe('scheduled weekly plans', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['2026-03-27T17:00:00Z', '2026-03-30'],
    ['2026-10-23T16:00:00Z', '2026-10-26'],
  ])('selects the next London Monday from %s', (now, expected) => {
    expect(nextMondayInLondon(new Date(now))).toBe(expected);
  });

  it('creates a missing draft once and leaves existing drafts unchanged', async () => {
    const existingPlan = storedPlan({
      days: [],
      diagnostics: [],
      seed: '2026-03-30',
      weekStart: '2026-03-30',
    });
    const stored = new Set(['subject-2']);
    const replace = vi.fn(
      async (requestedSubject: string, plan: GeneratedWeeklyPlan) => {
        stored.add(requestedSubject);
        return storedPlan(plan);
      },
    );
    const repository = planningRepository({
      find: vi.fn(async (requestedSubject: string) =>
        stored.has(requestedSubject) ? existingPlan : undefined,
      ),
      listPlanningSubjects: vi.fn().mockResolvedValue([subject, 'subject-2']),
      replace,
    });
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const first = await handlePlannerRequest(
      repository,
      { kind: 'weekly-plan-schedule' },
      new Date('2026-03-27T17:00:00Z'),
    );
    const retry = await handlePlannerRequest(
      repository,
      { kind: 'weekly-plan-schedule' },
      new Date('2026-03-27T17:05:00Z'),
    );

    expect(first).toEqual({
      generated: 1,
      ineligible: 0,
      skipped: 1,
      weekStart: '2026-03-30',
    });
    expect(retry).toEqual({
      generated: 0,
      ineligible: 0,
      skipped: 2,
      weekStart: '2026-03-30',
    });
    expect(replace).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(
      subject,
      expect.objectContaining({ weekStart: '2026-03-30' }),
      undefined,
    );
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('skips households that are not ready for planning', async () => {
    const result = await generateScheduledWeeklyDrafts(
      planningRepository({
        loadContext: vi.fn().mockResolvedValue({
          ...context,
          people: [{ ...context.people[0]!, macroTargets: null }],
        }),
      }),
      new Date('2026-03-27T17:00:00Z'),
    );

    expect(result).toEqual({
      generated: 0,
      ineligible: 1,
      skipped: 0,
      weekStart: '2026-03-30',
    });
  });

  it('treats concurrent draft creation as an idempotent skip', async () => {
    const result = await generateScheduledWeeklyDrafts(
      planningRepository({
        replace: vi
          .fn()
          .mockRejectedValue(new WeeklyPlanVersionConflictError()),
      }),
      new Date('2026-03-27T17:00:00Z'),
    );

    expect(result).toMatchObject({ generated: 0, skipped: 1 });
  });
});

function planningRepository(
  overrides: Partial<WeeklyPlanRepository> = {},
): WeeklyPlanRepository {
  return {
    approve: vi.fn().mockResolvedValue(undefined),
    find: vi.fn().mockResolvedValue(undefined),
    findActiveGroceryList: vi.fn().mockResolvedValue(undefined),
    findActiveWeek: vi.fn().mockResolvedValue(undefined),
    listApproved: vi.fn().mockResolvedValue([]),
    listPlanningSubjects: vi.fn().mockResolvedValue([subject]),
    loadContext: vi.fn().mockResolvedValue(context),
    loadGroceryRecipes: vi.fn().mockResolvedValue([]),
    loadSnapshotRecipes: vi.fn().mockResolvedValue([]),
    replace: vi.fn(async (_subject, plan) => storedPlan(plan)),
    saveActiveWeek: vi.fn().mockResolvedValue(undefined),
    saveGroceryList: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function storedPlan(plan: GeneratedWeeklyPlan): StoredWeeklyPlan {
  return {
    ...plan,
    approvedAt: null,
    generatedAt: '2026-03-27T17:00:00.000Z',
    id: '00000000-0000-4000-8000-000000000401',
    status: 'draft',
    version: 1,
  };
}
