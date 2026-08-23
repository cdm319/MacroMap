import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { RecipeInput, RecipeSnapshot } from '@macromap/contracts';
import {
  HouseholdPeopleMismatchError,
  type HouseholdRepository,
  type RecipeImportRepository,
  type RecipeRepository,
  type WeeklyPlanRepository,
} from '@macromap/database';
import { describe, expect, it, vi } from 'vitest';
import { handleRequest, type ApplicationDependencies } from './handler.js';
import {
  InvalidRecipePhotoError,
  type RecipePhotoStore,
} from './recipe-photo-store.js';
import {
  RemoteRecipeError,
  type RecipeSourceFetcher,
} from './recipe-source-fetcher.js';

const session = {
  household: {
    displayName: 'Chris & Alex',
    id: '00000000-0000-4000-8000-000000000001',
    snackReserve: 0.15,
  },
  people: [
    {
      displayName: 'Chris',
      id: '00000000-0000-4000-8000-000000000101',
      macroTargets: {
        carbsGrams: 300,
        fatGrams: 80,
        kcal: 2_500,
        proteinGrams: 180,
      },
      slug: 'chris',
    },
    {
      displayName: 'Alex',
      id: '00000000-0000-4000-8000-000000000102',
      macroTargets: null,
      slug: 'alex',
    },
  ],
} as const;

function createRepository(
  overrides: Partial<HouseholdRepository> = {},
  recipeOverrides: Partial<RecipeRepository> = {},
  photoOverrides: Partial<RecipePhotoStore> = {},
  importOverrides: Partial<RecipeImportRepository> = {},
  sourceOverrides: Partial<RecipeSourceFetcher> = {},
  planOverrides: Partial<WeeklyPlanRepository> = {},
): ApplicationDependencies {
  return {
    households: {
      findBySubject: vi.fn().mockResolvedValue(session),
      updateSettings: vi.fn().mockResolvedValue(session),
      ...overrides,
    },
    imports: {
      create: vi.fn().mockResolvedValue(true),
      find: vi.fn().mockResolvedValue(undefined),
      markSaved: vi.fn().mockResolvedValue(true),
      ...importOverrides,
    },
    photos: {
      completeUpload: vi.fn(),
      createUpload: vi
        .fn()
        .mockResolvedValue('https://photos.example.test/upload'),
      delete: vi.fn(),
      publishImport: vi.fn(),
      stageImport: vi.fn(),
      viewUrl: vi.fn().mockResolvedValue('https://photos.example.test/recipe'),
      ...photoOverrides,
    },
    plans: {
      approve: vi.fn().mockResolvedValue(undefined),
      find: vi.fn().mockResolvedValue(undefined),
      findActiveGroceryList: vi.fn().mockResolvedValue(undefined),
      findActiveWeek: vi.fn().mockResolvedValue(undefined),
      listApproved: vi.fn().mockResolvedValue([]),
      listPlanningSubjects: vi.fn().mockResolvedValue([]),
      loadContext: vi.fn().mockResolvedValue(undefined),
      loadGroceryRecipes: vi.fn().mockResolvedValue([]),
      loadSnapshotRecipes: vi.fn().mockResolvedValue([]),
      replace: vi.fn().mockResolvedValue(undefined),
      saveActiveWeek: vi.fn().mockResolvedValue(undefined),
      saveGroceryList: vi.fn().mockResolvedValue(undefined),
      ...planOverrides,
    },
    recipes: {
      archive: vi.fn().mockResolvedValue(true),
      find: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      save: vi.fn(),
      setPhoto: vi.fn().mockResolvedValue(true),
      updateMealTypes: vi.fn().mockResolvedValue(true),
      ...recipeOverrides,
    },
    sources: {
      page: vi.fn(),
      photo: vi.fn(),
      ...sourceOverrides,
    },
  };
}

function event(
  routeKey: string,
  options: {
    body?: unknown;
    pathParameters?: Record<string, string>;
    queryStringParameters?: Record<string, string>;
    subject?: string;
  } = {},
): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    pathParameters: options.pathParameters,
    queryStringParameters: options.queryStringParameters,
    requestContext: {
      authorizer: {
        jwt: {
          claims: options.subject === undefined ? {} : { sub: options.subject },
          scopes: [],
        },
      },
      requestId: 'request-123',
    },
    routeKey,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const plannerTarget = {
  carbsGrams: 200,
  fatGrams: 80,
  kcal: 2_000,
  proteinGrams: 180,
};

function planningRecipe(
  id: string,
  title: string,
  mealTypes: ReadonlyArray<'breakfast' | 'lunch' | 'dinner'> = [
    'breakfast',
    'lunch',
    'dinner',
  ],
) {
  return {
    id,
    ingredients: [title],
    mealTypes,
    nutrition: {
      carbsGrams: 50,
      fatGrams: 20,
      kcal: 500,
      proteinGrams: 45,
    },
    nutritionConfidence: 'high' as const,
    tags: { cuisines: [], flavours: [], proteins: [] },
    title,
  };
}

function planningContext(
  recipes = [
    planningRecipe('00000000-0000-4000-8000-000000000201', 'Planning recipe'),
  ],
) {
  return {
    people: session.people.map((person) => ({
      displayName: person.displayName,
      id: person.id,
      macroTargets: plannerTarget,
    })),
    recentDinnerRecipeIds: [],
    recipes,
    snackReserve: 0.15,
  };
}

