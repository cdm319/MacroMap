import { randomUUID } from 'node:crypto';
import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import {
  groceryListMutationSchema,
  groceryListSchema,
  weeklyPlanApprovalSchema,
  weeklyPlanGenerateRequestSchema,
  weeklyPlanHistorySchema,
  weeklyPlanMutationSchema,
  weeklyPlanRevisionRequestSchema,
  weeklyPlanRevisionResponseSchema,
  weeklyPlanSchema,
  type WeeklyPlanMutation,
} from '@macromap/contracts';
import {
  GroceryListVersionConflictError,
  AiBudgetExceededError,
  WeeklyPlanApprovedError,
  WeeklyPlanVersionConflictError,
  type StoredWeeklyPlan,
  type WeeklyPlanContext,
  type WeeklyPlanRepository,
} from '@macromap/database';
import {
  applyGroceryMutation,
  createActiveGroceryItems,
  createMealSnapshots,
  generateGroceryItems,
  generateWeeklyPlan,
  londonDate,
  reconcileActiveGroceryItems,
  replaceWeeklyPlanMeal,
  reviseActiveWeek,
  setWeeklyPlanMealPinned,
  setWeeklyPlanMealPortion,
  reviseWeeklyPlan,
  unpinPlan,
  visibleGroceryItems,
  type FixedPlanningSlot,
  type GeneratedWeeklyPlan,
} from '@macromap/domain';
import { databaseErrorResponse, errorResponse, jsonResponse } from './http.js';
import {
  OpenAiRevisionError,
  type WeeklyPlanRevisionInterpreter,
} from './openai-revisions.js';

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
  revisions?: WeeklyPlanRevisionInterpreter,
): Promise<APIGatewayProxyStructuredResultV2> {
  if (event.routeKey === 'GET /v1/weekly-plans') {
    return getPlanHistory(repository, subject, requestId);
  }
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
  if (event.routeKey === 'PATCH /v1/weekly-plans/{weekStart}/grocery-list') {
    return mutateGroceryList(repository, event, subject, weekStart, requestId);
  }
  if (event.routeKey === 'PATCH /v1/weekly-plans/{weekStart}') {
    return mutatePlan(repository, event, subject, weekStart, requestId);
  }
  if (event.routeKey === 'POST /v1/weekly-plans/{weekStart}/generate') {
    return generatePlan(repository, event, subject, weekStart, requestId);
  }
  if (event.routeKey === 'POST /v1/weekly-plans/{weekStart}/revise') {
    return revisePlan(
      repository,
      event,
      subject,
      weekStart,
      requestId,
      revisions,
    );
  }
  if (event.routeKey === 'POST /v1/weekly-plans/{weekStart}/approve') {
    return approvePlan(repository, event, subject, weekStart, requestId);
  }
  return errorResponse(404, 'NOT_FOUND', 'Endpoint not found.', requestId);
}

