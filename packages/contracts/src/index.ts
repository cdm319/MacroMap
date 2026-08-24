import { z } from 'zod';

export const opaqueIdSchema = z.string().uuid();

export const apiErrorSchema = z
  .object({
    error: z
      .object({
        code: z.string().regex(/^[A-Z][A-Z0-9_]*$/u),
        details: z.record(z.string(), z.unknown()).optional(),
        message: z.string().min(1),
        requestId: z.string().min(1).optional(),
      })
      .strict(),
  })
  .strict();

export const cognitoRuntimeConfigSchema = z.object({
  apiBaseUrl: z.string(),
  authBaseUrl: z.string(),
  clientId: z.string(),
  mode: z.literal('cognito'),
  redirectUri: z.string(),
});

export const runtimeConfigSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local') }),
  cognitoRuntimeConfigSchema,
]);

export const macroTargetsSchema = z
  .object({
    carbsGrams: z.number().nonnegative(),
    fatGrams: z.number().nonnegative(),
    kcal: z.number().int().positive(),
    proteinGrams: z.number().nonnegative(),
  })
  .strict();

export const personSummarySchema = z
  .object({
    displayName: z.string().min(1),
    id: opaqueIdSchema,
    macroTargets: macroTargetsSchema.nullable(),
    slug: z.string().regex(/^[a-z][a-z0-9-]*$/u),
  })
  .strict();

export const sessionResponseSchema = z
  .object({
    household: z
      .object({
        displayName: z.string().min(1),
        id: opaqueIdSchema,
        snackReserve: z.number().min(0).lt(1),
      })
      .strict(),
    people: z.array(personSummarySchema).min(1),
  })
  .strict();

export const householdSettingsSchema = z
  .object({
    people: z
      .array(
        z
          .object({
            id: opaqueIdSchema,
            macroTargets: macroTargetsSchema,
          })
          .strict(),
      )
      .min(1),
    snackReserve: z.number().min(0).lt(1),
  })
  .strict();

export const mealTypeSchema = z.enum(['breakfast', 'lunch', 'dinner']);

export const recipePhotoContentTypeSchema = z.enum([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const maxRecipePhotoBytes = 5 * 1024 * 1024;

export const recipePhotoUploadRequestSchema = z
  .object({
    contentType: recipePhotoContentTypeSchema,
    sizeBytes: z.number().int().positive().max(maxRecipePhotoBytes),
  })
  .strict();

export const recipePhotoUploadResponseSchema = z
  .object({
    uploadId: opaqueIdSchema,
    uploadUrl: z.string().url(),
  })
  .strict();

export const recipePhotoResponseSchema = z
  .object({ photoUrl: z.string().url() })
  .strict();

export const recipeNutritionSchema = z
  .object({
    carbsGrams: z.number().nonnegative(),
    fatGrams: z.number().nonnegative(),
    kcal: z.number().positive(),
    proteinGrams: z.number().nonnegative(),
  })
  .strict();

const estimatedQuantitySourceSchema = z.enum([
  'metric',
  'avoirdupois',
  'household_measure',
  'estimated_count',
  'label_measure',
]);

const nutritionOmissionSchema = z
  .object({
    ingredientIndex: z.number().int().nonnegative(),
    ingredientName: z.string().min(1),
    reason: z.literal('negligible_seasoning'),
  })
  .strict();

export const recipeNutritionProvenanceSchema = z.discriminatedUnion('source', [
  z
    .object({
      confidence: z.literal('confirmed'),
      source: z.enum(['manual', 'schema_org']),
    })
    .strict(),
  z
    .object({
      confidence: z.enum(['high', 'medium', 'low']),
      datasetVersion: z.literal('2021'),
      matches: z.array(
        z
          .object({
            canonicalName: z.string().min(1),
            cofidCode: z.string().min(1),
            cofidName: z.string().min(1),
            grams: z.number().positive(),
            ingredientIndex: z.number().int().nonnegative(),
            matchConfidence: z.enum(['high', 'medium', 'low']),
            quantitySource: estimatedQuantitySourceSchema.exclude([
              'label_measure',
            ]),
          })
          .strict(),
      ),
      omissions: z.array(nutritionOmissionSchema).optional(),
      source: z.literal('cofid'),
    })
    .strict(),
  z
    .object({
      confidence: z.enum(['high', 'medium', 'low']),
      matches: z.array(
        z
          .object({
            canonicalName: z.string().min(1),
            foodCode: z.string().min(1),
            foodName: z.string().min(1),
            foodSource: z.enum(['cofid', 'label']),
            foodVersion: z.string().min(1),
            grams: z.number().positive(),
            ingredientIndex: z.number().int().nonnegative(),
            matchConfidence: z.enum(['high', 'medium', 'low']),
            quantitySource: estimatedQuantitySourceSchema,
          })
          .strict(),
      ),
      omissions: z.array(nutritionOmissionSchema).optional(),
      source: z.literal('nutrition_database'),
    })
    .strict(),
]);

const webUrlSchema = z
  .string()
  .url()
  .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol));