function storedWeeklyPlan(recipeId = '00000000-0000-4000-8000-000000000201') {
  return {
    days: Array.from({ length: 7 }, (_, day) => ({
      date: `2026-08-${String(24 + day).padStart(2, '0')}`,
      macros: [],
      slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
        meal: {
          batchServings: 1.75,
          portions: [
            { personId: session.people[0].id, servings: 1 },
            { personId: session.people[1].id, servings: 0.75 },
          ],
          recipeId,
          recipeTitle: 'Planning recipe',
        },
        mealType,
        pinned: false,
      })),
    })),
    diagnostics: [],
    generatedAt: '2026-08-21T12:00:00.000Z',
    id: '00000000-0000-4000-8000-000000000401',
    seed: '2026-08-24',
    status: 'draft' as const,
    version: 1,
    weekStart: '2026-08-24',
  };
}

function approvedWeeklyPlan() {
  return {
    ...storedWeeklyPlan(),
    approvedAt: '2026-08-23T12:00:00.000Z',
    status: 'approved' as const,
    version: 2,
  };
}

function planSnapshots(plan: ReturnType<typeof approvedWeeklyPlan>) {
  return plan.days.flatMap((day) =>
    day.slots.map((slot) => ({
      date: day.date,
      mealType: slot.mealType,
      recipe: recipeSnapshot(),
    })),
  );
}

function recipeSnapshot(): RecipeSnapshot {
  return {
    description: 'Simple oats.',
    id: '00000000-0000-4000-8000-000000000201',
    ingredients: [
      { name: 'oats', preparationNote: '', quantity: 400, unit: 'g' },
    ],
    instructions: ['Mix and chill.'],
    mealTypes: ['breakfast', 'lunch', 'dinner'],
    nutrition: {
      carbsGrams: 50,
      fatGrams: 20,
      kcal: 500,
      proteinGrams: 45,
    },
    nutritionProvenance: {
      confidence: 'high',
      datasetVersion: '2021',
      matches: [
        {
          canonicalName: 'oats',
          cofidCode: '11-001',
          cofidName: 'Oats',
          grams: 400,
          ingredientIndex: 0,
          matchConfidence: 'high',
          quantitySource: 'metric',
        },
      ],
      source: 'cofid',
    },
    servingCount: 2,
    source: { name: 'Chris', url: null },
    tags: { cuisines: [], flavours: [], proteins: [] },
    title: 'Planning recipe',
  };
}

