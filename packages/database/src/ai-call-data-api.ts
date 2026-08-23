import { RDSDataClient } from '@aws-sdk/client-rds-data';
import { and, eq, gte, sum } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/aws-data-api/pg';
import type { DataApiDatabaseConfig } from './data-api.js';
import { accountIdentities, aiCalls } from './schema.js';

export interface AiCallRepository {
  fail(id: string): Promise<void>;
  finish(
    id: string,
    result: {
      readonly estimatedCostMicrousd: number;
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly status: 'invalid' | 'succeeded';
    },
  ): Promise<void>;
  reserve(
    subject: string,
    call: {
      readonly feature: string;
      readonly maximumCostMicrousd: number;
      readonly model: string;
      readonly monthlyCeilingMicrousd: number;
      readonly promptVersion: string;
    },
    now?: Date,
  ): Promise<string | undefined>;
}

export class AiBudgetExceededError extends Error {
  public constructor() {
    super('The monthly conversational-planning allowance has been reached.');
    this.name = 'AiBudgetExceededError';
  }
}

export function createDataApiAiCallRepository(
  config: DataApiDatabaseConfig,
  client: RDSDataClient = new RDSDataClient({}),
): AiCallRepository {
  const database = drizzle(client, {
    database: config.databaseName,
    resourceArn: config.resourceArn,
    schema: { accountIdentities, aiCalls },
    secretArn: config.secretArn,
  });

  return {
    async fail(id) {
      await database
        .update(aiCalls)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(and(eq(aiCalls.id, id), eq(aiCalls.status, 'reserved')));
    },

    async finish(id, result) {
      await database
        .update(aiCalls)
        .set({ ...result, updatedAt: new Date() })
        .where(and(eq(aiCalls.id, id), eq(aiCalls.status, 'reserved')));
    },

    async reserve(subject, call, now = new Date()) {
      return database.transaction(async (transaction) => {
        const [identity] = await transaction
          .select({ householdId: accountIdentities.householdId })
          .from(accountIdentities)
          .where(eq(accountIdentities.cognitoSubject, subject));
        if (identity === undefined) return undefined;

        const monthStart = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
        );
        const [usage] = await transaction
          .select({ total: sum(aiCalls.estimatedCostMicrousd) })
          .from(aiCalls)
          .where(
            and(
              eq(aiCalls.householdId, identity.householdId),
              gte(aiCalls.createdAt, monthStart),
            ),
          );
        if (
          Number(usage?.total ?? 0) + call.maximumCostMicrousd >
          call.monthlyCeilingMicrousd
        ) {
          throw new AiBudgetExceededError();
        }

        const [reserved] = await transaction
          .insert(aiCalls)
          .values({
            estimatedCostMicrousd: call.maximumCostMicrousd,
            feature: call.feature,
            householdId: identity.householdId,
            model: call.model,
            promptVersion: call.promptVersion,
            status: 'reserved',
          })
          .returning({ id: aiCalls.id });
        if (reserved === undefined)
          throw new Error('AI call was not reserved.');
        return reserved.id;
      });
    },
  };
}
