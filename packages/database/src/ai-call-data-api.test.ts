import type { RDSDataClient } from '@aws-sdk/client-rds-data';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ drizzle: vi.fn() }));

vi.mock('drizzle-orm/aws-data-api/pg', () => ({ drizzle: mocks.drizzle }));

import {
  AiBudgetExceededError,
  createDataApiAiCallRepository,
} from './ai-call-data-api.js';

describe('Data API AI call repository', () => {
  it('reserves the maximum call cost within the monthly ceiling', async () => {
    const inserted = vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ id: 'call-1' }]),
    }));
    const transaction = transactionWithUsage('4900000', inserted);
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createRepository();

    await expect(
      repository.reserve('subject-1', reservation(100_000)),
    ).resolves.toBe('call-1');
    expect(inserted).toHaveBeenCalledWith(
      expect.objectContaining({
        estimatedCostMicrousd: 100_000,
        householdId: 'household-1',
        status: 'reserved',
      }),
    );
  });

  it('rejects a call that could exceed the monthly ceiling', async () => {
    const inserted = vi.fn();
    const transaction = transactionWithUsage('4950001', inserted);
    mocks.drizzle.mockReturnValue({
      transaction: vi.fn(async (work: (value: typeof transaction) => unknown) =>
        work(transaction),
      ),
    });
    const repository = createRepository();

    await expect(
      repository.reserve('subject-1', reservation(50_000)),
    ).rejects.toBeInstanceOf(AiBudgetExceededError);
    expect(inserted).not.toHaveBeenCalled();
  });
});

function createRepository() {
  return createDataApiAiCallRepository(
    {
      databaseName: 'macromap',
      resourceArn: 'resource-arn',
      secretArn: 'secret-arn',
    },
    {} as RDSDataClient,
  );
}

function reservation(maximumCostMicrousd: number) {
  return {
    feature: 'weekly-plan-revision',
    maximumCostMicrousd,
    model: 'gpt-5.6-luna',
    monthlyCeilingMicrousd: 5_000_000,
    promptVersion: 'weekly-plan-revision-v1',
  };
}

function transactionWithUsage(
  total: string,
  inserted: ReturnType<typeof vi.fn>,
) {
  const selectResults = [[{ householdId: 'household-1' }], [{ total }]];
  return {
    insert: vi.fn(() => ({ values: inserted })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(async () => selectResults.shift()),
      })),
    })),
  };
}
