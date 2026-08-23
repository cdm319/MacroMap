import {
  apiErrorSchema,
  groceryListMutationSchema,
  groceryListSchema,
  weeklyPlanApprovalSchema,
  weeklyPlanGenerateRequestSchema,
  weeklyPlanHistorySchema,
  weeklyPlanMutationSchema,
  weeklyPlanRevisionRequestSchema,
  weeklyPlanRevisionResponseSchema,
  weeklyPlanSchema,
  type GroceryList,
  type GroceryListMutation,
  type WeeklyPlan,
  type WeeklyPlanHistory,
  type WeeklyPlanMutation,
  type WeeklyPlanRevisionResponse,
} from '@macromap/contracts';
import { apiRequest, type ApiConfig } from './api-client';

type WithoutVersion<T> = T extends { version: number }
  ? Omit<T, 'version'>
  : never;

export type WeeklyPlanChange = WithoutVersion<WeeklyPlanMutation>;
export type GroceryListChange = WithoutVersion<GroceryListMutation>;

export async function getWeeklyPlan(
  config: ApiConfig,
  weekStart: string,
): Promise<WeeklyPlan | null> {
  const response = await fetch(
    `${config.baseUrl}/v1/weekly-plans/${weekStart}`,
    { headers: { authorization: `Bearer ${config.accessToken}` } },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw await responseError(response);
  return weeklyPlanSchema.parse(await response.json());
}

export async function getWeeklyPlanHistory(
  config: ApiConfig,
): Promise<WeeklyPlanHistory> {
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans`,
  );
  return weeklyPlanHistorySchema.parse(await response.json());
}

export async function getGroceryList(
  config: ApiConfig,
  weekStart: string,
): Promise<GroceryList> {
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}/grocery-list`,
  );
  return groceryListSchema.parse(await response.json());
}

export async function approveWeeklyPlan(
  config: ApiConfig,
  weekStart: string,
  version: number,
): Promise<WeeklyPlan> {
  const body = weeklyPlanApprovalSchema.parse({ version });
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}/approve`,
    {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    },
  );
  return weeklyPlanSchema.parse(await response.json());
}

export async function updateGroceryList(
  config: ApiConfig,
  weekStart: string,
  change: GroceryListChange,
  version: number,
): Promise<GroceryList> {
  const body = groceryListMutationSchema.parse({ ...change, version });
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}/grocery-list`,
    {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'PATCH',
    },
  );
  return groceryListSchema.parse(await response.json());
}

export async function generateWeeklyPlan(
  config: ApiConfig,
  weekStart: string,
  options: { readonly preservePins?: boolean; readonly version?: number } = {},
): Promise<WeeklyPlan> {
  const body = weeklyPlanGenerateRequestSchema.parse(options);
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}/generate`,
    {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    },
  );
  return weeklyPlanSchema.parse(await response.json());
}

export async function updateWeeklyPlan(
  config: ApiConfig,
  weekStart: string,
  change: WeeklyPlanChange,
  version: number,
): Promise<WeeklyPlan> {
  const body = weeklyPlanMutationSchema.parse({ ...change, version });
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}`,
    {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'PATCH',
    },
  );
  return weeklyPlanSchema.parse(await response.json());
}

export async function reviseWeeklyPlan(
  config: ApiConfig,
  weekStart: string,
  instruction: string,
  version: number,
): Promise<WeeklyPlanRevisionResponse> {
  const body = weeklyPlanRevisionRequestSchema.parse({ instruction, version });
  const response = await apiRequest(
    config,
    `${config.baseUrl}/v1/weekly-plans/${weekStart}/revise`,
    {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    },
  );
  return weeklyPlanRevisionResponseSchema.parse(await response.json());
}

async function responseError(response: Response): Promise<Error> {
  if (response.status === 401) {
    return new Error('Your session ended. Please sign in again.');
  }
  const error = apiErrorSchema.safeParse(
    await response.json().catch(() => null),
  );
  return new Error(
    error.success
      ? error.data.error.message
      : 'MacroMap could not complete that request.',
  );
}
