import { randomUUID } from 'node:crypto';
import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import {
  opaqueIdSchema,
  recipeInputSchema,
  recipeListCursorSchema,
  recipeListQuerySchema,
  recipeListResponseSchema,
  recipeMealTypeBulkUpdateSchema,
  recipePhotoResponseSchema,
  recipePhotoUploadRequestSchema,
  recipePhotoUploadResponseSchema,
  recipeSchema,
  type RecipeListMealTypeFilter,
  type RecipeListSort,
} from '@macromap/contracts';
import {
  RecipeNotFoundError,
  type RecipePageCursor,
  type RecipeRepository,
  type StoredRecipe,
  type StoredRecipeSummary,
} from '@macromap/database';
import { databaseErrorResponse, errorResponse, jsonResponse } from './http.js';
import { prepareRecipeNutrition } from './nutrition.js';
import {
  InvalidRecipePhotoError,
  type RecipePhotoStore,
} from './recipe-photo-store.js';

export async function handleRecipeRequest(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  if (event.routeKey === 'GET /v1/recipes') {
    return listRecipes(repository, photos, event, subject, requestId);
  }
  if (event.routeKey === 'PATCH /v1/recipes/meal-types') {
    return updateMealTypes(repository, event, subject, requestId);
  }

  const recipeId = opaqueIdSchema.safeParse(event.pathParameters?.recipeId);
  if (!recipeId.success) {
    return errorResponse(
      400,
      'VALIDATION_FAILED',
      'The recipe id is invalid.',
      requestId,
    );
  }

  if (event.routeKey === 'GET /v1/recipes/{recipeId}') {
    return findRecipe(repository, photos, subject, recipeId.data, requestId);
  }
  if (event.routeKey === 'PUT /v1/recipes/{recipeId}') {
    return saveRecipe(
      repository,
      photos,
      event,
      subject,
      recipeId.data,
      requestId,
    );
  }
  if (event.routeKey === 'DELETE /v1/recipes/{recipeId}') {
    return archiveRecipe(repository, subject, recipeId.data, requestId);
  }
  if (event.routeKey === 'POST /v1/recipes/{recipeId}/photos') {
    return createPhotoUpload(
      repository,
      photos,
      event,
      subject,
      recipeId.data,
      requestId,
    );
  }
  if (event.routeKey === 'PUT /v1/recipes/{recipeId}/photos/{uploadId}') {
    return completePhotoUpload(
      repository,
      photos,
      event,
      subject,
      recipeId.data,
      requestId,
    );
  }
  if (event.routeKey === 'DELETE /v1/recipes/{recipeId}/photos') {
    return deletePhoto(repository, photos, subject, recipeId.data, requestId);
  }

  return errorResponse(404, 'NOT_FOUND', 'Endpoint not found.', requestId);
}

async function updateMealTypes(
  repository: RecipeRepository,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const change = recipeMealTypeBulkUpdateSchema.safeParse(readJson(event));
  if (!change.success) {
    return errorResponse(
      400,
      'VALIDATION_FAILED',
      'Choose recipes and at least one meal-type change.',
      requestId,
    );
  }

  try {
    const updated = await repository.updateMealTypes(
      subject,
      change.data.recipeIds,
      change.data.add,
      change.data.remove,
    );
    return updated === undefined
      ? accountNotBootstrapped(requestId)
      : { statusCode: 204 };
  } catch (error) {
    if (error instanceof RecipeNotFoundError) return recipeNotFound(requestId);
    return databaseErrorResponse(
      error,
      'recipe_meal_type_bulk_update_failed',
      requestId,
      'MacroMap could not update those recipes.',
    );
  }
}

