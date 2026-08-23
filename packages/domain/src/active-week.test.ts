import type { GroceryListMutation, RecipeSnapshot } from '@macromap/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyGroceryMutation,
  createActiveGroceryItems,
  createMealSnapshots,
  londonDate,
  reconcileActiveGroceryItems,
  reviseActiveWeek,
  unpinPlan,
  visibleGroceryItems,
  type StoredGroceryItem,
} from './active-week.js';
import type { GeneratedWeeklyPlan } from './planner.js';

const recipeId = '00000000-0000-4000-8000-000000000201';

describe('active week', () => {
  it('snapshots every planned meal and detaches it from the recipe library', () => {
    const recipe = recipeSnapshot();
    const snapshots = createMealSnapshots(plan(), [recipe]);

    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).toMatchObject({
      date: '2026-08-24',
      mealType: 'breakfast',
      recipe: { id: recipeId, title: 'Overnight oats' },
    });
    recipe.ingredients[0]!.name = 'changed later';
    expect(snapshots[0]!.recipe.ingredients[0]!.name).toBe('oats');
  });

  it('creates one consolidated active list from snapshot quantities', () => {
    const items = createActiveGroceryItems(
      plan(),
      createMealSnapshots(plan(), [recipeSnapshot()]),
      sequentialIds(),
    );

    expect(items).toEqual([
      {
        checked: false,
        generatedKey: '["oat","g"]',
        id: '00000000-0000-4000-8000-000000000501',
        name: 'oats',
        overridden: false,
        quantity: 200,
        removed: false,
        required: true,
        reviewRequired: false,
        source: 'generated',
        unit: 'g',
      },
    ]);
    expect(JSON.stringify(items)).not.toContain('\\u0000');
  });

  it('keeps user edits and generated-item tombstones explicit', () => {
    const original: StoredGroceryItem = {
      checked: false,
      generatedKey: '["oats","g"]',
      id: '00000000-0000-4000-8000-000000000501',
      name: 'oats',
      overridden: false,
      quantity: 200,
      removed: false,
      reviewRequired: false,
      source: 'generated',
      unit: 'g',
    };
    const checked = mutate([original], {
      action: 'set-checked',
      checked: true,
      itemId: original.id,
      version: 1,
    });
    const edited = mutate(checked, {
      action: 'update-item',
      itemId: original.id,
      name: 'jumbo oats',
      quantity: 250,
      unit: 'g',
      version: 2,
    });
    const removed = mutate(edited, {
      action: 'remove-item',
      itemId: original.id,
      version: 3,
    });

    expect(edited[0]).toMatchObject({
      checked: true,
      name: 'jumbo oats',
      overridden: true,
      quantity: 250,
    });
    expect(removed[0]).toMatchObject({ removed: true, source: 'generated' });
    expect(visibleGroceryItems(removed)).toEqual([]);
  });

  it('adds and removes user-owned grocery items', () => {
    const added = mutate([], {
      action: 'add-item',
      name: 'bananas',
      quantity: 6,
      unit: 'item',
      version: 1,
    });

    expect(added[0]).toMatchObject({
      name: 'bananas',
      source: 'user',
    });
    expect(
      mutate(added, {
        action: 'remove-item',
        itemId: added[0]!.id,
        version: 2,
      }),
    ).toEqual([]);
  });

  it('removes draft-only pins when a plan becomes active', () => {
    expect(
      unpinPlan(plan()).days.every((day) =>
        day.slots.every((slot) => !slot.pinned),
      ),
    ).toBe(true);
  });

  it('changes an active portion from snapshots without refreshing other recipes', () => {
    const original = plan();
    const current = {
      ...original,
      days: [
        {
          ...original.days[0]!,
          macros: [
            {
              personId: '00000000-0000-4000-8000-000000000101',
              planned: {
                carbsGrams: 120,
                fatGrams: 16,
                kcal: 760,
                proteinGrams: 26,
              },
              target: {
                carbsGrams: 200,
                fatGrams: 70,
                kcal: 2_000,
                proteinGrams: 180,
              },
            },
            {
              personId: '00000000-0000-4000-8000-000000000102',
              planned: {
                carbsGrams: 120,
                fatGrams: 16,
                kcal: 760,
                proteinGrams: 26,
              },
              target: {
                carbsGrams: 150,
                fatGrams: 55,
                kcal: 1_500,
                proteinGrams: 130,
              },
            },
          ],
        },
      ],
    };
    const snapshots = createMealSnapshots(current, [recipeSnapshot()]);

    const revised = reviseActiveWeek(
      current,
      snapshots,
      {
        action: 'set-portion',
        date: '2026-08-24',
        mealType: 'breakfast',
        personId: '00000000-0000-4000-8000-000000000102',
        servings: 0.5,
        version: 2,
      },
      null,
      [
        { displayName: 'Chris', id: '00000000-0000-4000-8000-000000000101' },
        { displayName: 'Alex', id: '00000000-0000-4000-8000-000000000102' },
      ],
    );

    expect(revised.snapshots).toEqual(snapshots);
    expect(revised.plan.days[0]!.slots[0]).toMatchObject({
      meal: { batchServings: 1.5 },
      pinned: false,
    });
    expect(revised.plan.days[0]!.macros[1]!.planned).toEqual({
      carbsGrams: 90,
      fatGrams: 12,
      kcal: 570,
      proteinGrams: 19.5,
    });
  });

  it('replaces only the selected active recipe snapshot', () => {
    const current = plan();
    const snapshots = createMealSnapshots(current, [recipeSnapshot()]);
    const replacement = {
      ...recipeSnapshot(),
      id: '00000000-0000-4000-8000-000000000202',
      mealTypes: ['lunch' as const],
      title: 'Fresh lunch',
    };

    const revised = reviseActiveWeek(
      current,
      snapshots,
      {
        action: 'replace-meal',
        date: '2026-08-24',
        mealType: 'lunch',
        recipeId: replacement.id,
        version: 2,
      },
      replacement,
      [],
    );

    expect(revised.plan.days[0]!.slots[0]!.meal?.recipeId).toBe(recipeId);
    expect(revised.plan.days[0]!.slots[1]!.meal?.recipeId).toBe(replacement.id);
    expect(revised.snapshots.map(({ recipe }) => recipe.title)).toEqual([
      'Overnight oats',
      'Fresh lunch',
    ]);
  });

  it('reconciles requirements while preserving shopping decisions', () => {
    const snapshots = createMealSnapshots(plan(), [recipeSnapshot()]);
    const current: StoredGroceryItem[] = [
      {
        checked: true,
        generatedKey: '["oat","g"]',
        id: '00000000-0000-4000-8000-000000000501',
        name: 'jumbo oats',
        overridden: true,
        quantity: 250,
        removed: false,
        reviewRequired: false,
        source: 'generated',
        unit: 'g',
      },
      {
        checked: false,
        generatedKey: '["milk","ml"]',
        id: '00000000-0000-4000-8000-000000000502',
        name: 'milk',
        overridden: false,
        quantity: 100,
        removed: true,
        reviewRequired: false,
        source: 'generated',
        unit: 'ml',
      },
      {
        checked: false,
        generatedKey: null,
        id: '00000000-0000-4000-8000-000000000503',
        name: 'bananas',
        overridden: true,
        quantity: 6,
        removed: false,
        reviewRequired: false,
        source: 'user',
        unit: 'item',
      },
    ];

    const reconciled = reconcileActiveGroceryItems(
      plan(),
      snapshots,
      current,
      sequentialIds(),
    );

    expect(reconciled).toEqual([
      expect.objectContaining({
        checked: true,
        id: current[0]!.id,
        name: 'jumbo oats',
        quantity: 250,
        required: true,
      }),
      expect.objectContaining({ id: current[1]!.id, required: false }),
      expect.objectContaining({ id: current[2]!.id, source: 'user' }),
    ]);
    expect(visibleGroceryItems(reconciled).map(({ name }) => name)).toEqual([
      'jumbo oats',
      'bananas',
    ]);
  });

  it('uses the Europe/London calendar date across clock changes', () => {
    expect(londonDate(new Date('2026-03-29T00:30:00Z'))).toBe('2026-03-29');
    expect(londonDate(new Date('2026-03-29T23:30:00Z'))).toBe('2026-03-30');
  });
});

