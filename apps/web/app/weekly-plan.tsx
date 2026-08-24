'use client';

import type {
  GroceryList,
  MealType,
  SessionResponse,
  WeeklyPlan,
  WeeklyPlanHistory,
} from '@macromap/contracts';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ApiConfig } from './api-client';
import { MealReplacementDialog } from './meal-replacement-dialog';
import {
  approveWeeklyPlan,
  generateWeeklyPlan,
  getGroceryList,
  getWeeklyPlan,
  getWeeklyPlanHistory,
  reviseWeeklyPlan,
  updateGroceryList,
  updateWeeklyPlan,
  type GroceryListChange,
  type WeeklyPlanChange,
} from './weekly-plan-api';

interface WeeklyPlanViewProps {
  readonly api: ApiConfig | undefined;
  readonly session: SessionResponse;
}

type PlanState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'empty' }
  | {
      readonly groceryError?: string;
      readonly groceryList: GroceryList | null;
      readonly kind: 'ready';
      readonly plan: WeeklyPlan;
    }
  | { readonly kind: 'error'; readonly message: string };

interface SelectedSlot {
  readonly currentRecipeId?: string;
  readonly date: string;
  readonly mealType: MealType;
}

const portionOptions = [0.5, 0.75, 1, 1.5, 2] as const;

