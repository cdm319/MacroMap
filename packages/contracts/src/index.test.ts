import { describe, expect, it } from 'vitest';
import {
  apiErrorSchema,
  groceryListSchema,
  householdSettingsSchema,
  recipeInputSchema,
  recipeImportPreviewRequestSchema,
  recipeImportResponseSchema,
  recipeListCursorSchema,
  recipeListQuerySchema,
  recipeMealTypeBulkUpdateSchema,
  recipeNutritionProvenanceSchema,
  recipePhotoUploadRequestSchema,
  recipeSchema,
  runtimeConfigSchema,
  sessionResponseSchema,
  weeklyPlanGenerateRequestSchema,
  weeklyPlanHistorySchema,
  weeklyPlanDiagnosticSchema,
  weeklyPlanMutationSchema,
  weeklyPlanPortionSchema,
  weeklyPlanRevisionIntentSchema,
  weeklyPlanRevisionRequestSchema,
  weeklyPlanSchema,
} from './index.js';

describe('shared API contracts', () => {
  it('accepts the standard error envelope', () => {
    expect(
      apiErrorSchema.parse({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The request could not be validated.',
          requestId: 'request-123',
        },
      }),
    ).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'The request could not be validated.',
        requestId: 'request-123',
      },
    });
  });

  it('accepts the authenticated household session', () => {
    expect(
      sessionResponseSchema.parse({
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
      }),
    ).toMatchObject({
      people: [{ slug: 'chris' }, { slug: 'alex' }],
    });
  });

  it('requires complete, positive daily target settings', () => {
    const settings = {
      people: [
        {
          id: '00000000-0000-4000-8000-000000000101',
          macroTargets: {
            carbsGrams: 300,
            fatGrams: 80,
            kcal: 2_500,
            proteinGrams: 180,
          },
        },
      ],
      snackReserve: 0.15,
    };

    expect(householdSettingsSchema.parse(settings)).toEqual(settings);
    expect(() =>
      householdSettingsSchema.parse({
        ...settings,
        people: [
          {
            ...settings.people[0],
            macroTargets: { ...settings.people[0]?.macroTargets, kcal: 0 },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      householdSettingsSchema.parse({ ...settings, snackReserve: 1 }),
    ).toThrow();
  });

  it('accepts local and Cognito runtime configuration', () => {
    expect(runtimeConfigSchema.parse({ mode: 'local' })).toEqual({
      mode: 'local',
    });
    expect(
      runtimeConfigSchema.parse({
        apiBaseUrl: 'https://api.example.test',
        authBaseUrl: 'https://auth.example.test',
        clientId: 'client-id',
        mode: 'cognito',
        redirectUri: 'https://macromap.example.test',
      }),
    ).toMatchObject({ mode: 'cognito' });
    expect(() => runtimeConfigSchema.parse({ mode: 'cognito' })).toThrow();
  });

  it('accepts a complete manual recipe with optional nutrition', () => {
    const input = {
      description: 'A quick pasta dinner.',
      ingredients: [
        {
          name: 'Pasta',
          preparationNote: '',
          quantity: 200,
          unit: 'g',
        },
      ],
      instructions: ['Boil the pasta.'],
      mealTypes: ['dinner'],
      nutrition: null,
      servingCount: 2,
      source: null,
      tags: {
        cuisines: ['Italian'],
        flavours: ['Fresh'],
        proteins: [],
      },
      title: 'Tomato pasta',
    };

    expect(recipeInputSchema.parse(input)).toEqual(input);
    expect(
      recipeInputSchema.parse({ ...input, instructions: [] }).instructions,
    ).toEqual([]);
    expect(
      recipeInputSchema.parse({ ...input, mealTypes: [] }).mealTypes,
    ).toEqual([]);
    expect(
      recipeSchema.parse({
        ...input,
        id: '00000000-0000-4000-8000-000000000201',
        nutritionProvenance: null,
        photoUrl: null,
        planningStatus: 'needs-nutrition',
        updatedAt: '2026-08-17T12:00:00.000Z',
      }),
    ).toMatchObject({ title: 'Tomato pasta' });
    expect(
      recipeSchema.parse({
        ...input,
        id: '00000000-0000-4000-8000-000000000201',
        mealTypes: [],
        nutritionProvenance: null,
        photoUrl: null,
        planningStatus: 'library-only',
        updatedAt: '2026-08-20T12:00:00.000Z',
      }).planningStatus,
    ).toBe('library-only');
  });

  it('accepts bounded non-conflicting bulk meal-type changes', () => {
    const change = {
      add: ['breakfast'],
      recipeIds: [
        '00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000202',
      ],
      remove: ['dinner'],
    } as const;

    expect(recipeMealTypeBulkUpdateSchema.parse(change)).toEqual(change);
    expect(() =>
      recipeMealTypeBulkUpdateSchema.parse({
        ...change,
        add: ['dinner'],
      }),
    ).toThrow();
    expect(() =>
      recipeMealTypeBulkUpdateSchema.parse({
        add: [],
        recipeIds: change.recipeIds,
        remove: [],
      }),
    ).toThrow();
  });

  it('accepts versioned generation and direct plan changes', () => {
    expect(
      weeklyPlanPortionSchema.parse({
        personId: '00000000-0000-4000-8000-000000000101',
        servings: 0.25,
      }),
    ).toMatchObject({ servings: 0.25 });
    expect(weeklyPlanGenerateRequestSchema.parse({})).toEqual({
      preservePins: true,
    });
    expect(
      weeklyPlanMutationSchema.parse({
        action: 'replace-meal',
        date: '2026-08-24',
        mealType: 'dinner',
        recipeId: '00000000-0000-4000-8000-000000000201',
        version: 3,
      }),
    ).toMatchObject({ action: 'replace-meal', version: 3 });
    expect(
      weeklyPlanMutationSchema.parse({
        action: 'set-portion',
        date: '2026-08-24',
        mealType: 'dinner',
        personId: '00000000-0000-4000-8000-000000000101',
        servings: 1.5,
        version: 3,
      }),
    ).toMatchObject({ action: 'set-portion', servings: 1.5, version: 3 });
    expect(
      weeklyPlanMutationSchema.parse({
        action: 'set-portion',
        date: '2026-08-24',
        mealType: 'dinner',
        personId: '00000000-0000-4000-8000-000000000101',
        servings: 2,
        version: 3,
      }),
    ).toMatchObject({ action: 'set-portion', servings: 2, version: 3 });
    for (const servings of [0, 0.25, 0.6, 1.25, 2.25]) {
      expect(() =>
        weeklyPlanMutationSchema.parse({
          action: 'set-portion',
          date: '2026-08-24',
          mealType: 'dinner',
          personId: '00000000-0000-4000-8000-000000000101',
          servings,
          version: 3,
        }),
      ).toThrow();
    }
    expect(() =>
      weeklyPlanMutationSchema.parse({
        action: 'set-pin',
        date: '2026-08-24',
        mealType: 'dinner',
        pinned: true,
      }),
    ).toThrow();
  });

  it('validates recipe search, sorting, and bound cursors', () => {
    expect(
      recipeListQuerySchema.parse({
        mealType: 'dinner',
        search: '  chicken  ',
        sort: 'title',
      }),
    ).toEqual({ mealType: 'dinner', search: 'chicken', sort: 'title' });
    expect(recipeListQuerySchema.parse({})).toEqual({ sort: 'updated' });
    expect(() => recipeListQuerySchema.parse({ sort: 'newest' })).toThrow();
    expect(() =>
      recipeListQuerySchema.parse({ mealType: 'dessert' }),
    ).toThrow();
    expect(() => recipeListQuerySchema.parse({ filter: 'dinner' })).toThrow();

    expect(
      recipeListCursorSchema.parse({
        id: '00000000-0000-4000-8000-000000000201',
        search: 'chicken',
        sort: 'title',
        titleKey: 'lemon chicken',
        version: 1,
      }),
    ).toMatchObject({
      mealType: null,
      sort: 'title',
      titleKey: 'lemon chicken',
    });
  });

  it('records nutrition quantity assumptions and negligible omissions', () => {
    const provenance = {
      confidence: 'low',
      datasetVersion: '2021',
      matches: [
        {
          canonicalName: 'baking potato',
          cofidCode: '13-489',
          cofidName: 'Potatoes, old, raw',
          grams: 250,
          ingredientIndex: 0,
          matchConfidence: 'medium',
          quantitySource: 'estimated_count',
        },
      ],
      omissions: [
        {
          ingredientIndex: 1,
          ingredientName: 'salt',
          reason: 'negligible_seasoning',
        },
      ],
      source: 'cofid',
    } as const;

    expect(recipeNutritionProvenanceSchema.parse(provenance)).toEqual(
      provenance,
    );
  });

  it('records nutrition database and label-profile matches', () => {
    const provenance = {
      confidence: 'high',
      matches: [
        {
          canonicalName: 'vanilla protein powder',
          foodCode: 'generic-protein-powder',
          foodName: 'Generic protein powder',
          foodSource: 'label',
          foodVersion: '2026-08-19',
          grams: 30,
          ingredientIndex: 0,
          matchConfidence: 'high',
          quantitySource: 'label_measure',
        },
      ],
      source: 'nutrition_database',
    } as const;

    expect(recipeNutritionProvenanceSchema.parse(provenance)).toEqual(
      provenance,
    );
  });

  it('accepts only bounded supported recipe photos', () => {
    expect(
      recipePhotoUploadRequestSchema.parse({
        contentType: 'image/webp',
        sizeBytes: 5 * 1024 * 1024,
      }),
    ).toEqual({ contentType: 'image/webp', sizeBytes: 5 * 1024 * 1024 });
    expect(() =>
      recipePhotoUploadRequestSchema.parse({
        contentType: 'image/gif',
        sizeBytes: 1_024,
      }),
    ).toThrow();
    expect(() =>
      recipePhotoUploadRequestSchema.parse({
        contentType: 'image/jpeg',
        sizeBytes: 5 * 1024 * 1024 + 1,
      }),
    ).toThrow();
  });

  it('rejects a recipe without usable portions or ingredients', () => {
    expect(() =>
      recipeInputSchema.parse({
        description: '',
        ingredients: [],
        instructions: ['Cook it.'],
        mealTypes: ['dinner'],
        nutrition: null,
        servingCount: 0,
        source: null,
        tags: { cuisines: [], flavours: [], proteins: [] },
        title: 'Incomplete',
      }),
    ).toThrow();
  });

  it('accepts incomplete import drafts only as review previews', () => {
    const preview = {
      draft: {
        description: '',
        ingredients: [
          {
            name: 'Salt to taste',
            preparationNote: '',
            quantity: null,
            unit: '',
          },
        ],
        instructions: [],
        mealTypes: [],
        nutrition: null,
        nutritionProvenance: null,
        photoUrl: null,
        servingCount: null,
        source: null,
        tags: { cuisines: [], flavours: [], proteins: [] },
        title: 'Seasoning',
      },
      importId: '00000000-0000-4000-8000-000000000301',
      kind: 'preview',
      warnings: [
        {
          code: 'INGREDIENT_REVIEW_NEEDED',
          message: 'Confirm this ingredient.',
        },
      ],
    };

    expect(recipeImportResponseSchema.parse(preview)).toEqual({
      ...preview,
      draft: { ...preview.draft, photoStaged: false },
    });
    expect(() => recipeInputSchema.parse(preview.draft)).toThrow();
    expect(() =>
      recipeInputSchema.parse({
        ...preview.draft,
        ingredients: [
          {
            name: 'Salt',
            preparationNote: '',
            quantity: 1,
            unit: 'tsp',
          },
        ],
        mealTypes: ['dinner'],
        servingCount: 2,
        source: { name: 'Unsafe', url: 'javascript:alert(1)' },
      }),
    ).toThrow();
  });

  it('accepts either bounded JSON or an HTTP recipe URL for preview', () => {
    expect(
      recipeImportPreviewRequestSchema.parse({
        url: 'https://recipes.example.test/tomato-pasta',
      }),
    ).toEqual({ url: 'https://recipes.example.test/tomato-pasta' });
    expect(
      recipeImportPreviewRequestSchema.parse({ content: '{"@type":"Recipe"}' }),
    ).toEqual({ content: '{"@type":"Recipe"}' });
    expect(() =>
      recipeImportPreviewRequestSchema.parse({ url: 'file:///etc/passwd' }),
    ).toThrow();
  });

  it('accepts a seven-day plan with quarter-serving portions', () => {
    const weekStart = '2026-08-24';
    const plan = {
      approvedAt: null,
      days: Array.from({ length: 7 }, (_, day) => ({
        date: `2026-08-${String(24 + day).padStart(2, '0')}`,
        macros: [
          {
            personId: '00000000-0000-4000-8000-000000000101',
            planned: {
              carbsGrams: 255,
              fatGrams: 68,
              kcal: 2_125,
              proteinGrams: 153,
            },
            target: {
              carbsGrams: 255,
              fatGrams: 68,
              kcal: 2_125,
              proteinGrams: 153,
            },
          },
        ],
        slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
          meal: {
            batchServings: 1.75,
            portions: [
              {
                personId: '00000000-0000-4000-8000-000000000101',
                servings: 0.75,
              },
            ],
            recipeId: '00000000-0000-4000-8000-000000000201',
            recipeTitle: 'Planning recipe',
          },
          mealType,
          pinned: false,
        })),
      })),
      diagnostics: [],
      generatedAt: '2026-08-21T12:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000401',
      seed: weekStart,
      status: 'draft',
      version: 1,
      weekStart,
    };

    expect(weeklyPlanSchema.parse(plan)).toEqual(plan);
    expect(() =>
      weeklyPlanSchema.parse({
        ...plan,
        days: plan.days.map((day, index) =>
          index === 0
            ? {
                ...day,
                slots: day.slots.map((slot, slotIndex) =>
                  slotIndex === 0
                    ? {
                        ...slot,
                        meal: {
                          ...slot.meal,
                          portions: [
                            { ...slot.meal.portions[0], servings: 0.6 },
                          ],
                        },
                      }
                    : slot,
                ),
              }
            : day,
        ),
      }),
    ).toThrow();

    const legacyPlan = {
      ...plan,
      days: plan.days.map((day) => ({
        ...day,
        slots: day.slots.map(({ meal, mealType }) => ({ meal, mealType })),
      })),
    };
    expect(weeklyPlanSchema.parse(legacyPlan).days[0]?.slots[0]?.pinned).toBe(
      false,
    );
  });

  it('accepts meal variety diagnostics', () => {
    for (const code of [
      'BREAKFAST_REPEATED',
      'BREAKFAST_VARIETY_LOW',
      'LUNCH_REPEATED',
      'LUNCH_VARIETY_LOW',
      'SAME_DAY_REPEATED',
    ]) {
      expect(
        weeklyPlanDiagnosticSchema.parse({ code, message: 'Shortfall.' }),
      ).toEqual({ code, message: 'Shortfall.' });
    }
  });

  it('accepts approved weekly plan history summaries', () => {
    const history = {
      items: [
        {
          approvedAt: '2026-08-23T12:00:00.000Z',
          weekStart: '2026-08-24',
        },
      ],
    };

    expect(weeklyPlanHistorySchema.parse(history)).toEqual(history);
  });

  it('bounds conversational revision requests and structured intents', () => {
    expect(
      weeklyPlanRevisionRequestSchema.parse({
        instruction: 'Less chicken this week.',
        version: 3,
      }),
    ).toEqual({ instruction: 'Less chicken this week.', version: 3 });
    expect(
      weeklyPlanRevisionIntentSchema.parse({
        confidence: 'high',
        operations: [
          {
            maximumOccurrences: 2,
            recipeIds: ['00000000-0000-4000-8000-000000000201'],
            type: 'limit-recipes',
          },
        ],
        schemaVersion: 2,
        summary: 'Reduce chicken by one meal.',
      }),
    ).toMatchObject({ confidence: 'high', schemaVersion: 2 });
    expect(
      weeklyPlanRevisionIntentSchema.parse({
        confidence: 'high',
        operations: [
          {
            candidateRecipeIds: ['00000000-0000-4000-8000-000000000202'],
            mealType: 'breakfast',
            type: 'restrict-meal-type',
          },
        ],
        schemaVersion: 2,
        summary: 'Use only overnight oats for breakfast.',
      }),
    ).toMatchObject({ confidence: 'high', schemaVersion: 2 });
    expect(() =>
      weeklyPlanRevisionIntentSchema.parse({
        confidence: 'high',
        operations: [],
        schemaVersion: 2,
        summary: 'Breakfast updated.',
      }),
    ).toThrow();
    expect(() =>
      weeklyPlanRevisionRequestSchema.parse({
        instruction: 'x'.repeat(501),
        version: 3,
      }),
    ).toThrow();
  });

  it('accepts a provisional grocery list tied to one plan version', () => {
    const list = {
      items: [
        {
          name: 'chicken breast',
          quantity: 700,
          reviewRequired: false,
          unit: 'g',
        },
        {
          name: 'garlic',
          quantity: 3,
          reviewRequired: true,
          unit: 'clove',
        },
      ],
      kind: 'provisional',
      planVersion: 4,
      weekStart: '2026-08-24',
    };

    expect(groceryListSchema.parse(list)).toEqual(list);
    expect(() =>
      groceryListSchema.parse({
        ...list,
        items: [{ ...list.items[0], quantity: 0 }],
      }),
    ).toThrow();
  });

  it('accepts an independently versioned active grocery list', () => {
    expect(
      groceryListSchema.parse({
        items: [
          {
            checked: true,
            id: '00000000-0000-4000-8000-000000000501',
            name: 'oats',
            quantity: 500,
            reviewRequired: false,
            source: 'generated',
            unit: 'g',
          },
        ],
        kind: 'active',
        planVersion: 2,
        version: 4,
        weekStart: '2026-08-24',
      }),
    ).toMatchObject({ kind: 'active', version: 4 });
  });
});
