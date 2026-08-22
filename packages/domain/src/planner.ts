import type { MealType, RecipeNutrition } from '@macromap/contracts';

const daysPerWeek = 7;
const mealTypes: readonly MealType[] = ['breakfast', 'lunch', 'dinner'];
const mealShares: Record<MealType, number> = {
  breakfast: 0.25,
  lunch: 0.3,
  dinner: 0.45,
};
const variationTargets: Record<
  MealType,
  { readonly minimumDistinct: number; readonly maximumUses: number }
> = {
  breakfast: { minimumDistinct: 3, maximumUses: 3 },
  lunch: { minimumDistinct: 4, maximumUses: 2 },
  dinner: { minimumDistinct: 5, maximumUses: 2 },
};
const servingOptions = [0.25, 0.5, 0.75, 1];
const beamWidth = 80;
const slotsPerWeek = daysPerWeek * mealTypes.length;

export interface PlanningPerson {
  readonly displayName: string;
  readonly id: string;
  readonly macroTargets: RecipeNutrition;
}

export interface PlanningRecipe {
  readonly id: string;
  readonly ingredients: ReadonlyArray<string>;
  readonly mealTypes: ReadonlyArray<MealType>;
  readonly nutrition: RecipeNutrition;
  readonly nutritionConfidence: 'confirmed' | 'high' | 'medium' | 'low';
  readonly tags: {
    readonly cuisines: ReadonlyArray<string>;
    readonly flavours: ReadonlyArray<string>;
    readonly proteins: ReadonlyArray<string>;
  };
  readonly title: string;
}

export interface PlannedPortion {
  readonly personId: string;
  readonly servings: number;
}

export interface PlannedMeal {
  readonly batchServings: number;
  readonly portions: ReadonlyArray<PlannedPortion>;
  readonly recipeId: string;
  readonly recipeTitle: string;
}

export interface PlannedDay {
  readonly date: string;
  readonly macros: ReadonlyArray<{
    readonly personId: string;
    readonly planned: RecipeNutrition;
    readonly target: RecipeNutrition;
  }>;
  readonly slots: ReadonlyArray<{
    readonly meal: PlannedMeal | null;
    readonly mealType: MealType;
    readonly pinned: boolean;
  }>;
}

export type PlanningDiagnosticCode =
  | 'BREAKFAST_REPEATED'
  | 'BREAKFAST_VARIETY_LOW'
  | 'DAILY_MACROS_OUTSIDE_TARGET'
  | 'DINNER_REPEATED'
  | 'DINNER_VARIETY_LOW'
  | 'LUNCH_REPEATED'
  | 'LUNCH_VARIETY_LOW'
  | 'LOW_CONFIDENCE_NUTRITION'
  | 'MEAL_TYPE_UNAVAILABLE'
  | 'SAME_DAY_REPEATED';

export interface PlanningDiagnostic {
  readonly code: PlanningDiagnosticCode;
  readonly message: string;
}

const variationDiagnosticCodes: Record<
  MealType,
  {
    readonly repeated: PlanningDiagnosticCode;
    readonly variety: PlanningDiagnosticCode;
  }
> = {
  breakfast: {
    repeated: 'BREAKFAST_REPEATED',
    variety: 'BREAKFAST_VARIETY_LOW',
  },
  lunch: { repeated: 'LUNCH_REPEATED', variety: 'LUNCH_VARIETY_LOW' },
  dinner: { repeated: 'DINNER_REPEATED', variety: 'DINNER_VARIETY_LOW' },
};

export interface GeneratedWeeklyPlan {
  readonly days: ReadonlyArray<PlannedDay>;
  readonly diagnostics: ReadonlyArray<PlanningDiagnostic>;
  readonly seed: string;
  readonly weekStart: string;
}

export interface WeeklyPlanningInput {
  readonly fixedSlots?: ReadonlyArray<FixedPlanningSlot>;
  readonly people: ReadonlyArray<PlanningPerson>;
  readonly recentDinnerRecipeIds: ReadonlyArray<string>;
  readonly recipes: ReadonlyArray<PlanningRecipe>;
  readonly snackReserve: number;
  readonly weekStart: string;
}

export interface FixedPlanningSlot {
  readonly date: string;
  readonly meal: PlannedMeal | null;
  readonly mealType: MealType;
  readonly pinned: boolean;
}