export const recipeSourceSchema = z
  .object({
    name: z.string().trim(),
    url: webUrlSchema.nullable(),
  })
  .strict()
  .refine(({ name, url }) => name !== '' || url !== null);

export const recipeIngredientSchema = z
  .object({
    name: z.string().trim().min(1),
    preparationNote: z.string().trim(),
    quantity: z.number().positive(),
    unit: z.string().trim().min(1),
  })
  .strict();

const recipeTagsSchema = z
  .object({
    cuisines: z
      .array(z.string().trim().min(1))
      .refine((values) => new Set(values).size === values.length),
    flavours: z
      .array(z.string().trim().min(1))
      .refine((values) => new Set(values).size === values.length),
    proteins: z
      .array(z.string().trim().min(1))
      .refine((values) => new Set(values).size === values.length),
  })
  .strict();

export const recipeInputSchema = z
  .object({
    description: z.string().trim(),
    ingredients: z.array(recipeIngredientSchema).min(1),
    instructions: z.array(z.string().trim().min(1)),
    mealTypes: z
      .array(mealTypeSchema)
      .refine((values) => new Set(values).size === values.length),
    nutrition: recipeNutritionSchema.nullable(),
    servingCount: z.number().positive(),
    source: recipeSourceSchema.nullable(),
    tags: recipeTagsSchema,
    title: z.string().trim().min(1),
  })
  .strict();

const mealTypeChangesSchema = z
  .array(mealTypeSchema)
  .max(3)
  .refine((values) => new Set(values).size === values.length);

export const recipeMealTypeBulkUpdateSchema = z
  .object({
    add: mealTypeChangesSchema,
    recipeIds: z
      .array(opaqueIdSchema)
      .min(1)
      .max(500)
      .refine((values) => new Set(values).size === values.length),
    remove: mealTypeChangesSchema,
  })
  .strict()
  .refine(({ add, remove }) => add.length > 0 || remove.length > 0)
  .refine(
    ({ add, remove }) => !add.some((mealType) => remove.includes(mealType)),
  );

export const maxRecipeImportCharacters = 512 * 1024;

export const recipeImportWarningSchema = z
  .object({
    code: z.enum([
      'HOUSEHOLD_SUBSTITUTION_APPLIED',
      'INGREDIENT_REVIEW_NEEDED',
      'INVALID_NUTRITION',
      'INVALID_PHOTO',
      'MISSING_INGREDIENTS',
      'MISSING_MEAL_TYPE',
      'MISSING_TITLE',
      'MISSING_YIELD',
      'NUTRITION_ESTIMATED',
      'NUTRITION_ESTIMATION_INCOMPLETE',
      'NUTRITION_MATCH_REVIEW_NEEDED',
      'PHOTO_NOT_COPIED',
    ]),
    message: z.string().min(1),
  })
  .strict();

export const recipeImportIngredientDraftSchema = z
  .object({
    name: z.string().trim(),
    preparationNote: z.string().trim(),
    quantity: z.number().positive().nullable(),
    unit: z.string().trim(),
  })
  .strict();

export const recipeImportDraftSchema = z
  .object({
    description: z.string().trim(),
    ingredients: z.array(recipeImportIngredientDraftSchema),
    instructions: z.array(z.string().trim().min(1)),
    mealTypes: z
      .array(mealTypeSchema)
      .refine((values) => new Set(values).size === values.length),
    nutrition: recipeNutritionSchema.nullable(),
    nutritionProvenance: recipeNutritionProvenanceSchema
      .nullable()
      .default(null),
    photoStaged: z.boolean().default(false),
    photoUrl: webUrlSchema.nullable(),
    servingCount: z.number().positive().nullable(),
    source: recipeSourceSchema.nullable(),
    tags: recipeTagsSchema,
    title: z.string().trim(),
  })
  .strict();

