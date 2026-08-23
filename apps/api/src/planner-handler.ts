import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import {
  createDataApiAiCallRepository,
  createDataApiWeeklyPlanRepository,
  type WeeklyPlanRepository,
} from '@macromap/database';
import { dataApiConfig, requireEnvironment } from './environment.js';
import { errorResponse } from './http.js';
import { createOpenAiApiKeyProvider } from './openai-api-key.js';
import {
  createOpenAiRevisionInterpreter,
  type WeeklyPlanRevisionInterpreter,
} from './openai-revisions.js';
import {
  generateScheduledWeeklyDrafts,
  isWeeklyPlanScheduleEvent,
  type ScheduledPlanResult,
  type WeeklyPlanScheduleEvent,
} from './scheduled-plans.js';
import { handleWeeklyPlanRequest } from './weekly-plans.js';

let repository: WeeklyPlanRepository | undefined;
let revisionInterpreter: WeeklyPlanRevisionInterpreter | undefined;

export async function handlePlannerRequest(
  plans: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer | WeeklyPlanScheduleEvent,
  now: Date = new Date(),
  revisions?: WeeklyPlanRevisionInterpreter,
): Promise<APIGatewayProxyStructuredResultV2 | ScheduledPlanResult> {
  if (isWeeklyPlanScheduleEvent(event)) {
    const result = await generateScheduledWeeklyDrafts(plans, now);
    console.info(
      JSON.stringify({ event: 'scheduled_weekly_plans', ...result }),
    );
    return result;
  }

  const requestId = event.requestContext.requestId;
  const subject = event.requestContext.authorizer.jwt.claims.sub;
  if (typeof subject !== 'string' || subject.trim() === '') {
    return errorResponse(
      401,
      'AUTHENTICATION_REQUIRED',
      'Sign in is required.',
      requestId,
    );
  }
  return handleWeeklyPlanRequest(plans, event, subject, requestId, revisions);
}

export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer | WeeklyPlanScheduleEvent,
): Promise<APIGatewayProxyStructuredResultV2 | ScheduledPlanResult> {
  const database = dataApiConfig();
  repository ??= createDataApiWeeklyPlanRepository(database);
  revisionInterpreter ??= createOpenAiRevisionInterpreter({
    calls: createDataApiAiCallRepository(database),
    getApiKey: createOpenAiApiKeyProvider(
      requireEnvironment('OPENAI_API_KEY_PARAMETER_NAME'),
    ),
  });
  return handlePlannerRequest(
    repository,
    event,
    new Date(),
    revisionInterpreter,
  );
}
