import type { GeneratedWeeklyPlan } from './planner.js';
import {
  measureIngredientWeight,
  normaliseIngredientName,
} from './nutrition.js';

export interface GroceryNutritionMatch {
  readonly grams: number;
  readonly id: string;
  readonly matchConfidence: 'high' | 'low' | 'medium';
  readonly name: string;
  readonly reviewRequired: boolean;
}

export interface GroceryRecipe {
  readonly id: string;
  readonly ingredients: ReadonlyArray<{
    readonly name: string;
    readonly nutritionMatch: GroceryNutritionMatch | null;
    readonly quantity: number;
    readonly unit: string;
  }>;
  readonly servingCount: number;
}

export interface GeneratedGroceryItem {
  readonly name: string;
  readonly quantity: number;
  readonly reviewRequired: boolean;
  readonly unit: string;
}

export function groceryItemKey(name: string, unit: string): string {
  return pairKey(
    normaliseIngredientName(name) || normalise(name),
    normalise(unit),
  );
}

interface GroceryTotal {
  name: string;
  quantity: number;
  readonly identity: string;
  reviewRequired: boolean;
  readonly unit: string;
}

const unitConversions = new Map<string, { factor: number; unit: string }>([
  ['g', { factor: 1, unit: 'g' }],
  ['gram', { factor: 1, unit: 'g' }],
  ['grams', { factor: 1, unit: 'g' }],
  ['kg', { factor: 1_000, unit: 'g' }],
  ['kilogram', { factor: 1_000, unit: 'g' }],
  ['kilograms', { factor: 1_000, unit: 'g' }],
  ['lb', { factor: 453.59237, unit: 'g' }],
  ['lbs', { factor: 453.59237, unit: 'g' }],
  ['pound', { factor: 453.59237, unit: 'g' }],
  ['pounds', { factor: 453.59237, unit: 'g' }],
  ['oz', { factor: 28.349523125, unit: 'g' }],
  ['ounce', { factor: 28.349523125, unit: 'g' }],
  ['ounces', { factor: 28.349523125, unit: 'g' }],
  ['ml', { factor: 1, unit: 'ml' }],
  ['millilitre', { factor: 1, unit: 'ml' }],
  ['millilitres', { factor: 1, unit: 'ml' }],
  ['milliliter', { factor: 1, unit: 'ml' }],
  ['milliliters', { factor: 1, unit: 'ml' }],
  ['l', { factor: 1_000, unit: 'ml' }],
  ['litre', { factor: 1_000, unit: 'ml' }],
  ['litres', { factor: 1_000, unit: 'ml' }],
  ['liter', { factor: 1_000, unit: 'ml' }],
  ['liters', { factor: 1_000, unit: 'ml' }],
  ['cup', { factor: 240, unit: 'ml' }],
  ['cups', { factor: 240, unit: 'ml' }],
  ['tbsp', { factor: 15, unit: 'ml' }],
  ['tablespoon', { factor: 15, unit: 'ml' }],
  ['tablespoons', { factor: 15, unit: 'ml' }],
  ['tsp', { factor: 5, unit: 'ml' }],
  ['teaspoon', { factor: 5, unit: 'ml' }],
  ['teaspoons', { factor: 5, unit: 'ml' }],
]);

const unitAliases: Readonly<Record<string, string>> = {
  bottles: 'bottle',
  bunches: 'bunch',
  cans: 'can',
  cloves: 'clove',
  handfuls: 'handful',
  items: 'item',
  pack: 'packet',
  packets: 'packet',
  packs: 'packet',
  piece: 'item',
  pieces: 'item',
  pinches: 'pinch',
  scoops: 'scoop',
  slices: 'slice',
  sprigs: 'sprig',
  tin: 'can',
  tins: 'can',
  unit: 'item',
  units: 'item',
  whole: 'item',
};

const liquidIngredientPatterns = [
  /\b(?:milk|oat drink|coconut drink)\b/u,
  /\b(?:olive|groundnut|rapeseed|sesame|sunflower|vegetable) oil\b/u,
  /\b(?:honey|syrup)\b/u,
  /\b(?:sauce|vinegar)\b/u,
  /\b(?:juice|mirin|water|wine)\b/u,
  /\b(?:double|single|low fat) cream\b/u,
  /\bgravy\b/u,
  /\bstock\b/u,
];