interface Candidate {
  readonly ingredientKeys: ReadonlyArray<string>;
  readonly meal: PlannedMeal;
  readonly recipe: PlanningRecipe;
  readonly tagKeys: {
    readonly cuisines: NormalisedValues;
    readonly flavours: NormalisedValues;
    readonly proteins: NormalisedValues;
  };
}

interface NormalisedValues {
  readonly all: ReadonlyArray<string>;
  readonly unique: ReadonlySet<string>;
}

interface MacroScore {
  readonly guardrail: number;
  readonly preference: number;
}

interface PlanState {
  readonly meals: ReadonlyArray<Candidate | null | undefined>;
}

interface FixedPlan {
  readonly meals: ReadonlyArray<Candidate | null | undefined>;
  readonly pinnedSlots: ReadonlySet<number>;
}

export function generateWeeklyPlan(
  input: WeeklyPlanningInput,
): GeneratedWeeklyPlan {
  validateInput(input);

  const candidates = new Map(
    mealTypes.map((mealType) => [mealType, createCandidates(input, mealType)]),
  );
  const fixed = fixedPlan(input, candidates);
  const variedPlan = search(input, candidates, fixed.meals, true);
  const winner =
    scoreState(variedPlan, input)[0] === 0
      ? variedPlan
      : betterMacroPlan(
          variedPlan,
          search(input, candidates, fixed.meals, false),
          input,
        );

  const days = buildDays(winner, input, fixed.pinnedSlots);
  return {
    days,
    diagnostics: buildDiagnostics(days, winner, input),
    seed: input.weekStart,
    weekStart: input.weekStart,
  };
}

export function replaceWeeklyPlanMeal(
  input: WeeklyPlanningInput,
  plan: GeneratedWeeklyPlan,
  replacement: {
    readonly date: string;
    readonly mealType: MealType;
    readonly recipeId: string;
  },
): GeneratedWeeklyPlan {
  const candidate = createCandidates(input, replacement.mealType).find(
    ({ recipe }) => recipe.id === replacement.recipeId,
  );
  if (candidate === undefined) {
    throw new RangeError('Choose a planning-ready recipe for this meal.');
  }

  let replaced = false;
  const fixedSlots = plan.days.flatMap((day) =>
    day.slots.map((slot) => {
      const isReplacement =
        day.date === replacement.date && slot.mealType === replacement.mealType;
      if (isReplacement) replaced = true;
      return {
        date: day.date,
        meal: isReplacement ? candidate.meal : slot.meal,
        mealType: slot.mealType,
        pinned: isReplacement || slot.pinned,
      };
    }),
  );
  if (!replaced) throw new RangeError('Choose a meal in this weekly draft.');

  return generateWeeklyPlan({ ...input, fixedSlots });
}

export function setWeeklyPlanMealPinned(
  plan: GeneratedWeeklyPlan,
  change: {
    readonly date: string;
    readonly mealType: MealType;
    readonly pinned: boolean;
  },
): GeneratedWeeklyPlan {
  let changed = false;
  const days = plan.days.map((day) => ({
    ...day,
    slots: day.slots.map((slot) => {
      if (day.date !== change.date || slot.mealType !== change.mealType) {
        return { ...slot, pinned: slot.pinned ?? false };
      }
      if (slot.meal === null) {
        throw new RangeError('An empty meal slot cannot be pinned.');
      }
      changed = true;
      return { ...slot, pinned: change.pinned };
    }),
  }));
  if (!changed) throw new RangeError('Choose a meal in this weekly draft.');
  return { ...plan, days };
}

function search(
  input: WeeklyPlanningInput,
  candidates: ReadonlyMap<MealType, ReadonlyArray<Candidate>>,
  fixedMeals: ReadonlyArray<Candidate | null | undefined>,
  enforceVariation: boolean,
): PlanState {
  let states: ReadonlyArray<PlanState> = [{ meals: fixedMeals }];

  for (let slotIndex = 0; slotIndex < slotsPerWeek; slotIndex += 1) {
    if (fixedMeals[slotIndex] !== undefined) continue;
    const mealType = mealTypes[slotIndex % mealTypes.length]!;
    const options = candidates.get(mealType)!;
    const expanded = states.flatMap((state) => {
      const mealOptions: ReadonlyArray<Candidate | null> =
        options.length === 0
          ? [null]
          : availableCandidates(
              state,
              options,
              mealType,
              slotIndex,
              enforceVariation,
            );
      return mealOptions.map((candidate) => {
        const proposed = setMeal(state, slotIndex, candidate);
        return {
          score: scoreState(proposed, input),
          state: proposed,
        };
      });
    });
    states = expanded
      .sort((left, right) => compareScores(left.score, right.score))
      .slice(0, beamWidth)
      .map(({ state }) => state);
  }

  return states[0] ?? { meals: fixedMeals };
}

