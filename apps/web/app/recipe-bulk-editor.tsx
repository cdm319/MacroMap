'use client';

import type { MealType, RecipeMealTypeBulkUpdate } from '@macromap/contracts';
import { useState, type FormEvent } from 'react';

type Change = 'keep' | 'add' | 'remove';

const mealTypes: ReadonlyArray<{ label: string; value: MealType }> = [
  { label: 'Breakfast', value: 'breakfast' },
  { label: 'Lunch', value: 'lunch' },
  { label: 'Dinner', value: 'dinner' },
];

interface RecipeBulkEditorProps {
  readonly allShownSelected: boolean;
  readonly layout: 'list' | 'tiles';
  readonly onApply: (
    change: Pick<RecipeMealTypeBulkUpdate, 'add' | 'remove'>,
  ) => void;
  readonly onClearAll: () => void;
  readonly onLayoutChange: (layout: 'list' | 'tiles') => void;
  readonly onToggleAllShown: () => void;
  readonly saving: boolean;
  readonly selectedCount: number;
}

export function RecipeBulkEditor({
  allShownSelected,
  layout,
  onApply,
  onClearAll,
  onLayoutChange,
  onToggleAllShown,
  saving,
  selectedCount,
}: RecipeBulkEditorProps) {
  const [changes, setChanges] = useState<Record<MealType, Change>>({
    breakfast: 'keep',
    dinner: 'keep',
    lunch: 'keep',
  });
  const hasChanges = Object.values(changes).some((change) => change !== 'keep');

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onApply({
      add: mealTypes.flatMap(({ value }) =>
        changes[value] === 'add' ? [value] : [],
      ),
      remove: mealTypes.flatMap(({ value }) =>
        changes[value] === 'remove' ? [value] : [],
      ),
    });
  }

  return (
    <form className="recipe-bulk-editor" onSubmit={submit}>
      <div>
        <p className="card-label">Bulk edit meal types</p>
        <strong>{selectedCount} selected</strong>
        <button
          className="text-button"
          onClick={onToggleAllShown}
          type="button"
        >
          {allShownSelected ? 'Clear shown' : 'Select all shown'}
        </button>
        {selectedCount > 0 ? (
          <button className="text-button" onClick={onClearAll} type="button">
            Clear all
          </button>
        ) : null}
        <div
          aria-label="Recipe layout"
          className="bulk-layout-toggle"
          role="group"
        >
          {(['list', 'tiles'] as const).map((value) => (
            <button
              aria-pressed={layout === value}
              key={value}
              onClick={() => onLayoutChange(value)}
              type="button"
            >
              {value === 'list' ? 'List' : 'Tiles'}
            </button>
          ))}
        </div>
      </div>
      <div className="bulk-meal-type-fields">
        {mealTypes.map(({ label, value }) => (
          <label key={value}>
            <span>{label}</span>
            <select
              aria-label={`${label} bulk action`}
              onChange={(event) =>
                setChanges((current) => ({
                  ...current,
                  [value]: event.target.value as Change,
                }))
              }
              value={changes[value]}
            >
              <option value="keep">Leave unchanged</option>
              <option value="add">Add</option>
              <option value="remove">Remove</option>
            </select>
          </label>
        ))}
      </div>
      <button
        className="primary-button"
        disabled={saving || selectedCount === 0 || !hasChanges}
        type="submit"
      >
        {saving ? 'Updating…' : 'Apply changes'}
      </button>
    </form>
  );
}
