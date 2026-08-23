import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import {
  groceryListSchema,
  weeklyPlanGenerateRequestSchema,
  weeklyPlanMutationSchema,
  weeklyPlanSchema,
  type WeeklyPlanMutation,
} from '@macromap/contracts';
import {
  WeeklyPlanVersionConflictError,
  type StoredWeeklyPlan,
  type WeeklyPlanContext,
  type WeeklyPlanRepository,
} from '@macromap/database';
import {
  generateGroceryItems,
  generateWeeklyPlan,
  replaceWeeklyPlanMeal,
  setWeeklyPlanMealPinned,
  setWeeklyPlanMealPortion,
  type FixedPlanningSlot,
  type GeneratedWeeklyPlan,
} from '@macromap/domain';
import { databaseErrorResponse, errorResponse, jsonResponse } from './http.js';

export class MacroTargetsRequiredError extends Error {
  public constructor() {
    super('Set macro targets for every profile before generating a plan.');
    this.name = 'MacroTargetsRequiredError';
  }
}

export async function generateWeeklyDraft(
  repository: WeeklyPlanRepository,
  subject: string,
  weekStart: string,
  options: {
    readonly current: GeneratedWeeklyPlan | undefined;
    readonly expectedVersion: number | undefined;
    readonly preservePins: boolean;
  },
): Promise<StoredWeeklyPlan | undefined> {
  const context = await repository.loadContext(subject, weekStart);
  if (context === undefined) return undefined;

  const people = context.people.filter(hasMacroTargets);
  if (people.length !== context.people.length) {
    throw new MacroTargetsRequiredError();
  }
  const plan = generateWeeklyPlan({
    ...context,
    fixedSlots:
      options.preservePins && options.current !== undefined
        ? pinnedSlots(options.current)
        : [],
    people,
    weekStart,
  });
  return repository.replace(subject, plan, options.expectedVersion);
}

export async function handleWeeklyPlanRequest(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const weekStart = event.pathParameters?.weekStart;
  if (!isMonday(weekStart)) {
    return errorResponse(
      400,
      'VALIDATION_FAILED',
      'Choose a week beginning on Monday.',
      requestId,
    );
  }

  if (event.routeKey === 'GET /v1/weekly-plans/{weekStart}') {
    return getPlan(repository, subject, weekStart, requestId);
  }
  if (event.routeKey === 'GET /v1/weekly-plans/{weekStart}/grocery-list') {
    return getGroceryList(repository, subject, weekStart, requestId);
  }
  if (event.routeKey === 'PATCH /v1/weekly-plans/{weekStart}') {
    return mutatePlan(repository, event, subject, weekStart, requestId);
  }
  if (event.routeKey === 'POST /v1/weekly-plans/{weekStart}/generate') {
    return generatePlan(repository, event, subject, weekStart, requestId);
  }
  return errorResponse(404, 'NOT_FOUND', 'Endpoint not found.', requestId);
}

async function getGroceryList(
  repository: WeeklyPlanRepository,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const plan = await repository.find(subject, weekStart);
    if (plan === undefined) {
      return errorResponse(
        404,
        'PLAN_NOT_FOUND',
        'No draft has been generated for this week yet.',
        requestId,
      );
    }
    const recipeIds = [
      ...new Set(
        plan.days.flatMap(({ slots }) =>
          slots.flatMap(({ meal }) => (meal === null ? [] : [meal.recipeId])),
        ),
      ),
    ];
    const recipes = await repository.loadGroceryRecipes(subject, recipeIds);
    const result = groceryListSchema.safeParse({
      items: generateGroceryItems(plan, recipes),
      planVersion: plan.version,
      weekStart,
    });
    if (result.success) return jsonResponse(200, result.data);

    console.error(JSON.stringify({ event: 'invalid_grocery_list', requestId }));
    return errorResponse(
      500,
      'INTERNAL_ERROR',
      'MacroMap could not build this grocery list.',
      requestId,
    );
  } catch (error) {
    if (error instanceof RangeError) {
      return errorResponse(
        422,
        'GROCERY_LIST_INCOMPLETE',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'grocery_list_load_failed',
      requestId,
      'MacroMap could not build this grocery list.',
    );
  }
}

async function getPlan(
  repository: WeeklyPlanRepository,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const plan = await repository.find(subject, weekStart);
    if (plan === undefined) {
      return errorResponse(
        404,
        'PLAN_NOT_FOUND',
        'No draft has been generated for this week yet.',
        requestId,
      );
    }
    return validatedPlanResponse(plan, requestId);
  } catch (error) {
    return databaseErrorResponse(
      error,
      'weekly_plan_load_failed',
      requestId,
      'MacroMap could not load this weekly plan.',
    );
  }
}