export function WeeklyPlanView({ api, session }: WeeklyPlanViewProps) {
  const planningWeekStart = nextMonday();
  const [weekStart, setWeekStart] = useState(planningWeekStart);
  const [history, setHistory] = useState<WeeklyPlanHistory | null>(
    api === undefined ? { items: [] } : null,
  );
  const [state, setState] = useState<PlanState>(
    api === undefined ? { kind: 'empty' } : { kind: 'loading' },
  );
  const [generating, setGenerating] = useState(false);
  const [approving, setApproving] = useState(false);
  const [revising, setRevising] = useState(false);
  const [revisionText, setRevisionText] = useState('');
  const [revisionFeedback, setRevisionFeedback] = useState<{
    readonly changes: ReadonlyArray<string>;
    readonly summary: string;
  }>();
  const [updatingGrocery, setUpdatingGrocery] = useState(false);
  const [message, setMessage] = useState<string>();
  const [replacement, setReplacement] = useState<SelectedSlot>();
  const [updatingSlot, setUpdatingSlot] = useState<string>();
  const plan = state.kind === 'ready' ? state.plan : null;
  const hasPins =
    plan?.days.some((day) => day.slots.some((slot) => slot.pinned)) ?? false;

  const load = useCallback(async () => {
    if (api === undefined || history === null) return;
    setState(await loadPlanState(api, weekStart));
  }, [api, history, weekStart]);

  useEffect(() => {
    if (api === undefined) return;
    let active = true;
    void getWeeklyPlanHistory(api)
      .then((loaded) => {
        if (!active) return;
        setHistory(loaded);
        setWeekStart(defaultWeekStart(loaded, planningWeekStart));
      })
      .catch((error: unknown) => {
        if (!active) return;
        setHistory({ items: [] });
        setMessage(messageFrom(error));
      });
    return () => {
      active = false;
    };
  }, [api, planningWeekStart]);

  useEffect(() => {
    if (api === undefined || history === null) return;
    let active = true;
    void loadPlanState(api, weekStart).then((nextState) => {
      if (active) setState(nextState);
    });
    return () => {
      active = false;
    };
  }, [api, history, weekStart]);

  async function generate(startOver = false): Promise<void> {
    if (api === undefined) return;
    if (
      startOver &&
      !window.confirm('Remove every pin and generate a completely new draft?')
    ) {
      return;
    }
    setGenerating(true);
    setMessage(undefined);
    setRevisionFeedback(undefined);
    try {
      const updated = await generateWeeklyPlan(api, weekStart, {
        preservePins: !startOver,
        ...(plan === null ? {} : { version: plan.version }),
      });
      setState(await readyPlanState(api, weekStart, updated));
    } catch (error) {
      if (plan === null)
        setState({ kind: 'error', message: messageFrom(error) });
      else setMessage(messageFrom(error));
    } finally {
      setGenerating(false);
    }
  }

  async function mutatePlan(change: WeeklyPlanChange): Promise<void> {
    if (api === undefined || plan === null) return;
    const slotKey = `${change.date}:${change.mealType}`;
    setUpdatingSlot(slotKey);
    setMessage(undefined);
    setRevisionFeedback(undefined);
    try {
      const updated = await updateWeeklyPlan(
        api,
        weekStart,
        change,
        plan.version,
      );
      setState(await readyPlanState(api, weekStart, updated));
    } finally {
      setUpdatingSlot(undefined);
    }
  }

  async function approve(): Promise<void> {
    if (api === undefined || plan === null || plan.status !== 'draft') return;
    if (
      !window.confirm(
        'Approve this plan and make its grocery list active? Recipe details will be saved with the plan.',
      )
    ) {
      return;
    }
    setApproving(true);
    setMessage(undefined);
    setRevisionFeedback(undefined);
    try {
      const updated = await approveWeeklyPlan(api, weekStart, plan.version);
      setState(await readyPlanState(api, weekStart, updated));
      setHistory((current) => addHistoryWeek(current, updated));
    } catch (error) {
      setMessage(messageFrom(error));
    } finally {
      setApproving(false);
    }
  }

  async function revise(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (api === undefined || plan?.status !== 'draft') return;
    setRevising(true);
    setMessage(undefined);
    setRevisionFeedback(undefined);
    try {
      const revision = await reviseWeeklyPlan(
        api,
        weekStart,
        revisionText,
        plan.version,
      );
      setRevisionText('');
      setRevisionFeedback(revision);
      setState(await readyPlanState(api, weekStart, revision.plan));
    } catch (error) {
      setMessage(messageFrom(error));
    } finally {
      setRevising(false);
    }
  }

  async function mutateGrocery(change: GroceryListChange): Promise<void> {
    if (
      api === undefined ||
      state.kind !== 'ready' ||
      state.groceryList?.kind !== 'active'
    ) {
      return;
    }
    setUpdatingGrocery(true);
    setMessage(undefined);
    try {
      const groceryList = await updateGroceryList(
        api,
        weekStart,
        change,
        state.groceryList.version,
      );
      setState({ ...state, groceryList });
    } catch (error) {
      setMessage(messageFrom(error));
    } finally {
      setUpdatingGrocery(false);
    }
  }

  async function replaceMeal(recipeId: string): Promise<void> {
    if (replacement === undefined) return;
    await mutatePlan({
      action: 'replace-meal',
      date: replacement.date,
      mealType: replacement.mealType,
      recipeId,
    });
    setReplacement(undefined);
  }

  async function setPinned(
    date: string,
    mealType: MealType,
    pinned: boolean,
  ): Promise<void> {
    try {
      await mutatePlan({ action: 'set-pin', date, mealType, pinned });
    } catch (error) {
      setMessage(messageFrom(error));
    }
  }

  async function setPortion(
    date: string,
    mealType: MealType,
    personId: string,
    servings: number,
  ): Promise<void> {
    try {
      await mutatePlan({
        action: 'set-portion',
        date,
        mealType,
        personId,
        servings,
      });
    } catch (error) {
      setMessage(messageFrom(error));
    }
  }

  function retry(): void {
    setState({ kind: 'loading' });
    void load();
  }

  function chooseWeek(value: string): void {
    setMessage(undefined);
    setReplacement(undefined);
    setRevisionFeedback(undefined);
    setState({ kind: 'loading' });
    setWeekStart(value);
  }

  const weekOptions = availableWeeks(history, planningWeekStart);

  return (
    <section className="weekly-plan-page" aria-labelledby="weekly-plan-title">
      <header className="weekly-plan-heading">
        <div>
          <p className="eyebrow">{weekContext(weekStart)}</p>
          <h1 id="weekly-plan-title">Your weekly map</h1>
          <p>{weekLabel(weekStart)}</p>
        </div>
        <div className="plan-heading-tools">
          <label className="plan-week-picker">
            <span>View week</span>
            <select
              onChange={(event) => chooseWeek(event.currentTarget.value)}
              value={weekStart}
            >
              {weekOptions.map((value) => (
                <option key={value} value={value}>
                  {weekOptionLabel(value)}
                </option>
              ))}
            </select>
          </label>
          {api !== undefined && state.kind !== 'loading' ? (
            <div className="plan-heading-actions">
              {plan?.status === 'draft' && hasPins ? (
                <button
                  className="secondary-button"
                  disabled={
                    generating || revising || updatingSlot !== undefined
                  }
                  onClick={() => void generate(true)}
                >
                  Start over
                </button>
              ) : null}
              {plan?.status === 'approved' ? null : (
                <button
                  className="primary-button"
                  disabled={
                    generating || revising || updatingSlot !== undefined
                  }
                  onClick={() => void generate()}
                >
                  {generating
                    ? 'Planning…'
                    : plan === null
                      ? 'Generate draft'
                      : hasPins
                        ? 'Regenerate alternatives'
                        : 'Regenerate draft'}
                </button>
              )}
              {plan?.status === 'draft' ? (
                <button
                  className="primary-button"
                  disabled={
                    approving ||
                    generating ||
                    revising ||
                    updatingSlot !== undefined
                  }
                  onClick={() => void approve()}
                >
                  {approving ? 'Approving…' : 'Approve plan'}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </header>

      {state.kind === 'loading' ? (
        <div className="plan-state" aria-live="polite">
          <p>Loading your draft…</p>
        </div>
      ) : null}
      {state.kind === 'empty' ? (
        <div className="plan-state">
          <h2>No draft yet</h2>
          <p>
            {api === undefined
              ? 'Sign in through the deployed app to plan from your saved recipe library.'
              : 'Generate a first pass from your planning-ready recipes and macro targets.'}
          </p>
        </div>
      ) : null}
      {state.kind === 'error' ? (
        <div className="plan-state" role="alert">
          <h2>We couldn’t load this plan</h2>
          <p>{state.message}</p>
          <button className="secondary-button" onClick={retry}>
            Try again
          </button>
        </div>
      ) : null}
      {message === undefined ? null : (
        <p className="plan-action-error" role="alert">
          {message}
        </p>
      )}
      {plan?.status === 'draft' ? (
        <form
          className="plan-revision"
          onSubmit={(event) => void revise(event)}
        >
          <label htmlFor="plan-revision-text">Change this draft</label>
          <div>
            <textarea
              disabled={
                approving ||
                revising ||
                generating ||
                updatingSlot !== undefined
              }
              id="plan-revision-text"
              maxLength={500}
              onChange={(event) => setRevisionText(event.currentTarget.value)}
              placeholder="Less chicken this week, or replace Wednesday’s dinner with something summery…"
              required
              rows={2}
              value={revisionText}
            />
            <button
              className="primary-button"
              disabled={
                revising ||
                approving ||
                generating ||
                updatingSlot !== undefined ||
                revisionText.trim() === ''
              }
            >
              {revising ? 'Revising…' : 'Revise draft'}
            </button>
          </div>
          <small>
            MacroMap will preserve unaffected meals whenever the macro ranges
            allow.
          </small>
        </form>
      ) : null}
      {revisionFeedback === undefined ? null : (
        <aside className="plan-revision-result" aria-live="polite">
          <strong>{revisionFeedback.summary}</strong>
          {revisionFeedback.changes.length === 0 ? (
            <p>No meal or portion changes were needed.</p>
          ) : (
            <ul>
              {revisionFeedback.changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          )}
        </aside>
      )}
      {plan !== null ? (
        <Plan
          groceryError={state.kind === 'ready' ? state.groceryError : undefined}
          groceryList={state.kind === 'ready' ? state.groceryList : null}
          onPin={(date, mealType, pinned) =>
            void setPinned(date, mealType, pinned)
          }
          onPortion={(date, mealType, personId, servings) =>
            void setPortion(date, mealType, personId, servings)
          }
          onReplace={setReplacement}
          onGroceryChange={(change) => void mutateGrocery(change)}
          plan={plan}
          refreshGrocery={() => void load()}
          session={session}
          updatingSlot={updatingSlot}
          updatingGrocery={updatingGrocery}
        />
      ) : null}
      {api !== undefined && replacement !== undefined ? (
        <MealReplacementDialog
          api={api}
          currentRecipeId={replacement.currentRecipeId}
          mealType={replacement.mealType}
          onCancel={() => setReplacement(undefined)}
          onReplace={replaceMeal}
        />
      ) : null}
    </section>
  );
}

function Plan({
  groceryError,
  groceryList,
  onGroceryChange,
  onPin,
  onPortion,
  onReplace,
  plan,
  refreshGrocery,
  session,
  updatingSlot,
  updatingGrocery,
}: {
  readonly groceryError: string | undefined;
  readonly groceryList: GroceryList | null;
  readonly onGroceryChange: (change: GroceryListChange) => void;
  readonly onPin: (date: string, mealType: MealType, pinned: boolean) => void;
  readonly onPortion: (
    date: string,
    mealType: MealType,
    personId: string,
    servings: number,
  ) => void;
  readonly onReplace: (slot: SelectedSlot) => void;
  plan: WeeklyPlan;
  readonly refreshGrocery: () => void;
  session: SessionResponse;
  readonly updatingSlot: string | undefined;
  readonly updatingGrocery: boolean;
}) {
  const people = new Map(session.people.map((person) => [person.id, person]));
  const draft = plan.status === 'draft';
  const today = dateInLondon();
  const active = plan.status === 'approved' && plan.days.at(-1)!.date >= today;
  return (
    <>
      {plan.diagnostics.length > 0 ? (
        <aside className="plan-notes" aria-labelledby="plan-notes-title">
          <h2 id="plan-notes-title">{draft ? 'Draft notes' : 'Plan notes'}</h2>
          <ul>
            {plan.diagnostics.map((diagnostic, index) => (
              <li key={`${diagnostic.code}-${index}`}>{diagnostic.message}</li>
            ))}
          </ul>
        </aside>
      ) : (
        <p className="plan-ready-note">
          This {draft ? 'draft' : 'approved plan'} meets the core planning
          ranges.
        </p>
      )}
      <div className="weekly-timetable">
        {plan.days.map((day) => (
          <article className="plan-day" key={day.date}>
            <header>
              <p>{shortDate(day.date)}</p>
              <h2>{dayName(day.date)}</h2>
            </header>
            <div className="day-meals">
              {day.slots.map(({ meal, mealType, pinned }) => {
                const slotKey = `${day.date}:${mealType}`;
                const updating = updatingSlot === slotKey;
                const editable = draft || day.date >= today;
                return (
                  <section className="meal-slot" key={mealType}>
                    <div className="meal-slot-heading">
                      <p className="meal-slot-label">{mealType}</p>
                      {meal === null || !draft ? null : (
                        <button
                          aria-label={`${pinned ? 'Unpin' : 'Pin'} ${meal.recipeTitle} on ${dayName(day.date)}`}
                          aria-pressed={pinned}
                          className="pin-button"
                          disabled={updating}
                          onClick={() => onPin(day.date, mealType, !pinned)}
                          type="button"
                        >
                          {updating ? 'Saving…' : pinned ? 'Pinned' : 'Pin'}
                        </button>
                      )}
                    </div>
                    {meal === null ? (
                      <p className="empty-meal">No suitable recipe</p>
                    ) : (
                      <>
                        <h3>{meal.recipeTitle}</h3>
                        <div className="meal-portions">
                          {meal.portions.map((portion) => {
                            const personName =
                              people.get(portion.personId)?.displayName ??
                              'Profile';
                            return (
                              <label
                                className="portion-control"
                                key={portion.personId}
                              >
                                <span>{personName}</span>
                                <select
                                  aria-label={`${personName} portion for ${meal.recipeTitle} on ${dayName(day.date)}`}
                                  disabled={updating || !editable}
                                  onChange={(event) =>
                                    onPortion(
                                      day.date,
                                      mealType,
                                      portion.personId,
                                      Number(event.currentTarget.value),
                                    )
                                  }
                                  value={
                                    portion.servings === 0.25
                                      ? ''
                                      : portion.servings
                                  }
                                >
                                  {portion.servings === 0.25 ? (
                                    <option disabled value="">
                                      Choose a new portion
                                    </option>
                                  ) : null}
                                  {portionOptions.map((servings) => (
                                    <option key={servings} value={servings}>
                                      {formatServings(servings)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            );
                          })}
                        </div>
                        <p className="batch-size">
                          Cook {formatServings(meal.batchServings)} total
                        </p>
                      </>
                    )}
                    {editable ? (
                      <button
                        aria-label={`Replace ${meal?.recipeTitle ?? mealType} on ${dayName(day.date)}`}
                        className="replace-meal-button"
                        disabled={updating}
                        onClick={() =>
                          onReplace({
                            ...(meal === null
                              ? {}
                              : { currentRecipeId: meal.recipeId }),
                            date: day.date,
                            mealType,
                          })
                        }
                        type="button"
                      >
                        Replace
                      </button>
                    ) : null}
                  </section>
                );
              })}
            </div>
            <div className="day-macros">
              {day.macros.map(({ personId, planned, target }) => (
                <section key={personId}>
                  <div className="macro-heading">
                    <h3>{people.get(personId)?.displayName ?? 'Profile'}</h3>
                    <span
                      className={
                        onTarget(planned, target) ? 'on-target' : 'off-target'
                      }
                    >
                      {onTarget(planned, target) ? 'On target' : 'Check range'}
                    </span>
                  </div>
                  <dl>
                    <Macro
                      label="kcal"
                      planned={planned.kcal}
                      target={target.kcal}
                    />
                    <Macro
                      label="protein"
                      planned={planned.proteinGrams}
                      target={target.proteinGrams}
                      unit="g"
                    />
                    <Macro
                      label="carbs"
                      planned={planned.carbsGrams}
                      target={target.carbsGrams}
                      unit="g"
                    />
                    <Macro
                      label="fat"
                      planned={planned.fatGrams}
                      target={target.fatGrams}
                      unit="g"
                    />
                  </dl>
                </section>
              ))}
            </div>
          </article>
        ))}
      </div>
      <GroceryListSection
        error={groceryError}
        groceryList={groceryList}
        editable={active}
        onChange={onGroceryChange}
        onRetry={refreshGrocery}
        updating={updatingGrocery}
      />
    </>
  );
}

function GroceryListSection({
  editable,
  error,
  groceryList,
  onChange,
  onRetry,
  updating,
}: {
  readonly editable: boolean;
  readonly error: string | undefined;
  readonly groceryList: GroceryList | null;
  readonly onChange: (change: GroceryListChange) => void;
  readonly onRetry: () => void;
  readonly updating: boolean;
}) {
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');

  function addItem(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onChange({
      action: 'add-item',
      name,
      quantity: Number(quantity),
      unit,
    });
    setName('');
    setQuantity('');
    setUnit('');
  }

  return (
    <section className="grocery-list" aria-labelledby="grocery-list-title">
      <header>
        <div>
          <p className="eyebrow">
            {groceryList?.kind === 'active'
              ? 'Ready for shopping'
              : 'Updates with your draft'}
          </p>
          <h2 id="grocery-list-title">Grocery list</h2>
        </div>
        <p>{groceryList?.items.length ?? 0} items</p>
      </header>
      {groceryList === null ? (
        <div className="grocery-list-error" role="alert">
          <p>{error ?? 'MacroMap could not build this grocery list.'}</p>
          <button className="secondary-button" onClick={onRetry} type="button">
            Try again
          </button>
        </div>
      ) : groceryList.items.length === 0 ? (
        <p className="grocery-list-empty">
          This {groceryList.kind === 'active' ? 'list' : 'draft'} has no
          ingredients yet.
        </p>
      ) : (
        <ul>
          {groceryList.kind === 'active'
            ? groceryList.items.map((item) => (
                <ActiveGroceryItem
                  editable={editable}
                  item={item}
                  key={item.id}
                  onChange={onChange}
                  updating={updating}
                />
              ))
            : groceryList.items.map((item) => (
                <li className="grocery-item" key={`${item.name}:${item.unit}`}>
                  <span>
                    {item.name}
                    {item.reviewRequired ? (
                      <small>Check quantities</small>
                    ) : null}
                  </span>
                  <strong>
                    {formatGroceryQuantity(item.quantity, item.unit)}
                  </strong>
                </li>
              ))}
        </ul>
      )}
      {groceryList?.kind === 'active' && editable ? (
        <form className="grocery-add-item" onSubmit={addItem}>
          <input
            aria-label="Item name"
            disabled={updating}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder="Add an item"
            required
            value={name}
          />
          <input
            aria-label="Quantity"
            disabled={updating}
            min="0.01"
            onChange={(event) => setQuantity(event.currentTarget.value)}
            placeholder="Quantity"
            required
            step="any"
            type="number"
            value={quantity}
          />
          <input
            aria-label="Unit"
            disabled={updating}
            onChange={(event) => setUnit(event.currentTarget.value)}
            placeholder="Unit"
            required
            value={unit}
          />
          <button className="secondary-button" disabled={updating}>
            Add item
          </button>
        </form>
      ) : null}
    </section>
  );
}

type ActiveGroceryItemValue = Extract<
  GroceryList,
  { kind: 'active' }
>['items'][number];

function ActiveGroceryItem({
  editable,
  item,
  onChange,
  updating,
}: {
  readonly editable: boolean;
  readonly item: ActiveGroceryItemValue;
  readonly onChange: (change: GroceryListChange) => void;
  readonly updating: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [unit, setUnit] = useState(item.unit);

  function save(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onChange({
      action: 'update-item',
      itemId: item.id,
      name,
      quantity: Number(quantity),
      unit,
    });
    setEditing(false);
  }

  return (
    <li
      className={`grocery-item grocery-item-active${
        item.checked ? ' grocery-item-checked' : ''
      }`}
    >
      {editing && editable ? (
        <form className="grocery-edit-item" onSubmit={save}>
          <input
            aria-label="Item name"
            disabled={updating}
            onChange={(event) => setName(event.currentTarget.value)}
            required
            value={name}
          />
          <input
            aria-label="Quantity"
            disabled={updating}
            min="0.01"
            onChange={(event) => setQuantity(event.currentTarget.value)}
            required
            step="any"
            type="number"
            value={quantity}
          />
          <input
            aria-label="Unit"
            disabled={updating}
            onChange={(event) => setUnit(event.currentTarget.value)}
            required
            value={unit}
          />
          <button disabled={updating}>Save</button>
          <button onClick={() => setEditing(false)} type="button">
            Cancel
          </button>
        </form>
      ) : (
        <>
          <label>
            <input
              checked={item.checked}
              disabled={updating || !editable}
              onChange={(event) =>
                onChange({
                  action: 'set-checked',
                  checked: event.currentTarget.checked,
                  itemId: item.id,
                })
              }
              type="checkbox"
            />
            <span>
              {item.name}
              {item.reviewRequired ? <small>Check quantities</small> : null}
            </span>
          </label>
          <strong>{formatGroceryQuantity(item.quantity, item.unit)}</strong>
          {editable ? (
            <span className="grocery-item-actions">
              <button
                aria-label={`Edit ${item.name}`}
                disabled={updating}
                onClick={() => setEditing(true)}
                title="Edit"
                type="button"
              >
                <PencilIcon />
              </button>
              <button
                aria-label={`Remove ${item.name}`}
                disabled={updating}
                onClick={() =>
                  onChange({ action: 'remove-item', itemId: item.id })
                }
                title="Remove"
                type="button"
              >
                <CrossIcon />
              </button>
            </span>
          ) : null}
        </>
      )}
    </li>
  );
}

function PencilIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="m4 20 4-.8L19.2 8a2.8 2.8 0 0 0-4-4L4 15.2V20Zm10.5-13.5 3 3" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function Macro({
  label,
  planned,
  target,
  unit = '',
}: {
  label: string;
  planned: number;
  target: number;
  unit?: string;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {Math.round(planned)}
        {unit} / {Math.round(target)}
        {unit}
      </dd>
    </div>
  );
}

function onTarget(
  planned: WeeklyPlan['days'][number]['macros'][number]['planned'],
  target: WeeklyPlan['days'][number]['macros'][number]['target'],
): boolean {
  return (
    within(planned.kcal, target.kcal, 0.1) &&
    atLeast(planned.proteinGrams, target.proteinGrams, 0.9) &&
    withinRange(planned.carbsGrams, target.carbsGrams, 0.7, 1.1) &&
    withinRange(planned.fatGrams, target.fatGrams, 0.7, 1.1)
  );
}

function atLeast(actual: number, target: number, minimum: number): boolean {
  return target === 0 ? actual === 0 : actual / target >= minimum;
}

function within(actual: number, target: number, tolerance: number): boolean {
  return target === 0
    ? actual === 0
    : Math.abs(actual / target - 1) <= tolerance;
}

function withinRange(
  actual: number,
  target: number,
  minimum: number,
  maximum: number,
): boolean {
  if (target === 0) return actual === 0;
  const ratio = actual / target;
  return ratio >= minimum && ratio <= maximum;
}

function availableWeeks(
  history: WeeklyPlanHistory | null,
  planningWeekStart: string,
): string[] {
  return [
    ...new Set([
      planningWeekStart,
      ...(history?.items.map(({ weekStart }) => weekStart) ?? []),
    ]),
  ].sort((left, right) => right.localeCompare(left));
}

function defaultWeekStart(
  history: WeeklyPlanHistory,
  planningWeekStart: string,
): string {
  const current = currentMonday();
  return history.items.some(({ weekStart }) => weekStart === current)
    ? current
    : planningWeekStart;
}

function addHistoryWeek(
  history: WeeklyPlanHistory | null,
  plan: WeeklyPlan,
): WeeklyPlanHistory | null {
  if (history === null || plan.approvedAt === null) return history;
  return {
    items: [
      { approvedAt: plan.approvedAt, weekStart: plan.weekStart },
      ...history.items.filter(({ weekStart }) => weekStart !== plan.weekStart),
    ].sort((left, right) => right.weekStart.localeCompare(left.weekStart)),
  };
}

function nextMonday(): string {
  return addDate(currentMonday(), 7);
}

function currentMonday(): string {
  const today = dateInLondon();
  const date = new Date(`${today}T00:00:00Z`);
  return addDate(today, -((date.getUTCDay() + 6) % 7));
}

function dateInLondon(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Europe/London',
    year: 'numeric',
  }).formatToParts(now);
  const value = new Map(parts.map((part) => [part.type, part.value]));
  return `${value.get('year')}-${value.get('month')}-${value.get('day')}`;
}

function addDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekContext(weekStart: string): string {
  if (weekStart === currentMonday()) return 'This week';
  if (weekStart === nextMonday()) return 'Next week';
  return 'Plan history';
}

function weekOptionLabel(weekStart: string): string {
  const context = weekContext(weekStart);
  return `${context === 'Plan history' ? '' : `${context} · `}${weekLabel(weekStart)}`;
}

function localDate(value: string): Date {
  return new Date(`${value}T12:00:00`);
}

function weekLabel(weekStart: string): string {
  const end = localDate(weekStart);
  end.setDate(end.getDate() + 6);
  return `${shortDate(weekStart)} – ${end.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })}`;
}

function dayName(value: string): string {
  return localDate(value).toLocaleDateString('en-GB', { weekday: 'long' });
}

function shortDate(value: string): string {
  return localDate(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

function formatServings(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0$/u, '')} ${value === 1 ? 'serving' : 'servings'}`;
}

function formatGroceryQuantity(quantity: number, unit: string): string {
  const useLargerUnit = (unit === 'g' || unit === 'ml') && quantity >= 1_000;
  const value = useLargerUnit ? quantity / 1_000 : quantity;
  const displayUnit = useLargerUnit ? (unit === 'g' ? 'kg' : 'l') : unit;
  const decimalPlaces = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(decimalPlaces))} ${displayUnit}`;
}

function messageFrom(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'MacroMap encountered an unexpected problem.';
}

async function loadPlanState(
  api: ApiConfig,
  weekStart: string,
): Promise<PlanState> {
  try {
    const plan = await getWeeklyPlan(api, weekStart);
    return plan === null
      ? { kind: 'empty' }
      : readyPlanState(api, weekStart, plan);
  } catch (error) {
    return { kind: 'error', message: messageFrom(error) };
  }
}

async function readyPlanState(
  api: ApiConfig,
  weekStart: string,
  plan: WeeklyPlan,
): Promise<PlanState> {
  try {
    const groceryList = await getGroceryList(api, weekStart);
    if (groceryList.planVersion !== plan.version) {
      throw new Error('The draft changed while its grocery list was loading.');
    }
    return { groceryList, kind: 'ready', plan };
  } catch (error) {
    return {
      groceryError: messageFrom(error),
      groceryList: null,
      kind: 'ready',
      plan,
    };
  }
}