describe('authenticated household API', () => {
  it('loads the household from the validated Cognito subject', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('GET /v1/session', { subject: 'subject-1' }),
    );

    expect(repository.households.findBySubject).toHaveBeenCalledWith(
      'subject-1',
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toEqual(session);
  });

  it('does not query without a validated subject', async () => {
    const repository = createRepository();
    const response = await handleRequest(repository, event('GET /v1/session'));

    expect(repository.households.findBySubject).not.toHaveBeenCalled();
    expect(repository.households.updateSettings).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(401);
  });

  it('rejects an identity that has not been linked', async () => {
    const response = await handleRequest(
      createRepository({
        findBySubject: vi.fn().mockResolvedValue(undefined),
      }),
      event('GET /v1/session', { subject: 'unknown-subject' }),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'ACCOUNT_NOT_BOOTSTRAPPED' },
    });
  });

  it('returns a retryable waking response for wrapped resume failures', async () => {
    const resuming = new Error('database paused');
    resuming.name = 'DatabaseResumingException';
    const response = await handleRequest(
      createRepository({
        findBySubject: vi
          .fn()
          .mockRejectedValue(new Error('query failed', { cause: resuming })),
      }),
      event('GET /v1/session', { subject: 'subject-1' }),
    );

    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'DATABASE_WAKING' },
    });
  });

  it('does not describe unexpected database failures as waking', async () => {
    const response = await handleRequest(
      createRepository({
        findBySubject: vi.fn().mockRejectedValue(new Error('invalid query')),
      }),
      event('GET /v1/session', { subject: 'subject-1' }),
    );

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'MacroMap could not load your household.',
      },
    });
  });

  it('does not expose invalid persisted session data', async () => {
    const response = await handleRequest(
      createRepository({
        findBySubject: vi.fn().mockResolvedValue({
          household: { displayName: '', id: 'not-a-uuid' },
          people: [],
        }),
      }),
      event('GET /v1/session', { subject: 'subject-1' }),
    );

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'INTERNAL_ERROR' },
    });
  });

  it('validates and saves the complete household settings', async () => {
    const repository = createRepository();
    const settings = {
      people: session.people.map(({ id }) => ({
        id,
        macroTargets: {
          carbsGrams: 250,
          fatGrams: 70,
          kcal: 2_200,
          proteinGrams: 160,
        },
      })),
      snackReserve: 0.15,
    };
    const response = await handleRequest(
      repository,
      event('PUT /v1/household-settings', {
        body: settings,
        subject: 'subject-1',
      }),
    );

    expect(repository.households.updateSettings).toHaveBeenCalledWith(
      'subject-1',
      settings,
    );
    expect(response.statusCode).toBe(200);
  });

  it('rejects incomplete settings and changed household profiles', async () => {
    const repository = createRepository({
      updateSettings: vi
        .fn()
        .mockRejectedValue(new HouseholdPeopleMismatchError()),
    });
    const invalidResponse = await handleRequest(
      repository,
      event('PUT /v1/household-settings', {
        body: { people: [], snackReserve: 0.15 },
        subject: 'subject-1',
      }),
    );
    const changedResponse = await handleRequest(
      repository,
      event('PUT /v1/household-settings', {
        body: {
          people: [
            {
              id: session.people[0]?.id,
              macroTargets: session.people[0]?.macroTargets,
            },
          ],
          snackReserve: 0.15,
        },
        subject: 'subject-1',
      }),
    );

    expect(invalidResponse.statusCode).toBe(400);
    expect(changedResponse.statusCode).toBe(400);
    expect(JSON.parse(changedResponse.body ?? '{}')).toMatchObject({
      error: { code: 'HOUSEHOLD_CHANGED' },
    });
  });

  it('generates and stores a deterministic weekly draft', async () => {
    const target = {
      carbsGrams: 200,
      fatGrams: 80,
      kcal: 2_000,
      proteinGrams: 180,
    };
    const context = {
      people: session.people.map((person) => ({
        displayName: person.displayName,
        id: person.id,
        macroTargets: target,
      })),
      recentDinnerRecipeIds: [],
      recipes: [
        {
          id: '00000000-0000-4000-8000-000000000201',
          ingredients: ['oats'],
          mealTypes: ['breakfast', 'lunch', 'dinner'] as const,
          nutrition: {
            carbsGrams: 50,
            fatGrams: 20,
            kcal: 500,
            proteinGrams: 45,
          },
          nutritionConfidence: 'high' as const,
          tags: { cuisines: [], flavours: [], proteins: [] },
          title: 'Planning recipe',
        },
      ],
      snackReserve: 0.15,
    };
    const replace = vi.fn(async (_subject, plan) => ({
      ...plan,
      generatedAt: '2026-08-21T12:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000401',
      status: 'draft' as const,
      version: 1,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        loadContext: vi.fn().mockResolvedValue(context),
        replace,
      },
    );

    const response = await handleRequest(
      repository,
      event('POST /v1/weekly-plans/{weekStart}/generate', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(replace).toHaveBeenCalledWith(
      'subject-1',
      expect.objectContaining({ seed: '2026-08-24', weekStart: '2026-08-24' }),
      undefined,
    );
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      status: 'draft',
      weekStart: '2026-08-24',
    });
  });

  it('requires complete targets and a Monday before planning', async () => {
    const missingTargets = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        loadContext: vi.fn().mockResolvedValue({
          people: session.people,
          recentDinnerRecipeIds: [],
          recipes: [],
          snackReserve: 0.15,
        }),
      },
    );
    const targetsResponse = await handleRequest(
      missingTargets,
      event('POST /v1/weekly-plans/{weekStart}/generate', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );
    const invalidWeekResponse = await handleRequest(
      missingTargets,
      event('POST /v1/weekly-plans/{weekStart}/generate', {
        pathParameters: { weekStart: '2026-08-25' },
        subject: 'subject-1',
      }),
    );

    expect(targetsResponse.statusCode).toBe(422);
    expect(JSON.parse(targetsResponse.body ?? '{}')).toMatchObject({
      error: { code: 'MACRO_TARGETS_REQUIRED' },
    });
    expect(invalidWeekResponse.statusCode).toBe(400);
  });

  it('loads an existing weekly draft for the authenticated household', async () => {
    const plan = {
      days: Array.from({ length: 7 }, (_, day) => ({
        date: `2026-08-${String(24 + day).padStart(2, '0')}`,
        macros: [],
        slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
          meal: null,
          mealType,
          pinned: false,
        })),
      })),
      diagnostics: [],
      generatedAt: '2026-08-21T12:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000401',
      seed: '2026-08-24',
      status: 'draft' as const,
      version: 1,
      weekStart: '2026-08-24',
    };
    const find = vi.fn().mockResolvedValue(plan);
    const repository = createRepository({}, {}, {}, {}, {}, { find });

    const response = await handleRequest(
      repository,
      event('GET /v1/weekly-plans/{weekStart}', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(find).toHaveBeenCalledWith('subject-1', '2026-08-24');
    expect(response.statusCode).toBe(200);
  });

  it('builds a grocery list from the current draft portions', async () => {
    const plan = storedWeeklyPlan();
    const loadGroceryRecipes = vi.fn().mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000201',
        ingredients: [
          {
            name: 'oats',
            nutritionMatch: {
              grams: 400,
              id: 'cofid:11-001',
              matchConfidence: 'high',
              name: 'rolled oats',
              reviewRequired: false,
            },
            quantity: 400,
            unit: 'g',
          },
          {
            name: 'milk',
            nutritionMatch: null,
            quantity: 1,
            unit: 'l',
          },
        ],
        servingCount: 2,
      },
    ]);
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      { find: vi.fn().mockResolvedValue(plan), loadGroceryRecipes },
    );

    const response = await handleRequest(
      repository,
      event('GET /v1/weekly-plans/{weekStart}/grocery-list', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(loadGroceryRecipes).toHaveBeenCalledWith('subject-1', [
      '00000000-0000-4000-8000-000000000201',
    ]);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toEqual({
      items: [
        {
          name: 'milk',
          quantity: 18_375,
          reviewRequired: false,
          unit: 'ml',
        },
        {
          name: 'rolled oats',
          quantity: 7_350,
          reviewRequired: false,
          unit: 'g',
        },
      ],
      kind: 'provisional',
      planVersion: 1,
      weekStart: '2026-08-24',
    });
  });

  it('reports an incomplete grocery list instead of omitting a recipe', async () => {
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        find: vi.fn().mockResolvedValue(storedWeeklyPlan()),
        loadGroceryRecipes: vi.fn().mockResolvedValue([]),
      },
    );

    const response = await handleRequest(
      repository,
      event('GET /v1/weekly-plans/{weekStart}/grocery-list', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'GROCERY_LIST_INCOMPLETE' },
    });
  });

  it('approves a draft with immutable recipe snapshots and an active grocery list', async () => {
    const current = storedWeeklyPlan();
    current.days[0]!.slots[0]!.pinned = true;
    const approve = vi.fn(async (_subject, plan) => ({
      ...plan,
      approvedAt: '2026-08-23T12:00:00.000Z',
      generatedAt: '2026-08-23T12:00:00.000Z',
      id: current.id,
      status: 'approved' as const,
      version: 2,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        approve,
        find: vi.fn().mockResolvedValue(current),
        loadSnapshotRecipes: vi.fn().mockResolvedValue([recipeSnapshot()]),
      },
    );

    const response = await handleRequest(
      repository,
      event('POST /v1/weekly-plans/{weekStart}/approve', {
        body: { version: 1 },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(approve).toHaveBeenCalledWith(
      'subject-1',
      expect.objectContaining({
        days: expect.arrayContaining([
          expect.objectContaining({
            slots: expect.arrayContaining([
              expect.objectContaining({ pinned: false }),
            ]),
          }),
        ]),
      }),
      expect.arrayContaining([
        expect.objectContaining({
          date: '2026-08-24',
          mealType: 'breakfast',
          recipe: expect.objectContaining({ title: 'Planning recipe' }),
        }),
      ]),
      [
        expect.objectContaining({
          checked: false,
          name: 'oats',
          source: 'generated',
        }),
      ],
      1,
    );
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      approvedAt: '2026-08-23T12:00:00.000Z',
      status: 'approved',
      version: 2,
    });
  });

  it('loads and updates the independently versioned active grocery list', async () => {
    const item = {
      checked: false,
      generatedKey: '["oats","g"]',
      id: '00000000-0000-4000-8000-000000000501',
      name: 'oats',
      overridden: false,
      quantity: 700,
      removed: false,
      reviewRequired: false,
      source: 'generated' as const,
      unit: 'g',
    };
    const findActiveGroceryList = vi.fn().mockResolvedValue({
      items: [item],
      planVersion: 2,
      version: 1,
      weekStart: '2026-08-24',
    });
    const saveGroceryList = vi.fn(async (_subject, weekStart, items) => ({
      items,
      planVersion: 2,
      version: 2,
      weekStart,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      { findActiveGroceryList, saveGroceryList },
    );

    const response = await handleRequest(
      repository,
      event('PATCH /v1/weekly-plans/{weekStart}/grocery-list', {
        body: {
          action: 'set-checked',
          checked: true,
          itemId: item.id,
          version: 1,
        },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(saveGroceryList).toHaveBeenCalledWith(
      'subject-1',
      '2026-08-24',
      [expect.objectContaining({ checked: true, id: item.id })],
      1,
    );
    expect(JSON.parse(response.body ?? '{}')).toEqual({
      items: [
        {
          checked: true,
          id: item.id,
          name: 'oats',
          quantity: 700,
          reviewRequired: false,
          source: 'generated',
          unit: 'g',
        },
      ],
      kind: 'active',
      planVersion: 2,
      version: 2,
      weekStart: '2026-08-24',
    });
  });

  it('loads the stored active grocery list without exposing reconciliation state', async () => {
    const plan = {
      ...storedWeeklyPlan(),
      approvedAt: '2026-08-23T12:00:00.000Z',
      status: 'approved' as const,
      version: 2,
    };
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        find: vi.fn().mockResolvedValue(plan),
        findActiveGroceryList: vi.fn().mockResolvedValue({
          items: [
            {
              checked: false,
              generatedKey: '["oats","g"]',
              id: '00000000-0000-4000-8000-000000000501',
              name: 'oats',
              overridden: false,
              quantity: 700,
              removed: false,
              reviewRequired: false,
              source: 'generated',
              unit: 'g',
            },
          ],
          planVersion: 2,
          version: 1,
          weekStart: '2026-08-24',
        }),
      },
    );

    const response = await handleRequest(
      repository,
      event('GET /v1/weekly-plans/{weekStart}/grocery-list', {
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      items: [expect.not.objectContaining({ generatedKey: expect.anything() })],
      kind: 'active',
      version: 1,
    });
    expect(repository.plans.loadGroceryRecipes).not.toHaveBeenCalled();
  });

  it('pins one meal using the current draft version', async () => {
    const current = storedWeeklyPlan();
    const replace = vi.fn(async (_subject, plan) => ({
      ...plan,
      generatedAt: '2026-08-22T12:00:00.000Z',
      id: current.id,
      status: 'draft' as const,
      version: 2,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      { find: vi.fn().mockResolvedValue(current), replace },
    );

    const response = await handleRequest(
      repository,
      event('PATCH /v1/weekly-plans/{weekStart}', {
        body: {
          action: 'set-pin',
          date: '2026-08-24',
          mealType: 'dinner',
          pinned: true,
          version: 1,
        },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(replace).toHaveBeenCalledWith(
      'subject-1',
      expect.objectContaining({
        days: expect.arrayContaining([
          expect.objectContaining({
            slots: expect.arrayContaining([
              expect.objectContaining({ mealType: 'dinner', pinned: true }),
            ]),
          }),
        ]),
      }),
      1,
    );
  });

  it('replaces one meal, pins it, and leaves the other slots unchanged', async () => {
    const current = storedWeeklyPlan();
    const replacementId = '00000000-0000-4000-8000-000000000202';
    const replace = vi.fn(async (_subject, plan) => ({
      ...plan,
      generatedAt: '2026-08-22T12:00:00.000Z',
      id: current.id,
      status: 'draft' as const,
      version: 2,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        find: vi.fn().mockResolvedValue(current),
        loadContext: vi
          .fn()
          .mockResolvedValue(
            planningContext([
              planningRecipe(
                '00000000-0000-4000-8000-000000000201',
                'Planning recipe',
              ),
              planningRecipe(replacementId, 'Replacement lunch', ['lunch']),
            ]),
          ),
        replace,
      },
    );

    const response = await handleRequest(
      repository,
      event('PATCH /v1/weekly-plans/{weekStart}', {
        body: {
          action: 'replace-meal',
          date: '2026-08-24',
          mealType: 'lunch',
          recipeId: replacementId,
          version: 1,
        },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );
    const saved = replace.mock.calls[0]![1] as ReturnType<
      typeof storedWeeklyPlan
    >;

    expect(response.statusCode).toBe(200);
    expect(saved.days[0]!.slots[1]).toMatchObject({
      meal: { recipeId: replacementId },
      pinned: true,
    });
    expect(saved.days[0]!.slots[0]).toEqual(current.days[0]?.slots[0]);
    expect(saved.days.slice(1).map(({ slots }) => slots)).toEqual(
      current.days.slice(1).map(({ slots }) => slots),
    );
  });

  it('changes one profile portion and pins the meal', async () => {
    const current = storedWeeklyPlan();
    const replace = vi.fn(async (_subject, plan) => ({
      ...plan,
      generatedAt: '2026-08-22T12:00:00.000Z',
      id: current.id,
      status: 'draft' as const,
      version: 2,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        find: vi.fn().mockResolvedValue(current),
        loadContext: vi.fn().mockResolvedValue(planningContext()),
        replace,
      },
    );

    const response = await handleRequest(
      repository,
      event('PATCH /v1/weekly-plans/{weekStart}', {
        body: {
          action: 'set-portion',
          date: '2026-08-24',
          mealType: 'dinner',
          personId: session.people[0].id,
          servings: 1.5,
          version: 1,
        },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );
    const saved = replace.mock.calls[0]![1] as ReturnType<
      typeof storedWeeklyPlan
    >;

    expect(response.statusCode).toBe(200);
    expect(saved.days[0]!.slots[2]).toMatchObject({
      meal: {
        batchServings: 2.25,
        portions: [
          { personId: session.people[0].id, servings: 1.5 },
          { personId: session.people[1].id, servings: 0.75 },
        ],
      },
      pinned: true,
    });
    expect(saved.days[0]!.macros).toHaveLength(2);
    expect(saved.days.slice(1).map(({ slots }) => slots)).toEqual(
      current.days.slice(1).map(({ slots }) => slots),
    );
  });

  it('regenerates alternatives without moving a pinned meal', async () => {
    const current = storedWeeklyPlan();
    current.days[6]!.slots[2]!.pinned = true;
    const replace = vi.fn(async (_subject, plan) => ({
      ...plan,
      generatedAt: '2026-08-22T12:00:00.000Z',
      id: current.id,
      status: 'draft' as const,
      version: 2,
    }));
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      {
        find: vi.fn().mockResolvedValue(current),
        loadContext: vi.fn().mockResolvedValue(planningContext()),
        replace,
      },
    );

    const response = await handleRequest(
      repository,
      event('POST /v1/weekly-plans/{weekStart}/generate', {
        body: { preservePins: true, version: 1 },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );
    const saved = replace.mock.calls[0]![1] as ReturnType<
      typeof storedWeeklyPlan
    >;

    expect(response.statusCode).toBe(200);
    expect(saved.days[6]!.slots[2]).toEqual(current.days[6]?.slots[2]);
  });

  it('rejects a stale weekly draft change', async () => {
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {},
      { find: vi.fn().mockResolvedValue(storedWeeklyPlan()) },
    );

    const response = await handleRequest(
      repository,
      event('PATCH /v1/weekly-plans/{weekStart}', {
        body: {
          action: 'set-pin',
          date: '2026-08-24',
          mealType: 'dinner',
          pinned: true,
          version: 9,
        },
        pathParameters: { weekStart: '2026-08-24' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(409);
    expect(repository.plans.replace).not.toHaveBeenCalled();
  });

  it('lists approved weekly plans for history', async () => {
    const listApproved = vi.fn().mockResolvedValue([
      {
        approvedAt: '2026-08-23T12:00:00.000Z',
        weekStart: '2026-08-24',
      },
    ]);
    const repository = createRepository({}, {}, {}, {}, {}, { listApproved });

    const response = await handleRequest(
      repository,
      event('GET /v1/weekly-plans', { subject: 'subject-1' }),
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toEqual({
      items: [
        {
          approvedAt: '2026-08-23T12:00:00.000Z',
          weekStart: '2026-08-24',
        },
      ],
    });
  });

  it('updates a current active meal, its snapshot, and groceries atomically', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-24T12:00:00Z'));
    try {
      const current = approvedWeeklyPlan();
      const replacement = {
        ...recipeSnapshot(),
        id: '00000000-0000-4000-8000-000000000202',
        title: 'Replacement lunch',
      };
      const saveActiveWeek = vi.fn(async (_subject, plan) => ({
        ...current,
        ...plan,
        generatedAt: '2026-08-24T12:00:00.000Z',
        version: 3,
      }));
      const repository = createRepository(
        {},
        {},
        {},
        {},
        {},
        {
          find: vi.fn().mockResolvedValue(current),
          findActiveWeek: vi.fn().mockResolvedValue({
            groceryList: {
              items: [
                {
                  checked: true,
                  generatedKey: '["oat","g"]',
                  id: '00000000-0000-4000-8000-000000000501',
                  name: 'oats',
                  overridden: false,
                  quantity: 1_000,
                  removed: false,
                  reviewRequired: false,
                  source: 'generated',
                  unit: 'g',
                },
              ],
              planVersion: 2,
              version: 4,
              weekStart: current.weekStart,
            },
            people: session.people,
            plan: current,
            snapshots: planSnapshots(current),
          }),
          loadSnapshotRecipes: vi.fn().mockResolvedValue([replacement]),
          saveActiveWeek,
        },
      );

      const response = await handleRequest(
        repository,
        event('PATCH /v1/weekly-plans/{weekStart}', {
          body: {
            action: 'replace-meal',
            date: '2026-08-24',
            mealType: 'lunch',
            recipeId: replacement.id,
            version: 2,
          },
          pathParameters: { weekStart: current.weekStart },
          subject: 'subject-1',
        }),
      );

      expect(response.statusCode).toBe(200);
      expect(saveActiveWeek).toHaveBeenCalledWith(
        'subject-1',
        expect.objectContaining({
          days: expect.arrayContaining([
            expect.objectContaining({
              date: '2026-08-24',
              slots: expect.arrayContaining([
                expect.objectContaining({
                  meal: expect.objectContaining({ recipeId: replacement.id }),
                  mealType: 'lunch',
                  pinned: false,
                }),
              ]),
            }),
          ]),
        }),
        expect.arrayContaining([
          expect.objectContaining({
            date: '2026-08-24',
            mealType: 'lunch',
            recipe: expect.objectContaining({ id: replacement.id }),
          }),
        ]),
        expect.arrayContaining([
          expect.objectContaining({
            checked: true,
            id: '00000000-0000-4000-8000-000000000501',
          }),
        ]),
        2,
        4,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('freezes past active meals', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T12:00:00Z'));
    try {
      const current = approvedWeeklyPlan();
      const repository = createRepository(
        {},
        {},
        {},
        {},
        {},
        { find: vi.fn().mockResolvedValue(current) },
      );

      const response = await handleRequest(
        repository,
        event('PATCH /v1/weekly-plans/{weekStart}', {
          body: {
            action: 'set-portion',
            date: '2026-08-24',
            mealType: 'dinner',
            personId: session.people[0].id,
            servings: 1.5,
            version: 2,
          },
          pathParameters: { weekStart: current.weekStart },
          subject: 'subject-1',
        }),
      );

      expect(response.statusCode).toBe(422);
      expect(JSON.parse(response.body ?? '{}')).toMatchObject({
        error: { message: 'Past meals cannot be changed.' },
      });
      expect(repository.plans.saveActiveWeek).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists recipes for the authenticated subject', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('GET /v1/recipes', { subject: 'subject-1' }),
    );

    expect(repository.recipes.list).toHaveBeenCalledWith('subject-1', {
      sort: 'updated',
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('searches and sorts the complete recipe collection', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: { search: '  chicken  ', sort: 'title' },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.list).toHaveBeenCalledWith('subject-1', {
      search: 'chicken',
      sort: 'title',
    });
    expect(response.statusCode).toBe(200);
  });

  it('bulk updates meal types for the authenticated household', async () => {
    const repository = createRepository();
    const recipeIds = [
      '00000000-0000-4000-8000-000000000201',
      '00000000-0000-4000-8000-000000000202',
    ];
    const response = await handleRequest(
      repository,
      event('PATCH /v1/recipes/meal-types', {
        body: { add: ['breakfast'], recipeIds, remove: ['dinner'] },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.updateMealTypes).toHaveBeenCalledWith(
      'subject-1',
      recipeIds,
      ['breakfast'],
      ['dinner'],
    );
    expect(response.statusCode).toBe(204);
  });

  it('rejects conflicting bulk meal-type changes', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('PATCH /v1/recipes/meal-types', {
        body: {
          add: ['dinner'],
          recipeIds: ['00000000-0000-4000-8000-000000000201'],
          remove: ['dinner'],
        },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.updateMealTypes).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('filters the complete recipe collection by meal type', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: { mealType: 'dinner' },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.list).toHaveBeenCalledWith('subject-1', {
      mealType: 'dinner',
      sort: 'updated',
    });
    expect(response.statusCode).toBe(200);
  });

  it('rejects invalid recipe-list filters', async () => {
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: { mealType: 'dessert' },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.list).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('binds recipe page cursors to their filters and sort', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        items: [],
        nextCursor: {
          id: '00000000-0000-4000-8000-000000000201',
          sort: 'title',
          titleKey: 'lemon chicken',
        },
      })
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    const repository = createRepository({}, { list });
    const first = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: {
          mealType: 'dinner',
          search: 'chicken',
          sort: 'title',
        },
        subject: 'subject-1',
      }),
    );
    const cursor = JSON.parse(first.body ?? '{}').nextCursor as string;

    const second = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: {
          cursor,
          mealType: 'dinner',
          search: 'chicken',
          sort: 'title',
        },
        subject: 'subject-1',
      }),
    );
    const mismatched = await handleRequest(
      repository,
      event('GET /v1/recipes', {
        queryStringParameters: {
          cursor,
          mealType: 'library-only',
          search: 'chicken',
          sort: 'title',
        },
        subject: 'subject-1',
      }),
    );

    expect(second.statusCode).toBe(200);
    expect(list).toHaveBeenLastCalledWith('subject-1', {
      cursor: {
        id: '00000000-0000-4000-8000-000000000201',
        sort: 'title',
        titleKey: 'lemon chicken',
      },
      mealType: 'dinner',
      search: 'chicken',
      sort: 'title',
    });
    expect(mismatched.statusCode).toBe(400);
    expect(JSON.parse(mismatched.body ?? '{}')).toMatchObject({
      error: { code: 'INVALID_CURSOR' },
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('estimates missing nutrition before saving a recipe', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const input = recipeInput();
    const repository = createRepository(
      {},
      {
        save: vi.fn().mockResolvedValue({
          ...input,
          id: recipeId,
          nutrition: pastaNutrition,
          nutritionProvenance: pastaProvenance,
          photoUpdatedAt: null,
          planningStatus: 'ready',
          updatedAt: '2026-08-17T12:00:00.000Z',
        }),
      },
    );
    const response = await handleRequest(
      repository,
      event('PUT /v1/recipes/{recipeId}', {
        body: input,
        pathParameters: { recipeId },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.save).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
      { ...input, nutrition: pastaNutrition },
      pastaProvenance,
    );
    expect(response.statusCode).toBe(200);
  });

  it('saves a recipe without meal types as library-only', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000202';
    const input = recipeInput({
      mealTypes: [],
      nutrition: pastaNutrition,
      title: 'Library-only recipe',
    });
    const repository = createRepository(
      {},
      {
        save: vi.fn().mockResolvedValue({
          ...input,
          id: recipeId,
          nutritionProvenance: {
            confidence: 'confirmed',
            source: 'manual',
          },
          photoUpdatedAt: null,
          planningStatus: 'library-only',
          updatedAt: '2026-08-20T12:00:00.000Z',
        }),
      },
    );

    const response = await handleRequest(
      repository,
      event('PUT /v1/recipes/{recipeId}', {
        body: input,
        pathParameters: { recipeId },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      mealTypes: [],
      planningStatus: 'library-only',
    });
  });

  it('creates a review preview before importing Schema.org JSON', async () => {
    const repository = createRepository();
    const content = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Recipe',
      name: 'Tomato pasta',
      recipeCategory: 'Dinner',
      recipeIngredient: ['200g pasta'],
      recipeYield: '2 servings',
    });
    const response = await handleRequest(
      repository,
      event('POST /v1/recipe-imports/preview', {
        body: { content },
        subject: 'subject-1',
      }),
    );
    const body = JSON.parse(response.body ?? '{}') as {
      importId: string;
      kind: string;
    };

    expect(response.statusCode).toBe(201);
    expect(body.kind).toBe('preview');
    expect(repository.imports.create).toHaveBeenCalledWith(
      'subject-1',
      body.importId,
      content,
      expect.objectContaining({ title: 'Tomato pasta' }),
      expect.any(Array),
    );
    expect(repository.sources.page).not.toHaveBeenCalled();
    expect(repository.sources.photo).not.toHaveBeenCalled();
    expect(repository.recipes.save).not.toHaveBeenCalled();
  });

  it('fetches a recipe URL and stages only its primary photo', async () => {
    const photoBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0x00]);
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {
        page: vi.fn().mockResolvedValue({
          content: `<html><script type="application/ld+json">${JSON.stringify({
            '@type': 'Recipe',
            image: ['/primary.jpg', '/extra.jpg'],
            name: 'Tomato pasta',
            recipeCategory: 'Dinner',
            recipeIngredient: ['200g pasta'],
            recipeYield: '2 servings',
          })}</script></html>`,
          finalUrl: 'https://recipes.example.test/tomato-pasta',
          kind: 'html',
        }),
        photo: vi.fn().mockResolvedValue({
          bytes: photoBytes,
          contentType: 'image/jpeg',
        }),
      },
    );
    const response = await handleRequest(
      repository,
      event('POST /v1/recipe-imports/preview', {
        body: { url: 'https://recipes.example.test/tomato-pasta' },
        subject: 'subject-1',
      }),
    );
    const body = JSON.parse(response.body ?? '{}') as {
      draft: { photoStaged: boolean; photoUrl: string; source: unknown };
      importId: string;
    };

    expect(response.statusCode).toBe(201);
    expect(body.draft).toMatchObject({
      photoStaged: true,
      photoUrl: 'https://recipes.example.test/primary.jpg',
      source: { url: 'https://recipes.example.test/tomato-pasta' },
    });
    expect(repository.sources.photo).toHaveBeenCalledWith(
      'https://recipes.example.test/primary.jpg',
    );
    expect(repository.photos.stageImport).toHaveBeenCalledWith(
      body.importId,
      photoBytes,
      'image/jpeg',
    );
    expect(repository.imports.create).toHaveBeenCalledWith(
      'subject-1',
      body.importId,
      expect.stringContaining('Tomato pasta'),
      expect.objectContaining({ photoStaged: true }),
      expect.not.arrayContaining([
        expect.objectContaining({ code: 'PHOTO_NOT_COPIED' }),
      ]),
    );
  });

  it('returns a safe error when a recipe URL cannot be fetched', async () => {
    const repository = createRepository(
      {},
      {},
      {},
      {},
      {
        page: vi
          .fn()
          .mockRejectedValue(
            new RemoteRecipeError(
              'REMOTE_URL_BLOCKED',
              'That URL cannot be imported.',
            ),
          ),
      },
    );
    const response = await handleRequest(
      repository,
      event('POST /v1/recipe-imports/preview', {
        body: { url: 'http://127.0.0.1/recipe' },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'REMOTE_URL_BLOCKED' },
    });
    expect(repository.imports.create).not.toHaveBeenCalled();
  });

  it('saves a reviewed import and publishes its staged photo', async () => {
    const importId = '00000000-0000-4000-8000-000000000301';
    const recipeId = importId;
    const input = {
      description: '',
      ingredients: [
        {
          name: 'Pasta',
          preparationNote: '',
          quantity: 200,
          unit: 'g',
        },
      ],
      instructions: [],
      mealTypes: ['dinner'] as const,
      nutrition: null,
      servingCount: 2,
      source: null,
      tags: { cuisines: [], flavours: [], proteins: [] },
      title: 'Tomato pasta',
    };
    const repository = createRepository(
      {},
      { save: vi.fn().mockResolvedValue(storedRecipe(recipeId)) },
      {},
      {
        find: vi.fn().mockResolvedValue({
          draft: {
            ...input,
            nutritionProvenance: null,
            photoStaged: true,
            photoUrl: 'https://images.example.test/pasta.jpg',
          },
          recipeId: null,
          warnings: [],
        }),
      },
    );
    const response = await handleRequest(
      repository,
      event('POST /v1/recipe-imports/{importId}/save', {
        body: { recipe: input },
        pathParameters: { importId },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(repository.recipes.save).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
      { ...input, nutrition: pastaNutrition },
      pastaProvenance,
    );
    expect(repository.imports.markSaved).toHaveBeenCalledWith(
      'subject-1',
      importId,
      recipeId,
    );
    expect(repository.photos.publishImport).toHaveBeenCalledWith(
      recipeId,
      importId,
    );
    expect(repository.recipes.setPhoto).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
      expect.any(Date),
    );
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      photoUrl: 'https://photos.example.test/recipe',
    });
  });

  it('archives only a recipe owned by the authenticated household', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const repository = createRepository();
    const response = await handleRequest(
      repository,
      event('DELETE /v1/recipes/{recipeId}', {
        pathParameters: { recipeId },
        subject: 'subject-1',
      }),
    );

    expect(repository.recipes.archive).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
    );
    expect(response.statusCode).toBe(204);
  });

  it('creates a short-lived upload for an owned recipe', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const repository = createRepository(
      {},
      { find: vi.fn().mockResolvedValue(storedRecipe(recipeId)) },
    );
    const response = await handleRequest(
      repository,
      event('POST /v1/recipes/{recipeId}/photos', {
        body: { contentType: 'image/jpeg', sizeBytes: 1_024 },
        pathParameters: { recipeId },
        subject: 'subject-1',
      }),
    );
    const body = JSON.parse(response.body ?? '{}') as {
      uploadId: string;
      uploadUrl: string;
    };

    expect(response.statusCode).toBe(201);
    expect(body.uploadId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(body.uploadUrl).toBe('https://photos.example.test/upload');
    expect(repository.photos.createUpload).toHaveBeenCalledWith(
      recipeId,
      body.uploadId,
      'image/jpeg',
    );
  });

  it('publishes only a validated photo for an owned recipe', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const uploadId = '00000000-0000-4000-8000-000000000301';
    const repository = createRepository(
      {},
      { find: vi.fn().mockResolvedValue(storedRecipe(recipeId)) },
    );
    const response = await handleRequest(
      repository,
      event('PUT /v1/recipes/{recipeId}/photos/{uploadId}', {
        pathParameters: { recipeId, uploadId },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(repository.photos.completeUpload).toHaveBeenCalledWith(
      recipeId,
      uploadId,
    );
    expect(repository.recipes.setPhoto).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
      expect.any(Date),
    );
    expect(JSON.parse(response.body ?? '{}')).toEqual({
      photoUrl: 'https://photos.example.test/recipe',
    });
  });

  it('rejects a staged upload whose contents are not a supported image', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const uploadId = '00000000-0000-4000-8000-000000000301';
    const response = await handleRequest(
      createRepository(
        {},
        { find: vi.fn().mockResolvedValue(storedRecipe(recipeId)) },
        {
          completeUpload: vi
            .fn()
            .mockRejectedValue(new InvalidRecipePhotoError()),
        },
      ),
      event('PUT /v1/recipes/{recipeId}/photos/{uploadId}', {
        pathParameters: { recipeId, uploadId },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({
      error: { code: 'INVALID_RECIPE_PHOTO' },
    });
  });

  it('removes a photo only after checking recipe ownership', async () => {
    const recipeId = '00000000-0000-4000-8000-000000000201';
    const repository = createRepository(
      {},
      { find: vi.fn().mockResolvedValue(storedRecipe(recipeId)) },
    );
    const response = await handleRequest(
      repository,
      event('DELETE /v1/recipes/{recipeId}/photos', {
        pathParameters: { recipeId },
        subject: 'subject-1',
      }),
    );

    expect(response.statusCode).toBe(204);
    expect(repository.photos.delete).toHaveBeenCalledWith(recipeId);
    expect(repository.recipes.setPhoto).toHaveBeenCalledWith(
      'subject-1',
      recipeId,
      null,
    );
  });
});

function storedRecipe(recipeId: string) {
  return {
    ...recipeInput(),
    id: recipeId,
    instructions: ['Boil the pasta.'],
    nutritionProvenance: null,
    photoUpdatedAt: null,
    planningStatus: 'needs-nutrition' as const,
    updatedAt: '2026-08-17T12:00:00.000Z',
  };
}

function recipeInput(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return {
    description: 'A quick dinner.',
    ingredients: [
      {
        name: 'Pasta',
        preparationNote: '',
        quantity: 200,
        unit: 'g',
      },
    ],
    instructions: [],
    mealTypes: ['dinner'],
    nutrition: null,
    servingCount: 2,
    source: null,
    tags: { cuisines: ['Italian'], flavours: [], proteins: [] },
    title: 'Tomato pasta',
    ...overrides,
  };
}

const pastaNutrition = {
  carbsGrams: 75.6,
  fatGrams: 1.6,
  kcal: 343,
  proteinGrams: 11.3,
};

const pastaProvenance = {
  confidence: 'medium' as const,
  matches: [
    {
      canonicalName: 'pasta',
      foodCode: '11-716',
      foodName: 'Pasta, white, dried, raw',
      foodSource: 'cofid' as const,
      foodVersion: '2021',
      grams: 200,
      ingredientIndex: 0,
      matchConfidence: 'medium' as const,
      quantitySource: 'metric' as const,
    },
  ],
  source: 'nutrition_database' as const,
};
