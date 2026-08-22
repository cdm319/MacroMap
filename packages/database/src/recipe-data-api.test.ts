import type { RDSDataClient } from '@aws-sdk/client-rds-data';
import type { RecipeInput } from '@macromap/contracts';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ drizzle: vi.fn() }));

vi.mock('drizzle-orm/aws-data-api/pg', () => ({ drizzle: mocks.drizzle }));

import {
  createDataApiRecipeRepository,
  RecipeNotFoundError,
} from './recipe-data-api.js';

const config = {
  databaseName: 'macromap',
  resourceArn: 'resource-arn',
  secretArn: 'secret-arn',
};

function repositoryUsing(transaction: object) {
  mocks.drizzle.mockReturnValue({
    transaction: vi.fn(async (work: (value: object) => unknown) =>
      work(transaction),
    ),
  });
  return createDataApiRecipeRepository(config, {} as RDSDataClient);
}

describe('Data API recipe repository', () => {
  it('saves a library-only recipe without inserting empty tags', async () => {
    const selectResults: unknown[][] = [
      [{ householdId: '00000000-0000-4000-8000-000000000001' }],
      [],
    ];
    const transaction = {
      insert: vi.fn(() => ({
        values: vi.fn(async (values: unknown) => {
          if (Array.isArray(values) && values.length === 0) {
            throw new Error('Cannot insert an empty array.');
          }
        }),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => selectResults.shift()),
        })),
      })),
    };
    const repository = repositoryUsing(transaction);
    const recipe: RecipeInput = {
      description: 'Saved for reference.',
      ingredients: [
        {
          name: 'Dark chocolate',
          preparationNote: '',
          quantity: 100,
          unit: 'g',
        },
      ],
      instructions: [],
      mealTypes: [],
      nutrition: null,
      servingCount: 4,
      source: null,
      tags: { cuisines: [], flavours: [], proteins: [] },
      title: 'Chocolate mousse',
    };

    const saved = await repository.save(
      'subject-1',
      '00000000-0000-4000-8000-000000000201',
      recipe,
      null,
    );

    expect(saved?.planningStatus).toBe('library-only');
    expect(transaction.insert).toHaveBeenCalledTimes(2);
  });

  it('updates meal types when every selected recipe is authorised', async () => {
    const recipeIds = [
      '00000000-0000-4000-8000-000000000201',
      '00000000-0000-4000-8000-000000000202',
    ];
    const onConflictDoNothing = vi.fn();
    const transaction = {
      delete: vi.fn(() => ({ where: vi.fn() })),
      insert: vi.fn(() => ({
        values: vi.fn(() => ({ onConflictDoNothing })),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => [
            { householdId: '00000000-0000-4000-8000-000000000001' },
          ]),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => recipeIds.map((id) => ({ id }))),
          })),
        })),
      })),
    };
    const repository = repositoryUsing(transaction);

    await expect(
      repository.updateMealTypes(
        'subject-1',
        recipeIds,
        ['breakfast'],
        ['dinner'],
      ),
    ).resolves.toBe(true);
    expect(transaction.delete).toHaveBeenCalledTimes(1);
    expect(transaction.insert).toHaveBeenCalledTimes(1);
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    expect(transaction.update).toHaveBeenCalledTimes(1);
  });

  it('rejects a bulk update containing an unavailable recipe', async () => {
    const transaction = {
      delete: vi.fn(),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => [
            { householdId: '00000000-0000-4000-8000-000000000001' },
          ]),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({ returning: vi.fn(async () => []) })),
        })),
      })),
    };
    const repository = repositoryUsing(transaction);

    await expect(
      repository.updateMealTypes(
        'subject-1',
        ['00000000-0000-4000-8000-000000000201'],
        ['breakfast'],
        [],
      ),
    ).rejects.toBeInstanceOf(RecipeNotFoundError);
    expect(transaction.delete).not.toHaveBeenCalled();
  });
});