export const recipeImportPreviewRequestSchema = z.union([
  z
    .object({
      content: z.string().min(1).max(maxRecipeImportCharacters),
      recipeIndex: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      recipeIndex: z.number().int().nonnegative().optional(),
      url: webUrlSchema,
    })
    .strict(),
]);

export const recipeImportSelectionResponseSchema = z
  .object({
    candidates: z.array(
      z
        .object({
          index: z.number().int().nonnegative(),
          title: z.string().min(1),
        })
        .strict(),
    ),
    kind: z.literal('selection'),
  })
  .strict();

export const recipeImportPreviewResponseSchema = z
  .object({
    draft: recipeImportDraftSchema,
    importId: opaqueIdSchema,
    kind: z.literal('preview'),
    warnings: z.array(recipeImportWarningSchema),
  })
  .strict();

export const recipeImportResponseSchema = z.discriminatedUnion('kind', [
  recipeImportSelectionResponseSchema,
  recipeImportPreviewResponseSchema,
]);

export const recipeImportSaveRequestSchema = z
  .object({
    recipe: recipeInputSchema,
  })
  .strict();

export const recipeSchema = recipeInputSchema
  .extend({
    id: opaqueIdSchema,
    nutritionProvenance: recipeNutritionProvenanceSchema.nullable(),
    photoUrl: z.string().url().nullable(),
    planningStatus: z.enum(['ready', 'needs-nutrition', 'library-only']),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const recipeSummarySchema = recipeSchema.pick({
  id: true,
  mealTypes: true,
  nutrition: true,
  nutritionProvenance: true,
  photoUrl: true,
  planningStatus: true,
  servingCount: true,
  title: true,
  updatedAt: true,
});

export const recipeListSortSchema = z.enum(['updated', 'title']);
export const recipeListMealTypeFilterSchema = z.enum([
  'breakfast',
  'lunch',
  'dinner',
  'library-only',
]);

export const recipeListQuerySchema = z
  .object({
    cursor: z.string().min(1).optional(),
    mealType: recipeListMealTypeFilterSchema.optional(),
    search: z.string().trim().min(1).max(100).optional(),
    sort: recipeListSortSchema.default('updated'),
  })
  .strict();

export const recipeListCursorSchema = z.discriminatedUnion('sort', [
  z
    .object({
      id: opaqueIdSchema,
      mealType: recipeListMealTypeFilterSchema.nullable().default(null),
      search: z.string().max(100).nullable(),
      sort: z.literal('updated'),
      updatedAt: z.string().datetime(),
      version: z.literal(1),
    })
    .strict(),
  z
    .object({
      id: opaqueIdSchema,
      mealType: recipeListMealTypeFilterSchema.nullable().default(null),
      search: z.string().max(100).nullable(),
      sort: z.literal('title'),
      titleKey: z.string(),
      version: z.literal(1),
    })
    .strict(),
]);

export const recipeListResponseSchema = z
  .object({
    items: z.array(recipeSummarySchema),
    nextCursor: z.string().min(1).nullable(),
  })
  .strict();

export const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const weeklyPlanDiagnosticSchema = z
  .object({
    code: z.enum([
      'BREAKFAST_REPEATED',
      'BREAKFAST_VARIETY_LOW',
      'DAILY_MACROS_OUTSIDE_TARGET',
      'DINNER_REPEATED',
      'DINNER_VARIETY_LOW',
      'LUNCH_REPEATED',
      'LUNCH_VARIETY_LOW',
      'LOW_CONFIDENCE_NUTRITION',
      'MEAL_TYPE_UNAVAILABLE',
      'SAME_DAY_REPEATED',
    ]),
    message: z.string().min(1),
  })
  .strict();

const weeklyPlanServingSchema = z
  .number()
  .refine((value) => [0.25, 0.5, 0.75, 1, 1.5, 2].includes(value));

const weeklyPlanMutationServingSchema = z
  .number()
  .refine((value) => [0.5, 0.75, 1, 1.5, 2].includes(value));

export const weeklyPlanPortionSchema = z
  .object({
    personId: opaqueIdSchema,
    servings: weeklyPlanServingSchema,
  })
  .strict();

export const weeklyPlanMealSchema = z
  .object({
    batchServings: z.number().positive(),
    portions: z.array(weeklyPlanPortionSchema).min(1),
    recipeId: opaqueIdSchema,
    recipeTitle: z.string().min(1),
  })
  .strict();

const macroTotalSchema = z
  .object({
    carbsGrams: z.number().nonnegative(),
    fatGrams: z.number().nonnegative(),
    kcal: z.number().nonnegative(),
    proteinGrams: z.number().nonnegative(),
  })
  .strict();

export const weeklyPlanDaySchema = z
  .object({
    date: localDateSchema,
    macros: z.array(
      z
        .object({
          personId: opaqueIdSchema,
          planned: macroTotalSchema,
          target: recipeNutritionSchema,
        })
        .strict(),
    ),
    slots: z
      .array(
        z
          .object({
            meal: weeklyPlanMealSchema.nullable(),
            mealType: mealTypeSchema,
            pinned: z.boolean().default(false),
          })
          .strict(),
      )
      .length(3),
  })
  .strict();

export const weeklyPlanGenerateRequestSchema = z
  .object({
    preservePins: z.boolean().default(true),
    version: z.number().int().positive().optional(),
  })
  .strict();

const weeklyPlanMutationBase = {
  date: localDateSchema,
  mealType: mealTypeSchema,
  version: z.number().int().positive(),
};

export const weeklyPlanMutationSchema = z.discriminatedUnion('action', [
  z
    .object({
      ...weeklyPlanMutationBase,
      action: z.literal('replace-meal'),
      recipeId: opaqueIdSchema,
    })
    .strict(),
  z
    .object({
      ...weeklyPlanMutationBase,
      action: z.literal('set-pin'),
      pinned: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...weeklyPlanMutationBase,
      action: z.literal('set-portion'),
      personId: opaqueIdSchema,
      servings: weeklyPlanMutationServingSchema,
    })
    .strict(),
]);

export const weeklyPlanSchema = z
  .object({
    approvedAt: z.string().datetime().nullable().default(null),
    days: z.array(weeklyPlanDaySchema).length(7),
    diagnostics: z.array(weeklyPlanDiagnosticSchema),
    generatedAt: z.string().datetime(),
    id: opaqueIdSchema,
    seed: z.string().min(1),
    status: z.enum(['draft', 'approved']),
    version: z.number().int().positive(),
    weekStart: localDateSchema,
  })
  .strict();

export const weeklyPlanApprovalSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export const weeklyPlanHistorySchema = z
  .object({
    items: z.array(
      z
        .object({
          approvedAt: z.string().datetime(),
          weekStart: localDateSchema,
        })
        .strict(),
    ),
  })
  .strict();

export const weeklyPlanRevisionRequestSchema = z
  .object({
    instruction: z.string().trim().min(1).max(500),
    version: z.number().int().positive(),
  })
  .strict();

export const weeklyPlanRevisionIntentSchema = z
  .object({
    confidence: z.enum(['high', 'low']),
    operations: z
      .array(
        z.discriminatedUnion('type', [
          z
            .object({
              candidateRecipeIds: z.array(opaqueIdSchema).min(1).max(50),
              date: localDateSchema,
              mealType: mealTypeSchema,
              type: z.literal('replace-slot'),
            })
            .strict(),
          z
            .object({
              maximumOccurrences: z.number().int().min(0).max(20),
              recipeIds: z.array(opaqueIdSchema).min(1).max(50),
              type: z.literal('limit-recipes'),
            })
            .strict(),
          z
            .object({
              candidateRecipeIds: z.array(opaqueIdSchema).min(1).max(50),
              mealType: mealTypeSchema,
              type: z.literal('restrict-meal-type'),
            })
            .strict(),
          z
            .object({
              date: localDateSchema,
              mealType: mealTypeSchema,
              personId: opaqueIdSchema,
              servings: weeklyPlanMutationServingSchema,
              type: z.literal('set-portion'),
            })
            .strict(),
        ]),
      )
      .max(4),
    schemaVersion: z.literal(2),
    summary: z.string().trim().min(1).max(240),
  })
  .strict()
  .superRefine((intent, context) => {
    if (intent.confidence === 'high' && intent.operations.length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'A high-confidence intent must contain an operation.',
        path: ['operations'],
      });
    }
  });