async function generatePlan(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const request = weeklyPlanGenerateRequestSchema.safeParse(
    parseBody(event.body),
  );
  if (!request.success) return invalidPlanChange(requestId);

  try {
    const current = await repository.find(subject, weekStart);
    assertDraftVersion(current, request.data.version);
    const stored = await generateWeeklyDraft(repository, subject, weekStart, {
      current,
      expectedVersion: request.data.version,
      preservePins: request.data.preservePins,
    });
    if (stored === undefined) {
      return errorResponse(
        403,
        'ACCOUNT_NOT_BOOTSTRAPPED',
        'This account has not been connected to MacroMap yet.',
        requestId,
      );
    }
    return validatedPlanResponse(stored, requestId);
  } catch (error) {
    if (error instanceof MacroTargetsRequiredError) {
      return errorResponse(
        422,
        'MACRO_TARGETS_REQUIRED',
        error.message,
        requestId,
      );
    }
    if (error instanceof WeeklyPlanVersionConflictError) {
      return versionConflict(requestId);
    }
    if (error instanceof RangeError) {
      return errorResponse(
        422,
        'PLAN_CHANGE_INVALID',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'weekly_plan_generation_failed',
      requestId,
      'MacroMap could not generate this weekly plan.',
    );
  }
}

async function mutatePlan(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const request = weeklyPlanMutationSchema.safeParse(parseBody(event.body));
  if (!request.success) return invalidPlanChange(requestId);

  try {
    const current = await repository.find(subject, weekStart);
    if (current === undefined) {
      return errorResponse(
        404,
        'PLAN_NOT_FOUND',
        'No draft has been generated for this week yet.',
        requestId,
      );
    }
    assertDraftVersion(current, request.data.version);
    const plan =
      request.data.action === 'set-pin'
        ? setWeeklyPlanMealPinned(current, request.data)
        : await applyMealChange(
            repository,
            subject,
            weekStart,
            current,
            request.data,
          );
    const stored = await repository.replace(
      subject,
      plan,
      request.data.version,
    );
    return stored === undefined
      ? errorResponse(
          403,
          'ACCOUNT_NOT_BOOTSTRAPPED',
          'This account has not been connected to MacroMap yet.',
          requestId,
        )
      : validatedPlanResponse(stored, requestId);
  } catch (error) {
    if (error instanceof WeeklyPlanVersionConflictError) {
      return versionConflict(requestId);
    }
    if (error instanceof RangeError) {
      return errorResponse(
        422,
        'PLAN_CHANGE_INVALID',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'weekly_plan_update_failed',
      requestId,
      'MacroMap could not update this weekly plan.',
    );
  }
}

async function applyMealChange(
  repository: WeeklyPlanRepository,
  subject: string,
  weekStart: string,
  current: GeneratedWeeklyPlan,
  request: Exclude<WeeklyPlanMutation, { action: 'set-pin' }>,
): Promise<GeneratedWeeklyPlan> {
  const context = await repository.loadContext(subject, weekStart);
  if (context === undefined) {
    throw new RangeError(
      'This account has not been connected to MacroMap yet.',
    );
  }
  const people = context.people.filter(hasMacroTargets);
  if (people.length !== context.people.length) {
    throw new RangeError(
      'Set macro targets for every profile before changing this plan.',
    );
  }
  const input = { ...context, people, weekStart };
  return request.action === 'replace-meal'
    ? replaceWeeklyPlanMeal(input, current, request)
    : setWeeklyPlanMealPortion(input, current, request);
}

function pinnedSlots(plan: GeneratedWeeklyPlan): FixedPlanningSlot[] {
  return plan.days.flatMap((day) =>
    day.slots.flatMap((slot) =>
      slot.pinned
        ? [
            {
              date: day.date,
              meal: slot.meal,
              mealType: slot.mealType,
              pinned: true,
            },
          ]
        : [],
    ),
  );
}

function assertDraftVersion(
  plan:
    | { readonly status: 'approved' | 'draft'; readonly version: number }
    | undefined,
  expectedVersion: number | undefined,
): void {
  if (plan === undefined) {
    if (expectedVersion !== undefined)
      throw new WeeklyPlanVersionConflictError();
    return;
  }
  if (plan.status !== 'draft') {
    throw new RangeError('Only the current draft can be changed.');
  }
  if (plan.version !== expectedVersion) {
    throw new WeeklyPlanVersionConflictError();
  }
}

function parseBody(body: string | undefined): unknown {
  if (body === undefined || body.trim() === '') return {};
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function invalidPlanChange(
  requestId: string,
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    400,
    'VALIDATION_FAILED',
    'Choose a valid weekly-plan change.',
    requestId,
  );
}

function versionConflict(requestId: string): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    409,
    'PLAN_VERSION_CONFLICT',
    'This draft changed in another browser. Refresh it and try again.',
    requestId,
  );
}

function hasMacroTargets(
  person: WeeklyPlanContext['people'][number],
): person is WeeklyPlanContext['people'][number] & {
  readonly macroTargets: NonNullable<
    WeeklyPlanContext['people'][number]['macroTargets']
  >;
} {
  return person.macroTargets !== null;
}

function validatedPlanResponse(
  plan: unknown,
  requestId: string,
): APIGatewayProxyStructuredResultV2 {
  const validated = weeklyPlanSchema.safeParse(plan);
  if (validated.success) return jsonResponse(200, validated.data);

  console.error(JSON.stringify({ event: 'invalid_weekly_plan', requestId }));
  return errorResponse(
    500,
    'INTERNAL_ERROR',
    'MacroMap could not load this weekly plan.',
    requestId,
  );
}

function isMonday(value: string | undefined): value is string {
  if (value === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value &&
    date.getUTCDay() === 1
  );
}