export function generateGroceryItems(
  plan: GeneratedWeeklyPlan,
  recipes: ReadonlyArray<GroceryRecipe>,
): GeneratedGroceryItem[] {
  const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const totals = new Map<string, GroceryTotal>();

  for (const meal of plan.days.flatMap(({ slots }) =>
    slots.flatMap(({ meal }) => (meal === null ? [] : [meal])),
  )) {
    const recipe = recipesById.get(meal.recipeId);
    if (recipe === undefined || recipe.servingCount <= 0) {
      throw new RangeError(
        `Recipe data is unavailable for ${meal.recipeTitle}.`,
      );
    }
    const scale = meal.batchServings / recipe.servingCount;
    for (const ingredient of recipe.ingredients) {
      const match = ingredient.nutritionMatch;
      const matchedIdentity = match?.matchConfidence === 'low' ? null : match;
      const identity =
        matchedIdentity?.id ?? normaliseIngredientName(ingredient.name);
      const measurement = groceryMeasurement(ingredient);
      const key = pairKey(identity, measurement.unit);
      const quantity = measurement.quantity * scale;
      const name = groceryName(ingredient.name, matchedIdentity);
      const current = totals.get(key);
      if (current === undefined) {
        totals.set(key, {
          identity,
          name,
          quantity,
          reviewRequired: measurement.reviewRequired,
          unit: measurement.unit,
        });
      } else {
        current.quantity += quantity;
        current.reviewRequired ||= measurement.reviewRequired;
      }
    }
  }

  const consolidated = new Map<string, GroceryTotal>();
  for (const total of totals.values()) {
    const identity =
      normaliseIngredientName(total.name) || normalise(total.name);
    const key = pairKey(identity, total.unit);
    const current = consolidated.get(key);
    if (current === undefined) {
      consolidated.set(key, { ...total, identity });
    } else {
      current.quantity += total.quantity;
      current.reviewRequired ||= total.reviewRequired;
    }
  }

  const unitsByIngredient = new Map<string, Set<string>>();
  for (const total of consolidated.values()) {
    const units = unitsByIngredient.get(total.identity) ?? new Set<string>();
    units.add(total.unit);
    unitsByIngredient.set(total.identity, units);
  }

  return [...consolidated.values()]
    .map(({ identity, name, quantity, reviewRequired, unit }) => ({
      name,
      quantity: round(quantity),
      reviewRequired:
        reviewRequired || unitsByIngredient.get(identity)!.size > 1,
      unit,
    }))
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, 'en-GB', { sensitivity: 'base' }) ||
        left.unit.localeCompare(right.unit, 'en-GB'),
    );
}

function groceryMeasurement(ingredient: GroceryRecipe['ingredients'][number]): {
  quantity: number;
  reviewRequired: boolean;
  unit: string;
} {
  if (isStockCube(ingredient)) return rawMeasurement(ingredient);

  const weight =
    ingredient.nutritionMatch ?? measureIngredientWeight(ingredient);
  if (weight !== null) {
    const density = liquidDensity(ingredient.name);
    return {
      quantity: density === null ? weight.grams : weight.grams / density,
      reviewRequired: weight.reviewRequired,
      unit: density === null ? 'g' : 'ml',
    };
  }
  return { ...rawMeasurement(ingredient), reviewRequired: true };
}

function liquidDensity(name: string): number | null {
  const normalised = normaliseIngredientName(name);
  if (normalised === 'coconut oil') return null;
  if (!liquidIngredientPatterns.some((pattern) => pattern.test(normalised))) {
    return null;
  }
  const measured = measureIngredientWeight({ name, quantity: 1, unit: 'ml' });
  return measured === null ? null : measured.grams;
}

function isStockCube(
  ingredient: GroceryRecipe['ingredients'][number],
): boolean {
  const unit = normaliseUnit(ingredient.unit).unit;
  return (
    /\bstock cube\b/u.test(normaliseIngredientName(ingredient.name)) &&
    unit !== 'g' &&
    unit !== 'ml'
  );
}

function pairKey(left: string, right: string): string {
  return JSON.stringify([left, right]);
}

function rawMeasurement(
  ingredient: Pick<GroceryRecipe['ingredients'][number], 'quantity' | 'unit'>,
): { quantity: number; reviewRequired: boolean; unit: string } {
  const conversion = normaliseUnit(ingredient.unit);
  return {
    quantity: ingredient.quantity * conversion.factor,
    reviewRequired: false,
    unit: conversion.unit,
  };
}

function normalise(value: string): string {
  return value.trim().toLocaleLowerCase('en-GB').replace(/\s+/gu, ' ');
}

function groceryName(
  source: string,
  match: GroceryNutritionMatch | null,
): string {
  const sourceName = normalise(source);
  if (match === null) return sourceName;

  const sourceWords = new Map(
    sourceName
      .split(' ')
      .map((word) => [normaliseIngredientName(word), word] as const),
  );
  return match.name
    .split(' ')
    .map((word) => sourceWords.get(word) ?? word)
    .join(' ');
}

function normaliseUnit(value: string): { factor: number; unit: string } {
  const unit = normalise(value);
  return (
    unitConversions.get(unit) ?? {
      factor: 1,
      unit: unitAliases[unit] ?? unit,
    }
  );
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}