export const weeklyPlanRevisionResponseSchema = z
  .object({
    changes: z.array(z.string().trim().min(1).max(240)).max(21),
    plan: weeklyPlanSchema,
    summary: z.string().trim().min(1).max(240),
  })
  .strict();

export const weeklyPlanRevisionIntentJsonSchema = {
  additionalProperties: false,
  properties: {
    confidence: { enum: ['high', 'low'], type: 'string' },
    operations: {
      items: {
        anyOf: [
          {
            additionalProperties: false,
            properties: {
              candidateRecipeIds: {
                items: { type: 'string' },
                maxItems: 50,
                minItems: 1,
                type: 'array',
              },
              date: { type: 'string' },
              mealType: {
                enum: ['breakfast', 'lunch', 'dinner'],
                type: 'string',
              },
              type: { const: 'replace-slot', type: 'string' },
            },
            required: ['type', 'date', 'mealType', 'candidateRecipeIds'],
            type: 'object',
          },
          {
            additionalProperties: false,
            properties: {
              maximumOccurrences: {
                maximum: 20,
                minimum: 0,
                type: 'integer',
              },
              recipeIds: {
                items: { type: 'string' },
                maxItems: 50,
                minItems: 1,
                type: 'array',
              },
              type: { const: 'limit-recipes', type: 'string' },
            },
            required: ['type', 'recipeIds', 'maximumOccurrences'],
            type: 'object',
          },
          {
            additionalProperties: false,
            properties: {
              candidateRecipeIds: {
                items: { type: 'string' },
                maxItems: 50,
                minItems: 1,
                type: 'array',
              },
              mealType: {
                enum: ['breakfast', 'lunch', 'dinner'],
                type: 'string',
              },
              type: { const: 'restrict-meal-type', type: 'string' },
            },
            required: ['type', 'mealType', 'candidateRecipeIds'],
            type: 'object',
          },
          {
            additionalProperties: false,
            properties: {
              date: { type: 'string' },
              mealType: {
                enum: ['breakfast', 'lunch', 'dinner'],
                type: 'string',
              },
              personId: { type: 'string' },
              servings: { enum: [0.5, 0.75, 1, 1.5, 2], type: 'number' },
              type: { const: 'set-portion', type: 'string' },
            },
            required: ['type', 'date', 'mealType', 'personId', 'servings'],
            type: 'object',
          },
        ],
      },
      maxItems: 4,
      type: 'array',
    },
    schemaVersion: { const: 2, type: 'integer' },
    summary: { maxLength: 240, minLength: 1, type: 'string' },
  },
  required: ['schemaVersion', 'confidence', 'summary', 'operations'],
  type: 'object',
} as const;

