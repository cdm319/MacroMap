import type { MealType, WeeklyPlanRevisionIntent } from '@macromap/contracts';
import {
  generateWeeklyPlan,
  setWeeklyPlanMealPinned,
  setWeeklyPlanMealPortion,
  type FixedPlanningSlot,
  type GeneratedWeeklyPlan,
  type PlanningRecipe,
  type WeeklyPlanningInput,
} from './planner.js';

export interface WeeklyPlanRevisionResult {
  readonly changes: ReadonlyArray<string>;
  readonly plan: GeneratedWeeklyPlan;
}

export function reviseWeeklyPlan(
  input: WeeklyPlanningInput,
  current: GeneratedWeeklyPlan,
  intent: WeeklyPlanRevisionIntent,
): WeeklyPlanRevisionResult {
  validateIntent(input, current, intent);

  let plan = current;
  const excludedRecipeIds = new Set<string>();
  const protectedSlots = new Set<string>();

  for (const operation of intent.operations) {
    if (operation.type === 'set-portion') {
      plan = setWeeklyPlanMealPortion(input, plan, operation);
      continue;
    }
    if (operation.type === 'replace-slot') {
      const slot = findSlot(plan, operation.date, operation.mealType);
      const candidates = operation.candidateRecipeIds.filter(
        (id) => id !== slot.meal?.recipeId,
      );
      if (candidates.length === 0) {
        throw new RangeError('That request did not identify an alternative.');
      }
      plan = replanSlots(input, plan, [slotKey(operation)], {
        allowedRecipeIds: candidates,
      });
      plan = setWeeklyPlanMealPinned(plan, { ...operation, pinned: true });
      continue;
    }
    if (operation.type === 'restrict-meal-type') {
      const allowed = new Set(operation.candidateRecipeIds);
      const matching = planSlots(plan).filter(
        ({ mealType }) => mealType === operation.mealType,
      );
      const replacements = matching.filter(
        ({ meal }) => meal === null || !allowed.has(meal.recipeId),
      );
      if (replacements.some(({ pinned }) => pinned)) {
        throw new RangeError(
          'Pinned meals prevent MacroMap from applying that request.',
        );
      }
      if (replacements.length > 0) {
        plan = replanSlots(input, plan, replacements.map(slotKey), {
          allowedRecipeIds: operation.candidateRecipeIds,
        });
        for (const slot of replacements) {
          plan = setWeeklyPlanMealPinned(plan, { ...slot, pinned: true });
        }
      }
      for (const slot of matching) protectedSlots.add(slotKey(slot));
      continue;
    }

    for (const recipeId of operation.recipeIds) {
      excludedRecipeIds.add(recipeId);
    }
    const matching = plan.days.flatMap((day) =>
      day.slots.flatMap((slot) =>
        slot.meal !== null && operation.recipeIds.includes(slot.meal.recipeId)
          ? [{ date: day.date, ...slot }]
          : [],
      ),
    );
    const excess = matching.length - operation.maximumOccurrences;
    if (excess <= 0) continue;

    const editable = matching.filter(({ pinned }) => !pinned);
    const replacements = editable.slice(-excess).map(slotKey);
    if (replacements.length !== excess) {
      throw new RangeError(
        'Pinned meals prevent MacroMap from applying that request.',
      );
    }
    for (const slot of matching) {
      if (!replacements.includes(slotKey(slot)))
        protectedSlots.add(slotKey(slot));
    }
    plan = replanSlots(input, plan, replacements, {
      excludedRecipeIds: operation.recipeIds,
    });
    for (const key of replacements) {
      const [date, mealType] = key.split(':') as [string, MealType];
      plan = setWeeklyPlanMealPinned(plan, { date, mealType, pinned: true });
    }
  }

  let changes = describeChanges(current, plan, input);
  if (changes.length > 0 && hasMacroShortfall(plan)) {
    const fixedSlots = planSlots(plan).filter(
      (slot) => slot.pinned || protectedSlots.has(slotKey(slot)),
    );
    plan = generateWeeklyPlan({
      ...input,
      excludedRecipeIds: [...excludedRecipeIds],
      fixedSlots,
      preferredSlots: planSlots(plan),
    });
    changes = describeChanges(current, plan, input);
  }

  return { changes, plan };
}

function replanSlots(
  input: WeeklyPlanningInput,
  plan: GeneratedWeeklyPlan,
  editableSlots: ReadonlyArray<string>,
  filter: {
    readonly allowedRecipeIds?: ReadonlyArray<string>;
    readonly excludedRecipeIds?: ReadonlyArray<string>;
  },
): GeneratedWeeklyPlan {
  const editable = new Set(editableSlots);
  const revised = generateWeeklyPlan({
    ...input,
    ...filter,
    fixedSlots: planSlots(plan).filter((slot) => !editable.has(slotKey(slot))),
  });
  if (
    editableSlots.some((key) => {
      const [date, mealType] = key.split(':') as [string, MealType];
      return findSlot(revised, date, mealType).meal === null;
    })
  ) {
    throw new RangeError('No saved recipe can satisfy that request.');
  }
  return revised;
}