async function revisePlan(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  weekStart: string,
  requestId: string,
  interpreter: WeeklyPlanRevisionInterpreter | undefined,
): Promise<APIGatewayProxyStructuredResultV2> {
  const request = weeklyPlanRevisionRequestSchema.safeParse(
    parseBody(event.body),
  );
  if (!request.success) return invalidPlanChange(requestId);
  if (interpreter === undefined) {
    return errorResponse(
      503,
      'AI_UNAVAILABLE',
      'Conversational revision is unavailable.',
      requestId,
    );
  }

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
    const context = await repository.loadContext(subject, weekStart);
    if (context === undefined) {
      return errorResponse(
        403,
        'ACCOUNT_NOT_BOOTSTRAPPED',
        'This account has not been connected to MacroMap yet.',
        requestId,
      );
    }
    const people = context.people.filter(hasMacroTargets);
    if (people.length !== context.people.length) {
      throw new MacroTargetsRequiredError();
    }

    const intent = await interpreter.interpret(
      subject,
      request.data.instruction,
      current,
      context,
    );
    const revised = reviseWeeklyPlan(
      { ...context, people, weekStart },
      current,
      intent,
    );
    const stored =
      revised.changes.length === 0
        ? current
        : await repository.replace(subject, revised.plan, request.data.version);
    if (stored === undefined) {
      return errorResponse(
        403,
        'ACCOUNT_NOT_BOOTSTRAPPED',
        'This account has not been connected to MacroMap yet.',
        requestId,
      );
    }
    const response = weeklyPlanRevisionResponseSchema.safeParse({
      changes: revised.changes,
      plan: stored,
      summary: intent.summary,
    });
    if (response.success) return jsonResponse(200, response.data);
    throw new Error('The conversational revision response is invalid.');
  } catch (error) {
    if (error instanceof AiBudgetExceededError) {
      return errorResponse(429, 'AI_BUDGET_REACHED', error.message, requestId);
    }
    if (error instanceof OpenAiRevisionError) {
      return errorResponse(503, 'AI_UNAVAILABLE', error.message, requestId);
    }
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
    if (error instanceof WeeklyPlanApprovedError) {
      return planAlreadyApproved(requestId);
    }
    if (error instanceof RangeError) {
      return errorResponse(
        422,
        'REVISION_NEEDS_REVIEW',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'weekly_plan_revision_failed',
      requestId,
      'MacroMap could not revise this weekly plan.',
    );
  }
}