async function listRecipes(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const query = recipeListQuerySchema.safeParse(
    event.queryStringParameters ?? {},
  );
  if (!query.success) {
    return errorResponse(
      400,
      'VALIDATION_FAILED',
      'The recipe list query is invalid.',
      requestId,
    );
  }

  let cursor: RecipePageCursor | undefined;
  try {
    cursor = decodeCursor(
      query.data.cursor,
      query.data.mealType,
      query.data.search,
      query.data.sort,
    );
  } catch {
    return errorResponse(
      400,
      'INVALID_CURSOR',
      'The recipe page cursor is invalid.',
      requestId,
    );
  }

  try {
    const page = await repository.list(subject, {
      ...(cursor === undefined ? {} : { cursor }),
      ...(query.data.mealType === undefined
        ? {}
        : { mealType: query.data.mealType }),
      ...(query.data.search === undefined ? {} : { search: query.data.search }),
      sort: query.data.sort,
    });
    if (page === undefined) return accountNotBootstrapped(requestId);
    const response = recipeListResponseSchema.safeParse({
      items: await Promise.all(
        page.items.map((recipe) => presentSummary(recipe, photos)),
      ),
      nextCursor:
        page.nextCursor === null
          ? null
          : encodeCursor(
              page.nextCursor,
              query.data.mealType,
              query.data.search,
            ),
    });
    if (response.success) return jsonResponse(200, response.data);
  } catch (error) {
    return databaseErrorResponse(
      error,
      'recipe_list_failed',
      requestId,
      'MacroMap could not load your recipes.',
    );
  }

  console.error(JSON.stringify({ event: 'invalid_recipe_list', requestId }));
  return internalError(requestId);
}

async function findRecipe(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const recipe = await repository.find(subject, recipeId);
    if (recipe === undefined) return recipeNotFound(requestId);
    const response = recipeSchema.safeParse(
      await presentRecipe(recipe, photos),
    );
    if (response.success) return jsonResponse(200, response.data);
  } catch (error) {
    return databaseErrorResponse(
      error,
      'recipe_load_failed',
      requestId,
      'MacroMap could not load that recipe.',
    );
  }

  console.error(
    JSON.stringify({ event: 'invalid_recipe_data', recipeId, requestId }),
  );
  return internalError(requestId);
}

async function saveRecipe(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  let body: unknown;
  try {
    body = JSON.parse(event.body ?? '');
  } catch {
    return invalidRecipe(requestId);
  }
  const input = recipeInputSchema.safeParse(body);
  if (!input.success) return invalidRecipe(requestId);
  const prepared = prepareRecipeNutrition(input.data);

  try {
    const recipe = await repository.save(
      subject,
      recipeId,
      prepared.recipe,
      prepared.nutritionProvenance,
    );
    if (recipe === undefined) return accountNotBootstrapped(requestId);
    const response = recipeSchema.safeParse(
      await presentRecipe(recipe, photos),
    );
    if (response.success) return jsonResponse(200, response.data);
  } catch (error) {
    if (error instanceof RecipeNotFoundError) return recipeNotFound(requestId);
    return databaseErrorResponse(
      error,
      'recipe_save_failed',
      requestId,
      'MacroMap could not save that recipe.',
    );
  }

  console.error(
    JSON.stringify({ event: 'invalid_saved_recipe', recipeId, requestId }),
  );
  return internalError(requestId);
}

async function createPhotoUpload(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const input = recipePhotoUploadRequestSchema.safeParse(readJson(event));
  if (!input.success) return invalidPhoto(requestId);

  try {
    if ((await repository.find(subject, recipeId)) === undefined) {
      return recipeNotFound(requestId);
    }
    const uploadId = randomUUID();
    const response = recipePhotoUploadResponseSchema.parse({
      uploadId,
      uploadUrl: await photos.createUpload(
        recipeId,
        uploadId,
        input.data.contentType,
      ),
    });
    return jsonResponse(201, response);
  } catch (error) {
    return photoStorageError(
      error,
      'recipe_photo_upload_create_failed',
      requestId,
    );
  }
}

async function completePhotoUpload(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  const uploadId = opaqueIdSchema.safeParse(event.pathParameters?.uploadId);
  if (!uploadId.success) return invalidPhoto(requestId);

  try {
    if ((await repository.find(subject, recipeId)) === undefined) {
      return recipeNotFound(requestId);
    }
    await photos.completeUpload(recipeId, uploadId.data);
    if (!(await repository.setPhoto(subject, recipeId, new Date()))) {
      return recipeNotFound(requestId);
    }
    return jsonResponse(
      200,
      recipePhotoResponseSchema.parse({
        photoUrl: await photos.viewUrl(recipeId),
      }),
    );
  } catch (error) {
    return photoStorageError(
      error,
      'recipe_photo_upload_complete_failed',
      requestId,
    );
  }
}

async function deletePhoto(
  repository: RecipeRepository,
  photos: RecipePhotoStore,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if ((await repository.find(subject, recipeId)) === undefined) {
      return recipeNotFound(requestId);
    }
    await photos.delete(recipeId);
    if (!(await repository.setPhoto(subject, recipeId, null))) {
      return recipeNotFound(requestId);
    }
    return { statusCode: 204 };
  } catch (error) {
    return photoStorageError(error, 'recipe_photo_delete_failed', requestId);
  }
}