function validateIntent(
  input: WeeklyPlanningInput,
  plan: GeneratedWeeklyPlan,
  intent: WeeklyPlanRevisionIntent,
): void {
  if (intent.confidence === 'low') {
    throw new RangeError(
      'MacroMap needs a more specific instruction before changing the draft.',
    );
  }
  if (intent.operations.length === 0) {
    throw new RangeError('That request did not identify a plan change.');
  }

  const recipes = new Map(input.recipes.map((recipe) => [recipe.id, recipe]));
  const people = new Set(input.people.map(({ id }) => id));
  const replacements = new Set<string>();
  const portions = new Set<string>();
  const limitedRecipes = new Set<string>();
  const restrictedMealTypes = new Set<MealType>();

  for (const operation of intent.operations) {
    if (operation.type === 'replace-slot') {
      findSlot(plan, operation.date, operation.mealType);
      const key = slotKey(operation);
      if (replacements.has(key)) {
        throw new RangeError('A meal can be replaced only once per request.');
      }
      replacements.add(key);
      validateCandidates(
        recipes,
        operation.mealType,
        operation.candidateRecipeIds,
      );
      continue;
    }

    if (operation.type === 'set-portion') {
      findSlot(plan, operation.date, operation.mealType);
      if (!people.has(operation.personId)) {
        throw new RangeError('The request referenced an unavailable profile.');
      }
      const key = `${slotKey(operation)}:${operation.personId}`;
      if (portions.has(key)) {
        throw new RangeError('A portion can be changed only once per request.');
      }
      portions.add(key);
      continue;
    }

    if (operation.type === 'restrict-meal-type') {
      if (restrictedMealTypes.has(operation.mealType)) {
        throw new RangeError('A meal type can be restricted only once.');
      }
      restrictedMealTypes.add(operation.mealType);
      validateCandidates(
        recipes,
        operation.mealType,
        operation.candidateRecipeIds,
      );
      continue;
    }

    for (const recipeId of operation.recipeIds) {
      if (recipes.has(recipeId) === false) {
        throw new RangeError('The request referenced an unavailable recipe.');
      }
      if (limitedRecipes.has(recipeId)) {
        throw new RangeError('Recipe limits cannot overlap.');
      }
      limitedRecipes.add(recipeId);
    }
  }

  for (const operation of intent.operations) {
    if (
      operation.type === 'replace-slot' &&
      (restrictedMealTypes.has(operation.mealType) ||
        operation.candidateRecipeIds.some((id) => limitedRecipes.has(id)))
    ) {
      throw new RangeError('The request contains conflicting operations.');
    }
    if (
      operation.type === 'restrict-meal-type' &&
      operation.candidateRecipeIds.some((id) => limitedRecipes.has(id))
    ) {
      throw new RangeError('A meal-type restriction conflicts with a limit.');
    }
  }
}

function validateCandidates(
  recipes: ReadonlyMap<string, PlanningRecipe>,
  mealType: MealType,
  recipeIds: ReadonlyArray<string>,
): void {
  if (
    recipeIds.some((id) => {
      const recipe = recipes.get(id);
      return recipe === undefined || !recipe.mealTypes.includes(mealType);
    })
  ) {
    throw new RangeError('The request referenced an unavailable recipe.');
  }
}

function planSlots(plan: GeneratedWeeklyPlan): FixedPlanningSlot[] {
  return plan.days.flatMap((day) =>
    day.slots.map((slot) => ({ date: day.date, ...slot })),
  );
}

function findSlot(plan: GeneratedWeeklyPlan, date: string, mealType: MealType) {
  const slot = plan.days
    .find((day) => day.date === date)
    ?.slots.find((candidate) => candidate.mealType === mealType);
  if (slot === undefined) throw new RangeError('Choose a meal in this draft.');
  return slot;
}

function slotKey(slot: { readonly date: string; readonly mealType: MealType }) {
  return `${slot.date}:${slot.mealType}`;
}

function hasMacroShortfall(plan: GeneratedWeeklyPlan): boolean {
  return plan.diagnostics.some(
    ({ code }) => code === 'DAILY_MACROS_OUTSIDE_TARGET',
  );
}

function describeChanges(
  before: GeneratedWeeklyPlan,
  after: GeneratedWeeklyPlan,
  input: WeeklyPlanningInput,
): string[] {
  const people = new Map(input.people.map((person) => [person.id, person]));
  return planSlots(after).flatMap((slot) => {
    const previous = findSlot(before, slot.date, slot.mealType);
    const label = `${dayName(slot.date)} ${slot.mealType}`;
    if (previous.meal?.recipeId !== slot.meal?.recipeId) {
      return [
        `${label}: ${previous.meal?.recipeTitle ?? 'empty'} → ${slot.meal?.recipeTitle ?? 'empty'}.`,
      ];
    }
    const changedPortions = slot.meal?.portions.flatMap((portion) => {
      const previousServing = previous.meal?.portions.find(
        ({ personId }) => personId === portion.personId,
      )?.servings;
      return previousServing === portion.servings
        ? []
        : [
            `${people.get(portion.personId)?.displayName ?? 'Profile'} ${previousServing} → ${portion.servings}`,
          ];
    });
    return changedPortions?.length
      ? [`${label} portions: ${changedPortions.join(', ')}.`]
      : [];
  });
}

function dayName(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
  }).format(new Date(`${date}T12:00:00Z`));
}