async function getPlanHistory(
  repository: WeeklyPlanRepository,
  subject: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const history = weeklyPlanHistorySchema.safeParse({
      items: await repository.listApproved(subject),
    });
    if (history.success) return jsonResponse(200, history.data);
    throw new Error('Persisted weekly plan history is invalid.');
  } catch (error) {
    return databaseErrorResponse(
      error,
      'weekly_plan_history_load_failed',
      requestId,
      'MacroMap could not load your plan history.',
    );
  }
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
    if (plan.status === 'approved') {
      const list = await repository.findActiveGroceryList(subject, weekStart);
      if (list === undefined) {
        throw new Error('The active grocery list is unavailable.');
      }
      const result = groceryListSchema.safeParse({
        ...list,
        items: visibleGroceryItems(list.items),
        kind: 'active',
      });
      if (result.success) return jsonResponse(200, result.data);
      throw new Error('The active grocery list is invalid.');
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
      kind: 'provisional',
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

async function approvePlan(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const request = weeklyPlanApprovalSchema.safeParse(parseBody(event.body));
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
    const recipeIds = [
      ...new Set(
        current.days.flatMap(({ slots }) =>
          slots.flatMap(({ meal }) => (meal === null ? [] : [meal.recipeId])),
        ),
      ),
    ];
    const recipes = await repository.loadSnapshotRecipes(subject, recipeIds);
    const plan = unpinPlan(current);
    const snapshots = createMealSnapshots(plan, recipes);
    const groceries = createActiveGroceryItems(plan, snapshots, randomUUID);
    const approved = await repository.approve(
      subject,
      plan,
      snapshots,
      groceries,
      request.data.version,
    );
    return approved === undefined
      ? errorResponse(
          403,
          'ACCOUNT_NOT_BOOTSTRAPPED',
          'This account has not been connected to MacroMap yet.',
          requestId,
        )
      : validatedPlanResponse(approved, requestId);
  } catch (error) {
    if (error instanceof WeeklyPlanVersionConflictError) {
      return versionConflict(requestId);
    }
    if (error instanceof WeeklyPlanApprovedError) {
      return planAlreadyApproved(requestId);
    }
    if (error instanceof RangeError) {
      return errorResponse(
        422,
        'PLAN_APPROVAL_INVALID',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'weekly_plan_approval_failed',
      requestId,
      'MacroMap could not approve this weekly plan.',
    );
  }
}

async function mutateGroceryList(
  repository: WeeklyPlanRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  weekStart: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const request = groceryListMutationSchema.safeParse(parseBody(event.body));
  if (!request.success) return invalidPlanChange(requestId);

  try {
    const current = await repository.findActiveGroceryList(subject, weekStart);
    if (current === undefined) {
      return errorResponse(
        404,
        'ACTIVE_GROCERY_LIST_NOT_FOUND',
        'Approve this weekly plan before editing its grocery list.',
        requestId,
      );
    }
    const items = applyGroceryMutation(current.items, request.data, randomUUID);
    const saved = await repository.saveGroceryList(
      subject,
      weekStart,
      items,
      request.data.version,
    );
    if (saved === undefined) {
      return errorResponse(
        404,
        'ACTIVE_GROCERY_LIST_NOT_FOUND',
        'Approve this weekly plan before editing its grocery list.',
        requestId,
      );
    }
    const result = groceryListSchema.safeParse({
      ...saved,
      items: visibleGroceryItems(saved.items),
      kind: 'active',
    });
    if (result.success) return jsonResponse(200, result.data);
    throw new Error('The active grocery list is invalid.');
  } catch (error) {
    if (error instanceof GroceryListVersionConflictError) {
      return errorResponse(
        409,
        'GROCERY_LIST_VERSION_CONFLICT',
        error.message,
        requestId,
      );
    }
    if (error instanceof RangeError) {
      return errorResponse(
        404,
        'GROCERY_ITEM_NOT_FOUND',
        error.message,
        requestId,
      );
    }
    return databaseErrorResponse(
      error,
      'grocery_list_update_failed',
      requestId,
      'MacroMap could not update this grocery list.',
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
    if (error instanceof WeeklyPlanApprovedError) {
      return planAlreadyApproved(requestId);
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
    if (current.version !== request.data.version) {
      throw new WeeklyPlanVersionConflictError();
    }
    const stored =
      current.status === 'approved'
        ? await mutateActivePlan(repository, subject, current, request.data)
        : await mutateDraftPlan(
            repository,
            subject,
            weekStart,
            current,
            request.data,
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
    if (error instanceof WeeklyPlanApprovedError) {
      return planAlreadyApproved(requestId);
    }
    if (error instanceof GroceryListVersionConflictError) {
      return errorResponse(
        409,
        'GROCERY_LIST_VERSION_CONFLICT',
        error.message,
        requestId,
      );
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

async function mutateDraftPlan(
  repository: WeeklyPlanRepository,
  subject: string,
  weekStart: string,
  current: GeneratedWeeklyPlan,
  request: WeeklyPlanMutation,
): Promise<StoredWeeklyPlan | undefined> {
  const plan =
    request.action === 'set-pin'
      ? setWeeklyPlanMealPinned(current, request)
      : await applyMealChange(repository, subject, weekStart, current, request);
  return repository.replace(subject, plan, request.version);
}

async function mutateActivePlan(
  repository: WeeklyPlanRepository,
  subject: string,
  current: StoredWeeklyPlan,
  request: WeeklyPlanMutation,
): Promise<StoredWeeklyPlan | undefined> {
  if (request.action === 'set-pin') {
    throw new RangeError('Pins apply only while reviewing a draft.');
  }
  if (request.date < londonDate()) {
    throw new RangeError('Past meals cannot be changed.');
  }
  const active = await repository.findActiveWeek(subject, current.weekStart);
  if (active === undefined) return undefined;
  if (active.plan.version !== request.version) {
    throw new WeeklyPlanVersionConflictError();
  }
  const replacement =
    request.action === 'replace-meal'
      ? ((
          await repository.loadSnapshotRecipes(subject, [request.recipeId])
        )[0] ?? null)
      : null;
  const revised = reviseActiveWeek(
    active.plan,
    active.snapshots,
    request,
    replacement,
    active.people,
  );
  const groceryItems = reconcileActiveGroceryItems(
    revised.plan,
    revised.snapshots,
    active.groceryList.items,
    randomUUID,
  );
  return repository.saveActiveWeek(
    subject,
    revised.plan,
    revised.snapshots,
    groceryItems,
    request.version,
    active.groceryList.version,
  );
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
    throw new WeeklyPlanApprovedError();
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
    'This plan changed in another browser. Refresh it and try again.',
    requestId,
  );
}

function planAlreadyApproved(
  requestId: string,
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    409,
    'PLAN_ALREADY_APPROVED',
    'This plan is already active.',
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