async function archiveRecipe(
  repository: RecipeRepository,
  subject: string,
  recipeId: string,
  requestId: string,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const archived = await repository.archive(subject, recipeId);
    return archived ? { statusCode: 204 } : recipeNotFound(requestId);
  } catch (error) {
    return databaseErrorResponse(
      error,
      'recipe_archive_failed',
      requestId,
      'MacroMap could not archive that recipe.',
    );
  }
}

function decodeCursor(
  value: string | undefined,
  mealType: RecipeListMealTypeFilter | undefined,
  search: string | undefined,
  sort: RecipeListSort,
): RecipePageCursor | undefined {
  if (value === undefined) return undefined;
  const parsed = recipeListCursorSchema.parse(
    JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
  );
  if (
    parsed.mealType !== (mealType ?? null) ||
    parsed.search !== (search ?? null) ||
    parsed.sort !== sort
  ) {
    throw new Error('Recipe cursor does not match the current query.');
  }
  return parsed.sort === 'updated'
    ? {
        id: parsed.id,
        sort: parsed.sort,
        updatedAt: new Date(parsed.updatedAt),
      }
    : { id: parsed.id, sort: parsed.sort, titleKey: parsed.titleKey };
}

function encodeCursor(
  cursor: RecipePageCursor,
  mealType: RecipeListMealTypeFilter | undefined,
  search: string | undefined,
): string {
  const encoded = recipeListCursorSchema.parse(
    cursor.sort === 'updated'
      ? {
          id: cursor.id,
          mealType: mealType ?? null,
          search: search ?? null,
          sort: cursor.sort,
          updatedAt: cursor.updatedAt.toISOString(),
          version: 1,
        }
      : {
          id: cursor.id,
          mealType: mealType ?? null,
          search: search ?? null,
          sort: cursor.sort,
          titleKey: cursor.titleKey,
          version: 1,
        },
  );
  return Buffer.from(JSON.stringify(encoded)).toString('base64url');
}

async function presentRecipe(recipe: StoredRecipe, photos: RecipePhotoStore) {
  const { photoUpdatedAt, ...stored } = recipe;
  return {
    ...stored,
    photoUrl: photoUpdatedAt === null ? null : await photos.viewUrl(recipe.id),
  };
}

async function presentSummary(
  recipe: StoredRecipeSummary,
  photos: RecipePhotoStore,
) {
  const { photoUpdatedAt, ...stored } = recipe;
  return {
    ...stored,
    photoUrl: photoUpdatedAt === null ? null : await photos.viewUrl(recipe.id),
  };
}

function readJson(event: APIGatewayProxyEventV2WithJWTAuthorizer): unknown {
  try {
    return JSON.parse(event.body ?? '');
  } catch {
    return undefined;
  }
}

function invalidRecipe(requestId: string): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    400,
    'VALIDATION_FAILED',
    'Enter a recipe with a title, usable servings, and complete ingredients.',
    requestId,
  );
}

function invalidPhoto(requestId: string): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    400,
    'INVALID_RECIPE_PHOTO',
    'Choose a JPEG, PNG, or WebP image no larger than 5 MB.',
    requestId,
  );
}

function recipeNotFound(requestId: string): APIGatewayProxyStructuredResultV2 {
  return errorResponse(404, 'RECIPE_NOT_FOUND', 'Recipe not found.', requestId);
}

function accountNotBootstrapped(
  requestId: string,
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    403,
    'ACCOUNT_NOT_BOOTSTRAPPED',
    'This account has not been connected to MacroMap yet.',
    requestId,
  );
}

function internalError(requestId: string): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    500,
    'INTERNAL_ERROR',
    'MacroMap could not read that recipe.',
    requestId,
  );
}

function photoStorageError(
  error: unknown,
  event: string,
  requestId: string,
): APIGatewayProxyStructuredResultV2 {
  if (error instanceof InvalidRecipePhotoError) {
    return errorResponse(422, 'INVALID_RECIPE_PHOTO', error.message, requestId);
  }
  console.error(
    JSON.stringify({
      errorName: error instanceof Error ? error.name : 'UnknownError',
      event,
      requestId,
    }),
  );
  return errorResponse(
    503,
    'PHOTO_STORAGE_UNAVAILABLE',
    'Recipe photo storage is temporarily unavailable. Please try again.',
    requestId,
  );
}