function availableCandidates(
  state: PlanState,
  candidates: ReadonlyArray<Candidate>,
  mealType: MealType,
  slotIndex: number,
  enforceVariation: boolean,
): ReadonlyArray<Candidate> {
  if (!enforceVariation) return candidates;

  const counts = recipeCounts(state.meals, mealType);
  const remainingSlots = countUnfilledSlots(state.meals, mealType) - 1;
  const varied = candidates.filter((candidate) =>
    keepsVariationPossible(
      counts,
      candidate,
      mealType,
      candidates.length,
      remainingSlots,
    ),
  );
  const recipesUsedToday = new Set(
    state.meals
      .slice(
        Math.floor(slotIndex / mealTypes.length) * mealTypes.length,
        (Math.floor(slotIndex / mealTypes.length) + 1) * mealTypes.length,
      )
      .flatMap((meal) =>
        meal === null || meal === undefined ? [] : [meal.recipe.id],
      ),
  );
  const notUsedToday = (candidate: Candidate) =>
    !recipesUsedToday.has(candidate.recipe.id);
  const variedAndNewToday = varied.filter(notUsedToday);

  if (variedAndNewToday.length > 0) return variedAndNewToday;

  const newToday = candidates.filter(notUsedToday);
  if (newToday.length > 0) return newToday;
  return varied.length > 0 ? varied : candidates;
}

function keepsVariationPossible(
  counts: ReadonlyMap<string, number>,
  candidate: Candidate,
  mealType: MealType,
  candidateCount: number,
  remainingSlots: number,
): boolean {
  const previousUses = counts.get(candidate.recipe.id) ?? 0;
  const target = variationTargets[mealType];
  const maximumUses = Math.max(
    target.maximumUses,
    Math.ceil(daysPerWeek / candidateCount),
  );
  if (previousUses >= maximumUses) return false;

  const distinctAfterSelection = counts.size + (previousUses === 0 ? 1 : 0);
  const minimumDistinct = Math.min(target.minimumDistinct, candidateCount);
  return distinctAfterSelection + remainingSlots >= minimumDistinct;
}

function betterMacroPlan(
  variedPlan: PlanState,
  relaxedPlan: PlanState,
  input: WeeklyPlanningInput,
): PlanState {
  return scoreState(variedPlan, input)[0]! <= scoreState(relaxedPlan, input)[0]!
    ? variedPlan
    : relaxedPlan;
}

function fixedPlan(
  input: WeeklyPlanningInput,
  candidates: ReadonlyMap<MealType, ReadonlyArray<Candidate>>,
): FixedPlan {
  const meals = Array.from(
    { length: slotsPerWeek },
    (): Candidate | null | undefined => undefined,
  );
  const pinnedSlots = new Set<number>();
  for (const slot of input.fixedSlots ?? []) {
    const index = planSlotIndex(input.weekStart, slot.date, slot.mealType);
    if (meals[index] !== undefined) {
      throw new RangeError('A weekly plan slot can be fixed only once.');
    }
    if (slot.meal === null) {
      if (slot.pinned)
        throw new RangeError('An empty meal slot cannot be pinned.');
      meals[index] = null;
      continue;
    }
    const candidate = candidates
      .get(slot.mealType)
      ?.find(({ recipe }) => recipe.id === slot.meal?.recipeId);
    if (candidate === undefined) {
      throw new RangeError(
        'A fixed recipe is no longer planning-ready for this meal.',
      );
    }
    validateFixedMeal(slot.meal, input.people);
    meals[index] = {
      ...candidate,
      meal: { ...slot.meal, recipeTitle: candidate.recipe.title },
    };
    if (slot.pinned) pinnedSlots.add(index);
  }
  return { meals, pinnedSlots };
}

