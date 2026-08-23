import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import {
  createDataApiWeeklyPlanRepository,
  type WeeklyPlanRepository,
} from '@macromap/database';
import { dataApiConfig } from './environment.js';
import { errorResponse } from './http.js';
import { handleWeeklyPlanRequest } from './weekly-plans.js';

let repository: WeeklyPlanRepository | undefined;

export async function handlePlannerRequest(
  plans: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): Promise<APIGatewayProxyStructuredResultV2> {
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
  return handleWeeklyPlanRequest(plans, event, subject, requestId);
}

export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): Promise<APIGatewayProxyStructuredResultV2> {
  repository ??= createDataApiWeeklyPlanRepository(dataApiConfig());
  return handlePlannerRequest(repository, event);
}