const groceryItemSchema = z
  .object({
    name: z.string().trim().min(1),
    quantity: z.number().positive(),
    reviewRequired: z.boolean(),
    unit: z.string().trim().min(1),
  })
  .strict();

const activeGroceryItemSchema = groceryItemSchema
  .extend({
    checked: z.boolean(),
    id: opaqueIdSchema,
    source: z.enum(['generated', 'user']),
  })
  .strict();

export const groceryListSchema = z.discriminatedUnion('kind', [
  z
    .object({
      items: z.array(groceryItemSchema),
      kind: z.literal('provisional'),
      planVersion: z.number().int().positive(),
      weekStart: localDateSchema,
    })
    .strict(),
  z
    .object({
      items: z.array(activeGroceryItemSchema),
      kind: z.literal('active'),
      planVersion: z.number().int().positive(),
      version: z.number().int().positive(),
      weekStart: localDateSchema,
    })
    .strict(),
]);

const groceryListMutationBase = {
  version: z.number().int().positive(),
};

export const groceryListMutationSchema = z.discriminatedUnion('action', [
  z
    .object({
      ...groceryListMutationBase,
      action: z.literal('add-item'),
      name: z.string().trim().min(1).max(200),
      quantity: z.number().positive(),
      unit: z.string().trim().min(1).max(50),
    })
    .strict(),
  z
    .object({
      ...groceryListMutationBase,
      action: z.literal('set-checked'),
      checked: z.boolean(),
      itemId: opaqueIdSchema,
    })
    .strict(),
  z
    .object({
      ...groceryListMutationBase,
      action: z.literal('update-item'),
      itemId: opaqueIdSchema,
      name: z.string().trim().min(1).max(200),
      quantity: z.number().positive(),
      unit: z.string().trim().min(1).max(50),
    })
    .strict(),
  z
    .object({
      ...groceryListMutationBase,
      action: z.literal('remove-item'),
      itemId: opaqueIdSchema,
    })
    .strict(),
]);