function mutate(
  items: ReadonlyArray<StoredGroceryItem>,
  mutation: GroceryListMutation,
): StoredGroceryItem[] {
  return applyGroceryMutation(items, mutation, sequentialIds());
}

function sequentialIds(): () => string {
  let value = 500;
  return () => `00000000-0000-4000-8000-${String(++value).padStart(12, '0')}`;
}

function recipeSnapshot(): RecipeSnapshot {
  return {
    description: '',
    id: recipeId,
    ingredients: [
      { name: 'oats', preparationNote: '', quantity: 100, unit: 'g' },
    ],
    instructions: [],
    mealTypes: ['breakfast'],
    nutrition: {
      carbsGrams: 60,
      fatGrams: 8,
      kcal: 380,
      proteinGrams: 13,
    },
    nutritionProvenance: {
      confidence: 'high',
      datasetVersion: '2021',
      matches: [
        {
          canonicalName: 'oats',
          cofidCode: '11-001',
          cofidName: 'Oats',
          grams: 100,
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
    title: 'Overnight oats',
  };
}

function plan(): GeneratedWeeklyPlan {
  const meal = {
    batchServings: 2,
    portions: [
      {
        personId: '00000000-0000-4000-8000-000000000101',
        servings: 1,
      },
      {
        personId: '00000000-0000-4000-8000-000000000102',
        servings: 1,
      },
    ],
    recipeId,
    recipeTitle: 'Overnight oats',
  };
  return {
    days: [
      {
        date: '2026-08-24',
        macros: [],
        slots: [
          { meal, mealType: 'breakfast', pinned: true },
          { meal, mealType: 'lunch', pinned: false },
          { meal: null, mealType: 'dinner', pinned: false },
        ],
      },
    ],
    diagnostics: [],
    seed: '2026-08-24',
    weekStart: '2026-08-24',
  };
}