function planSlotIndex(
  weekStart: string,
  date: string,
  mealType: MealType,
): number {
  const dayIndex = Array.from({ length: daysPerWeek }, (_, index) =>
    addDays(weekStart, index),
  ).indexOf(date);
  if (dayIndex < 0) throw new RangeError('Choose a date in this weekly draft.');
  return dayIndex * mealTypes.length + mealTypes.indexOf(mealType);
}

function validateFixedMeal(
  meal: PlannedMeal,
  people: ReadonlyArray<PlanningPerson>,
): void {
  const portions = new Map(
    meal.portions.map(({ personId, servings }) => [personId, servings]),
  );
  const validPeople =
    portions.size === people.length &&
    people.every(({ id }) => portions.has(id)) &&
    meal.portions.every(({ servings }) => servingOptions.includes(servings));
  const batchServings = meal.portions.reduce(
    (total, portion) => total + portion.servings,
    0,
  );
  if (!validPeople || Math.abs(batchServings - meal.batchServings) > 0.001) {
    throw new RangeError('A fixed meal has invalid portions.');
  }
}

function validateInput(input: WeeklyPlanningInput): void {
  const weekStart = new Date(`${input.weekStart}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(input.weekStart) ||
    Number.isNaN(weekStart.valueOf()) ||
    weekStart.toISOString().slice(0, 10) !== input.weekStart ||
    weekStart.getUTCDay() !== 1
  ) {
    throw new RangeError('Week start must be a Monday in YYYY-MM-DD format.');
  }
  if (input.people.length === 0) {
    throw new RangeError('At least one planning profile is required.');
  }
  if (input.snackReserve < 0 || input.snackReserve >= 1) {
    throw new RangeError('Snack reserve must be at least 0 and less than 1.');
  }
}

function createCandidates(
  input: WeeklyPlanningInput,
  mealType: MealType,
): ReadonlyArray<Candidate> {
  return input.recipes
    .filter((recipe) => recipe.mealTypes.includes(mealType))
    .map((recipe) => {
      const portions = input.people.map((person) => ({
        personId: person.id,
        servings: chooseServingSize(
          recipe.nutrition,
          planningTarget(person.macroTargets, input.snackReserve),
          mealShares[mealType],
        ),
      }));
      return {
        ingredientKeys: [...new Set(recipe.ingredients.map(normalise))],
        meal: {
          batchServings: portions.reduce(
            (total, portion) => total + portion.servings,
            0,
          ),
          portions,
          recipeId: recipe.id,
          recipeTitle: recipe.title,
        },
        recipe,
        tagKeys: {
          cuisines: normaliseValues(recipe.tags.cuisines),
          flavours: normaliseValues(recipe.tags.flavours),
          proteins: normaliseValues(recipe.tags.proteins),
        },
      };
    })
    .sort(
      (left, right) =>
        stableHash(`${input.weekStart}:${left.recipe.id}`) -
        stableHash(`${input.weekStart}:${right.recipe.id}`),
    );
}

function chooseServingSize(
  nutrition: RecipeNutrition,
  dailyTarget: RecipeNutrition,
  mealShare: number,
): number {
  return [...servingOptions].sort((left, right) => {
    const leftScore = [
      ...portionMacroScore(nutrition, dailyTarget, mealShare, left),
      left,
    ];
    const rightScore = [
      ...portionMacroScore(nutrition, dailyTarget, mealShare, right),
      right,
    ];
    return compareScores(leftScore, rightScore);
  })[0]!;
}

function portionMacroScore(
  nutrition: RecipeNutrition,
  dailyTarget: RecipeNutrition,
  mealShare: number,
  servings: number,
): ReadonlyArray<number> {
  const target = scaleMacros(dailyTarget, mealShare);
  const actual = scaleMacros(nutrition, servings);
  const score = evaluateMacros(actual, target);
  return [score.guardrail, score.preference];
}

function setMeal(
  state: PlanState,
  slotIndex: number,
  meal: Candidate | null,
): PlanState {
  const meals = [...state.meals];
  meals[slotIndex] = meal;
  return { meals };
}

function scoreState(
  state: PlanState,
  input: WeeklyPlanningInput,
): ReadonlyArray<number> {
  const macroScore = planMacroScore(state.meals, input);
  const counts = {
    breakfast: recipeCounts(state.meals, 'breakfast'),
    dinner: recipeCounts(state.meals, 'dinner'),
    lunch: recipeCounts(state.meals, 'lunch'),
  };
  return [
    roundScore(macroScore.guardrail),
    sameDayRepetition(state.meals),
    repeatedUses(counts.dinner, 1),
    repeatedUses(counts.breakfast, variationTargets.breakfast.maximumUses) +
      repeatedUses(counts.lunch, variationTargets.lunch.maximumUses),
    flavourRepetition(state.meals),
    historyPenalty(state.meals, input.recentDinnerRecipeIds),
    roundScore(macroScore.preference),
    -ingredientReuse(state.meals),
    tieBreaker(state.meals),
  ];
}

function planMacroScore(
  meals: ReadonlyArray<Candidate | null | undefined>,
  input: WeeklyPlanningInput,
): MacroScore {
  let total: MacroScore = { guardrail: 0, preference: 0 };
  for (let dayIndex = 0; dayIndex < daysPerWeek; dayIndex += 1) {
    const dayMeals = meals.slice(
      dayIndex * mealTypes.length,
      (dayIndex + 1) * mealTypes.length,
    );
    const targetShare = dayMeals.reduce(
      (sum, meal, mealIndex) =>
        meal === undefined ? sum : sum + mealShares[mealTypes[mealIndex]!]!,
      0,
    );
    if (targetShare === 0) continue;
    for (const person of input.people) {
      const score = evaluateMacros(
        sumPersonMacros(dayMeals, person.id),
        scaleMacros(
          planningTarget(person.macroTargets, input.snackReserve),
          targetShare,
        ),
      );
      total = {
        guardrail: total.guardrail + score.guardrail,
        preference: total.preference + score.preference,
      };
    }
  }
  return total;
}

function repeatedUses(
  counts: ReadonlyMap<string, number>,
  allowed: number,
): number {
  return [...counts.values()].reduce(
    (total, count) => total + Math.max(0, count - allowed),
    0,
  );
}

function sameDayRepetition(
  meals: ReadonlyArray<Candidate | null | undefined>,
): number {
  let repetitions = 0;
  for (let dayIndex = 0; dayIndex < daysPerWeek; dayIndex += 1) {
    const ids = meals
      .slice(dayIndex * mealTypes.length, (dayIndex + 1) * mealTypes.length)
      .flatMap((meal) =>
        meal === null || meal === undefined ? [] : [meal.recipe.id],
      );
    repetitions += ids.length - new Set(ids).size;
  }
  return repetitions;
}

function flavourRepetition(
  meals: ReadonlyArray<Candidate | null | undefined>,
): number {
  let repetition = 0;
  for (let mealIndex = 0; mealIndex < mealTypes.length; mealIndex += 1) {
    let previous: Candidate | null = null;
    for (let dayIndex = 0; dayIndex < daysPerWeek; dayIndex += 1) {
      const meal = meals[dayIndex * mealTypes.length + mealIndex];
      if (meal === undefined) {
        previous = null;
      } else if (meal !== null) {
        if (previous !== null) repetition += mealSimilarity(previous, meal);
        previous = meal;
      }
    }
  }
  return repetition;
}

function historyPenalty(
  meals: ReadonlyArray<Candidate | null | undefined>,
  recentDinnerRecipeIds: ReadonlyArray<string>,
): number {
  const recent = new Set(recentDinnerRecipeIds);
  return meals.reduce(
    (total, meal, index) =>
      meal !== null &&
      meal !== undefined &&
      mealTypes[index % mealTypes.length] === 'dinner' &&
      recent.has(meal.recipe.id)
        ? total + 1
        : total,
    0,
  );
}

function ingredientReuse(
  meals: ReadonlyArray<Candidate | null | undefined>,
): number {
  const ingredients = meals.flatMap((meal) =>
    meal === null || meal === undefined ? [] : meal.ingredientKeys,
  );
  return ingredients.length - new Set(ingredients).size;
}

function tieBreaker(
  meals: ReadonlyArray<Candidate | null | undefined>,
): number {
  return meals.reduce(
    (total, meal, index) =>
      meal === null || meal === undefined
        ? total
        : total + stableHash(`${index}:${meal.recipe.id}`),
    0,
  );
}

function recipeCounts(
  meals: ReadonlyArray<Candidate | null | undefined>,
  mealType: MealType,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (
    let index = mealTypes.indexOf(mealType);
    index < meals.length;
    index += mealTypes.length
  ) {
    const meal = meals[index];
    if (meal !== null && meal !== undefined) {
      counts.set(meal.recipe.id, (counts.get(meal.recipe.id) ?? 0) + 1);
    }
  }
  return counts;
}

function countUnfilledSlots(
  meals: ReadonlyArray<Candidate | null | undefined>,
  mealType: MealType,
): number {
  let count = 0;
  for (
    let index = mealTypes.indexOf(mealType);
    index < meals.length;
    index += mealTypes.length
  ) {
    if (meals[index] === undefined) count += 1;
  }
  return count;
}

function evaluateMacros(
  actual: RecipeNutrition,
  target: RecipeNutrition,
): MacroScore {
  const kcal = safeRatio(actual.kcal, target.kcal);
  const protein = safeRatio(actual.proteinGrams, target.proteinGrams);
  const carbs = safeRatio(actual.carbsGrams, target.carbsGrams);
  const fat = safeRatio(actual.fatGrams, target.fatGrams);
  return {
    guardrail:
      outsideRange(kcal, 0.9, 1.1) +
      Math.max(0, 0.9 - protein) +
      outsideRange(carbs, 0.7, 1.1) +
      outsideRange(fat, 0.7, 1.1),
    preference: Math.abs(kcal - 1) + Math.max(0, 1 - protein),
  };
}

function outsideRange(ratio: number, minimum: number, maximum: number): number {
  return Math.max(0, minimum - ratio, ratio - maximum);
}

function safeRatio(actual: number, target: number): number {
  return target === 0 ? (actual === 0 ? 1 : actual + 1) : actual / target;
}

function buildDays(
  state: PlanState,
  input: WeeklyPlanningInput,
  pinnedSlots: ReadonlySet<number>,
): ReadonlyArray<PlannedDay> {
  return Array.from({ length: daysPerWeek }, (_, dayIndex) => {
    const dayMeals = state.meals.slice(
      dayIndex * mealTypes.length,
      (dayIndex + 1) * mealTypes.length,
    );
    return {
      date: addDays(input.weekStart, dayIndex),
      macros: input.people.map((person) => ({
        personId: person.id,
        planned: roundMacros(sumPersonMacros(dayMeals, person.id)),
        target: roundMacros(
          planningTarget(person.macroTargets, input.snackReserve),
        ),
      })),
      slots: mealTypes.map((mealType, mealIndex) => ({
        meal: dayMeals[mealIndex]?.meal ?? null,
        mealType,
        pinned: pinnedSlots.has(dayIndex * mealTypes.length + mealIndex),
      })),
    };
  });
}

function buildDiagnostics(
  days: ReadonlyArray<PlannedDay>,
  state: PlanState,
  input: WeeklyPlanningInput,
): ReadonlyArray<PlanningDiagnostic> {
  const diagnostics: PlanningDiagnostic[] = [];
  for (const mealType of mealTypes) {
    if (!input.recipes.some((recipe) => recipe.mealTypes.includes(mealType))) {
      diagnostics.push({
        code: 'MEAL_TYPE_UNAVAILABLE',
        message: `No planning-ready ${mealType} recipe is available, so those slots are empty.`,
      });
    }
  }

  const repeatedDates = days.flatMap((day) => {
    const recipeIds = day.slots.flatMap(({ meal }) =>
      meal === null ? [] : [meal.recipeId],
    );
    return new Set(recipeIds).size < recipeIds.length ? [day.date] : [];
  });
  if (repeatedDates.length > 0) {
    diagnostics.push({
      code: 'SAME_DAY_REPEATED',
      message: `The same recipe appears in multiple meal slots on ${repeatedDates.join(', ')}.`,
    });
  }

  for (const mealType of mealTypes) {
    addVariationDiagnostics(diagnostics, days, input, mealType);
  }

  for (const person of input.people) {
    const dates = days.flatMap((day) => {
      const macros = day.macros.find(({ personId }) => personId === person.id);
      return macros !== undefined &&
        evaluateMacros(macros.planned, macros.target).guardrail > 0
        ? [day.date]
        : [];
    });
    if (dates.length > 0) {
      diagnostics.push({
        code: 'DAILY_MACROS_OUTSIDE_TARGET',
        message: `${person.displayName} is outside the daily macro range on ${dates.join(', ')}.`,
      });
    }
  }

  const lowConfidenceRecipes = new Set(
    state.meals.flatMap((meal) =>
      meal?.recipe.nutritionConfidence === 'low' ? [meal.recipe.title] : [],
    ),
  );
  if (lowConfidenceRecipes.size > 0) {
    diagnostics.push({
      code: 'LOW_CONFIDENCE_NUTRITION',
      message: `Low-confidence nutrition was used for: ${[...lowConfidenceRecipes].join(', ')}.`,
    });
  }
  return diagnostics;
}

function addVariationDiagnostics(
  diagnostics: PlanningDiagnostic[],
  days: ReadonlyArray<PlannedDay>,
  input: WeeklyPlanningInput,
  mealType: MealType,
): void {
  const recipeIds = days
    .flatMap(({ slots }) => slots)
    .filter((slot) => slot.mealType === mealType)
    .flatMap(({ meal }) => (meal === null ? [] : [meal.recipeId]));
  const counts = countBy(recipeIds);
  const target = variationTargets[mealType];
  const codes = variationDiagnosticCodes[mealType];
  if (counts.size < Math.min(target.minimumDistinct, recipeIds.length)) {
    diagnostics.push({
      code: codes.variety,
      message: `The draft contains ${counts.size} distinct ${mealType} recipes; the target is ${target.minimumDistinct}.`,
    });
  }
  const repeated = [...counts.entries()].find(
    ([, count]) => count > target.maximumUses,
  );
  if (repeated !== undefined) {
    const recipe = input.recipes.find(({ id }) => id === repeated[0]);
    diagnostics.push({
      code: codes.repeated,
      message: `${recipe?.title ?? `A ${mealType}`} appears ${repeated[1]} times at ${mealType}; the normal maximum is ${target.maximumUses}.`,
    });
  }
}

function sumPersonMacros(
  meals: ReadonlyArray<Candidate | null | undefined>,
  personId: string,
): RecipeNutrition {
  return meals.reduce<RecipeNutrition>((total, candidate) => {
    if (candidate === null || candidate === undefined) return total;
    const servings = candidate.meal.portions.find(
      (portion) => portion.personId === personId,
    )?.servings;
    if (servings === undefined) return total;
    return addMacros(total, scaleMacros(candidate.recipe.nutrition, servings));
  }, emptyMacros());
}

function planningTarget(
  target: RecipeNutrition,
  snackReserve: number,
): RecipeNutrition {
  return { ...target, kcal: target.kcal * (1 - snackReserve) };
}

function emptyMacros(): RecipeNutrition {
  return { carbsGrams: 0, fatGrams: 0, kcal: 0, proteinGrams: 0 };
}

function addMacros(
  left: RecipeNutrition,
  right: RecipeNutrition,
): RecipeNutrition {
  return {
    carbsGrams: left.carbsGrams + right.carbsGrams,
    fatGrams: left.fatGrams + right.fatGrams,
    kcal: left.kcal + right.kcal,
    proteinGrams: left.proteinGrams + right.proteinGrams,
  };
}

function scaleMacros(macros: RecipeNutrition, factor: number): RecipeNutrition {
  return {
    carbsGrams: macros.carbsGrams * factor,
    fatGrams: macros.fatGrams * factor,
    kcal: macros.kcal * factor,
    proteinGrams: macros.proteinGrams * factor,
  };
}

function roundMacros(macros: RecipeNutrition): RecipeNutrition {
  return {
    carbsGrams: round(macros.carbsGrams),
    fatGrams: round(macros.fatGrams),
    kcal: round(macros.kcal),
    proteinGrams: round(macros.proteinGrams),
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function mealSimilarity(previous: Candidate, current: Candidate): number {
  return (
    overlap(previous.tagKeys.cuisines, current.tagKeys.cuisines) +
    overlap(previous.tagKeys.flavours, current.tagKeys.flavours) +
    overlap(previous.tagKeys.proteins, current.tagKeys.proteins)
  );
}

function overlap(left: NormalisedValues, right: NormalisedValues): number {
  return left.all.filter((value) => right.unique.has(value)).length;
}

function normaliseValues(values: ReadonlyArray<string>): NormalisedValues {
  const all = values.map(normalise);
  return { all, unique: new Set(all) };
}

function normalise(value: string): string {
  return value.trim().toLocaleLowerCase('en-GB');
}

function countBy(values: ReadonlyArray<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function compareScores(
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>,
): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function roundScore(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function stableHash(value: string): number {
  let hash = 2_166_136_261;
  for (const character of value) {
    hash ^= character.codePointAt(0)!;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
