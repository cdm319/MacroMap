import type { RDSDataClient } from '@aws-sdk/client-rds-data';
import type { GeneratedWeeklyPlan } from '@macromap/domain';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ drizzle: vi.fn() }));

vi.mock('drizzle-orm/aws-data-api/pg', () => ({ drizzle: mocks.drizzle }));

import { createDataApiWeeklyPlanRepository } from './weekly-plan-data-api.js';

describe('Data API weekly plan repository', () => {
  it('lists planning subjects in a stable order', async () => {
    mocks.drizzle.mockReturnValue({
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          orderBy: vi
            .fn()
            .mockResolvedValue([
              { subject: 'subject-1' },
              { subject: 'subject-2' },
            ]),
        })),
      })),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(repository.listPlanningSubjects()).resolves.toEqual([
      'subject-1',
      'subject-2',
    ]);
  });

  it('loads authorised recipe quantities with their nutrition matches', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const recipeRows = [
      {
        id: recipeId,
        nutritionProvenance: {
          confidence: 'high',
          datasetVersion: '2021',
          matches: [
            {
              canonicalName: 'chicken breast',
              cofidCode: '18-290',
              cofidName: 'Chicken, breast, raw',
              grams: 400,
              ingredientIndex: 0,
              matchConfidence: 'high',
              quantitySource: 'metric',
            },
            {
              canonicalName: 'garlic',
              cofidCode: '13-145',
              cofidName: 'Garlic, raw',
              grams: 6,
              ingredientIndex: 1,
              matchConfidence: 'medium',
              quantitySource: 'estimated_count',
            },
          ],
          source: 'cofid',
        },
        servingCount: '2.00',
      },
    ];
    const ingredientRows = [
      {
        ingredientIndex: 0,
        name: 'chicken breasts',
        quantity: '400.000',
        recipeId,
        unit: 'g',
      },
      {
        ingredientIndex: 1,
        name: 'garlic',
        quantity: '2.000',
        recipeId,
        unit: 'cloves',
      },
    ];
    mocks.drizzle.mockReturnValue({
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn(() => ({
            innerJoin: vi.fn(() => ({
              where: vi.fn().mockResolvedValue(recipeRows),
            })),
          })),
        })
        .mockReturnValueOnce({
          from: vi.fn(() => ({
            innerJoin: vi.fn(() => ({
              innerJoin: vi.fn(() => ({
                where: vi.fn(() => ({
                  orderBy: vi.fn().mockResolvedValue(ingredientRows),
                })),
              })),
            })),
          })),
        }),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(
      repository.loadGroceryRecipes('subject-1', [recipeId]),
    ).resolves.toEqual([
      {
        id: recipeId,
        ingredients: [
          {
            name: 'chicken breasts',
            nutritionMatch: {
              grams: 400,
              id: 'cofid:18-290',
              matchConfidence: 'high',
              name: 'chicken breast',
              reviewRequired: false,
            },
            quantity: 400,
            unit: 'g',
          },
          {
            name: 'garlic',
            nutritionMatch: {
              grams: 6,
              id: 'cofid:13-145',
              matchConfidence: 'medium',
              name: 'garlic',
              reviewRequired: true,
            },
            quantity: 2,
            unit: 'cloves',
          },
        ],
        servingCount: 2,
      },
    ]);
  });

  it('stores the complete draft in one transaction', async () => {
    const selectResults: unknown[][] = [
      [{ householdId: '00000000-0000-4000-8000-000000000001' }],
      [],
    ];
    const inserted: unknown[] = [];
    const transaction = {
      insert: vi.fn(() => ({
        values: vi.fn(async (values: unknown) => inserted.push(values)),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => selectResults.shift()),
        })),
      })),
    };
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    const plan = weeklyPlan();
    const stored = await repository.replace('subject-1', plan, undefined);

    expect(stored).toMatchObject({ status: 'draft', version: 1 });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ draft: plan, status: 'draft' });
  });

  it('replaces the existing draft and advances its version', async () => {
    const selectResults: unknown[][] = [
      [{ householdId: '00000000-0000-4000-8000-000000000001' }],
      [{ id: '00000000-0000-4000-8000-000000000401', version: 3 }],
    ];
    const savePlan = vi.fn(() => ({
      returning: vi
        .fn()
        .mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000401' }]),
    }));
    const transaction = {
      insert: vi.fn(),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => selectResults.shift()),
        })),
      })),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: savePlan })) })),
    };
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    const stored = await repository.replace('subject-1', weeklyPlan(), 3);

    expect(stored).toMatchObject({
      id: '00000000-0000-4000-8000-000000000401',
      version: 4,
    });
    expect(savePlan).toHaveBeenCalledOnce();
    expect(transaction.insert).not.toHaveBeenCalled();
  });

  it('approves the draft and creates its active grocery list atomically', async () => {
    const planId = '00000000-0000-4000-8000-000000000401';
    const selectResults: unknown[][] = [
      [{ householdId: '00000000-0000-4000-8000-000000000001' }],
      [{ id: planId, status: 'draft', version: 3 }],
    ];
    const insertGrocery = vi.fn();
    const savePlan = vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ id: planId }]),
    }));
    const transaction = {
      insert: vi.fn(() => ({ values: insertGrocery })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => selectResults.shift()),
        })),
      })),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: savePlan })) })),
    };
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    const stored = await repository.approve(
      'subject-1',
      weeklyPlan(),
      [],
      [],
      3,
    );

    expect(stored).toMatchObject({
      approvedAt: expect.any(String),
      id: planId,
      status: 'approved',
      version: 4,
    });
    expect(savePlan).toHaveBeenCalledOnce();
    expect(insertGrocery).toHaveBeenCalledWith({
      items: [],
      weeklyPlanId: planId,
    });
  });

  it('loads an active week with snapshots, groceries, and profile names', async () => {
    const plan = weeklyPlan();
    const approvedAt = new Date('2026-08-23T12:00:00.000Z');
    const updatedAt = new Date('2026-08-23T13:00:00.000Z');
    mocks.drizzle.mockReturnValue({
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn(() => ({
            innerJoin: vi.fn(() => ({
              innerJoin: vi.fn(() => ({
                where: vi.fn().mockResolvedValue([
                  {
                    approvedAt,
                    draft: plan,
                    groceryItems: [],
                    groceryVersion: 4,
                    householdId: '00000000-0000-4000-8000-000000000001',
                    id: '00000000-0000-4000-8000-000000000401',
                    mealSnapshots: [],
                    planVersion: 3,
                    updatedAt,
                    weekStart: '2026-08-24',
                  },
                ]),
              })),
            })),
          })),
        })
        .mockReturnValueOnce({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn().mockResolvedValue([
                {
                  displayName: 'Chris',
                  id: '00000000-0000-4000-8000-000000000101',
                },
              ]),
            })),
          })),
        }),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(
      repository.findActiveWeek('subject-1', '2026-08-24'),
    ).resolves.toMatchObject({
      groceryList: { version: 4 },
      people: [{ displayName: 'Chris' }],
      plan: { approvedAt: approvedAt.toISOString(), version: 3 },
      snapshots: [],
    });
  });

  it('lists approved weeks newest first', async () => {
    mocks.drizzle.mockReturnValue({
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn().mockResolvedValue([
                {
                  approvedAt: new Date('2026-08-23T12:00:00.000Z'),
                  weekStart: '2026-08-24',
                },
              ]),
            })),
          })),
        })),
      })),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(repository.listApproved('subject-1')).resolves.toEqual([
      {
        approvedAt: '2026-08-23T12:00:00.000Z',
        weekStart: '2026-08-24',
      },
    ]);
  });

  it('updates an approved plan and grocery list atomically', async () => {
    const planId = '00000000-0000-4000-8000-000000000401';
    const approvedAt = new Date('2026-08-23T12:00:00.000Z');
    const savePlan = vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ id: planId }]),
    }));
    const saveList = vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ weeklyPlanId: planId }]),
    }));
    const transaction = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            innerJoin: vi.fn(() => ({
              where: vi.fn().mockResolvedValue([
                {
                  approvedAt,
                  groceryVersion: 5,
                  id: planId,
                  planVersion: 3,
                },
              ]),
            })),
          })),
        })),
      })),
      update: vi
        .fn()
        .mockReturnValueOnce({ set: vi.fn(() => ({ where: savePlan })) })
        .mockReturnValueOnce({ set: vi.fn(() => ({ where: saveList })) }),
    };
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(
      repository.saveActiveWeek('subject-1', weeklyPlan(), [], [], 3, 5),
    ).resolves.toMatchObject({
      approvedAt: approvedAt.toISOString(),
      status: 'approved',
      version: 4,
    });
    expect(savePlan).toHaveBeenCalledOnce();
    expect(saveList).toHaveBeenCalledOnce();
  });

  it('rejects a stale draft version before writing', async () => {
    const selectResults: unknown[][] = [
      [{ householdId: '00000000-0000-4000-8000-000000000001' }],
      [
        {
          id: '00000000-0000-4000-8000-000000000401',
          status: 'draft',
          version: 3,
        },
      ],
    ];
    const transaction = {
      insert: vi.fn(),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => selectResults.shift()),
        })),
      })),
      update: vi.fn(),
    };
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createDataApiWeeklyPlanRepository(
      {
        databaseName: 'macromap',
        resourceArn: 'resource-arn',
        secretArn: 'secret-arn',
      },
      {} as RDSDataClient,
    );

    await expect(
      repository.replace('subject-1', weeklyPlan(), 2),
    ).rejects.toThrow('changed in another browser');
    expect(transaction.update).not.toHaveBeenCalled();
  });
});

function weeklyPlan(): GeneratedWeeklyPlan {
  return {
    days: Array.from({ length: 7 }, (_, day) => ({
      date: `2026-08-${String(24 + day).padStart(2, '0')}`,
      macros: [],
      slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
        meal: {
          batchServings: 1.75,
          portions: [
            {
              personId: '00000000-0000-4000-8000-000000000101',
              servings: 1,
            },
            {
              personId: '00000000-0000-4000-8000-000000000102',
              servings: 0.75,
            },
          ],
          recipeId: '00000000-0000-4000-8000-000000000201',
          recipeTitle: 'Planning recipe',
        },
        mealType,
        pinned: false,
      })),
    })),
    diagnostics: [],
    seed: '2026-08-24',
    weekStart: '2026-08-24',
  };
}