export const recipeSnapshotSchema = recipeInputSchema
  .extend({
    id: opaqueIdSchema,
    nutritionProvenance: recipeNutritionProvenanceSchema.nullable(),
  })
  .strict();

export const plannedMealSnapshotSchema = z
  .object({
    date: localDateSchema,
    mealType: mealTypeSchema,
    recipe: recipeSnapshotSchema,
  })
  .strict();

export type ApiError = z.infer<typeof apiErrorSchema>;
export type CognitoRuntimeConfig = z.infer<typeof cognitoRuntimeConfigSchema>;
export type GroceryList = z.infer<typeof groceryListSchema>;
export type GroceryListMutation = z.infer<typeof groceryListMutationSchema>;
export type HouseholdSettings = z.infer<typeof householdSettingsSchema>;
export type MacroTargets = z.infer<typeof macroTargetsSchema>;
export type MealType = z.infer<typeof mealTypeSchema>;
export type PersonSummary = z.infer<typeof personSummarySchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type RecipeSnapshot = z.infer<typeof recipeSnapshotSchema>;
export type RecipeImportDraft = z.infer<typeof recipeImportDraftSchema>;
export type RecipeImportPreview = z.infer<
  typeof recipeImportPreviewResponseSchema
>;
export type RecipeImportResponse = z.infer<typeof recipeImportResponseSchema>;
export type RecipeImportWarning = z.infer<typeof recipeImportWarningSchema>;
export type RecipeIngredient = z.infer<typeof recipeIngredientSchema>;
export type RecipeInput = z.infer<typeof recipeInputSchema>;
export type RecipeListMealTypeFilter = z.infer<
  typeof recipeListMealTypeFilterSchema
>;
export type RecipeListResponse = z.infer<typeof recipeListResponseSchema>;
export type RecipeListSort = z.infer<typeof recipeListSortSchema>;
export type RecipeMealTypeBulkUpdate = z.infer<
  typeof recipeMealTypeBulkUpdateSchema
>;
export type RecipeNutrition = z.infer<typeof recipeNutritionSchema>;
export type RecipeNutritionProvenance = z.infer<
  typeof recipeNutritionProvenanceSchema
>;
export type RecipePhotoContentType = z.infer<
  typeof recipePhotoContentTypeSchema
>;
export type RecipePhotoUploadRequest = z.infer<
  typeof recipePhotoUploadRequestSchema
>;
export type RecipePhotoUploadResponse = z.infer<
  typeof recipePhotoUploadResponseSchema
>;
export type RecipeSummary = z.infer<typeof recipeSummarySchema>;
export type RecipeSource = z.infer<typeof recipeSourceSchema>;
export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type WeeklyPlan = z.infer<typeof weeklyPlanSchema>;
export type WeeklyPlanApproval = z.infer<typeof weeklyPlanApprovalSchema>;
export type WeeklyPlanDay = z.infer<typeof weeklyPlanDaySchema>;
export type WeeklyPlanDiagnostic = z.infer<typeof weeklyPlanDiagnosticSchema>;
export type WeeklyPlanGenerateRequest = z.infer<
  typeof weeklyPlanGenerateRequestSchema
>;
export type WeeklyPlanHistory = z.infer<typeof weeklyPlanHistorySchema>;
export type WeeklyPlanMutation = z.infer<typeof weeklyPlanMutationSchema>;
export type WeeklyPlanRevisionIntent = z.infer<
  typeof weeklyPlanRevisionIntentSchema
>;
export type WeeklyPlanRevisionRequest = z.infer<
  typeof weeklyPlanRevisionRequestSchema
>;
export type WeeklyPlanRevisionResponse = z.infer<
  typeof weeklyPlanRevisionResponseSchema
>;
export type PlannedMealSnapshot = z.infer<typeof plannedMealSnapshotSchema>;
