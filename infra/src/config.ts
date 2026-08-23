export const APPLICATION_NAME = 'MacroMap';
export const APPLICATION_DOMAIN = 'macromap.chrismatthews.me';
export const DATABASE_NAME = 'macromap';
export const GITHUB_REPOSITORY = 'cdm319/MacroMap';
export const OPENAI_API_KEY_PARAMETER_NAME =
  '/macromap/production/openai-api-key';
export const PRODUCTION_REGION = 'eu-west-2';
export const ROOT_DOMAIN = 'chrismatthews.me';
export const ROOT_HOSTED_ZONE_ID = 'Z1S11FADFNACAI';

export const APPROVED_COST_GUARDRAILS = {
  apiBurstLimit: 10,
  apiLambdaReservedConcurrency: 4,
  apiRateLimit: 5,
  auroraAutoPauseSeconds: 300,
  auroraMaximumCapacity: 1,
  auroraMinimumCapacity: 0,
  logRetentionDays: 14,
  plannerLambdaMemoryMb: 1_024,
  plannerLambdaReservedConcurrency: 1,
  plannerLambdaTimeoutSeconds: 28,
  schedulerCount: 1,
  urgentBudgetUsd: 15,
  warningBudgetUsd: 8,
} as const;
