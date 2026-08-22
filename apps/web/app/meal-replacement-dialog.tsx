'use client';

import type { MealType, RecipeSummary } from '@macromap/contracts';
import { useEffect, useState } from 'react';
import type { ApiConfig } from './api-client';
import { listRecipes } from './recipe-api';

interface MealReplacementDialogProps {
  readonly api: ApiConfig;
  readonly currentRecipeId: string | undefined;
  readonly mealType: MealType;
  readonly onCancel: () => void;
  readonly onReplace: (recipeId: string) => Promise<void>;
}

export function MealReplacementDialog({
  api,
  currentRecipeId,
  mealType,
  onCancel,
  onReplace,
}: MealReplacementDialogProps) {
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [replacing, setReplacing] = useState<string>();
  const [message, setMessage] = useState<string>();
  const queryKey = `${mealType}\0${query}`;
  const loading = loadedQuery !== queryKey;

  useEffect(() => {
    const timeout = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    let active = true;
    void listRecipes(api, {
      mealType,
      ...(query === '' ? {} : { search: query }),
      sort: 'title',
    })
      .then((page) => {
        if (!active) return;
        setRecipes(page.items);
        setNextCursor(page.nextCursor);
        setLoadedQuery(queryKey);
        setMessage(undefined);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setRecipes([]);
        setNextCursor(null);
        setLoadedQuery(queryKey);
        setMessage(messageFrom(error));
      });
    return () => {
      active = false;
    };
  }, [api, mealType, query, queryKey]);

  async function loadMore(): Promise<void> {
    if (nextCursor === null) return;
    setLoadingMore(true);
    try {
      const page = await listRecipes(api, {
        cursor: nextCursor,
        mealType,
        ...(query === '' ? {} : { search: query }),
        sort: 'title',
      });
      setRecipes((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (error) {
      setMessage(messageFrom(error));
    } finally {
      setLoadingMore(false);
    }
  }

  async function replace(recipeId: string): Promise<void> {
    setReplacing(recipeId);
    setMessage(undefined);
    try {
      await onReplace(recipeId);
    } catch (error) {
      setMessage(messageFrom(error));
      setReplacing(undefined);
    }
  }

  const choices = loading
    ? []
    : recipes.filter(
        (recipe) =>
          recipe.planningStatus === 'ready' && recipe.id !== currentRecipeId,
      );

  return (
    <div className="plan-dialog-backdrop">
      <section
        aria-labelledby="replace-meal-title"
        aria-modal="true"
        className="plan-dialog"
        role="dialog"
      >
        <header>
          <div>
            <p className="eyebrow">Replace {mealType}</p>
            <h2 id="replace-meal-title">Choose another recipe</h2>
          </div>
          <button className="text-button" onClick={onCancel} type="button">
            Close
          </button>
        </header>
        <label className="replacement-search">
          <span>Search recipes</span>
          <input
            autoFocus
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${mealType} recipes`}
            type="search"
            value={search}
          />
        </label>
        {message === undefined ? null : (
          <p className="form-message form-message--error" role="alert">
            {message}
          </p>
        )}
        {loading && recipes.length === 0 ? <p>Loading recipes…</p> : null}
        {!loading && choices.length === 0 ? (
          <p>No matching planning-ready recipes.</p>
        ) : null}
        <div className="replacement-recipes">
          {choices.map((recipe) => (
            <button
              disabled={replacing !== undefined}
              key={recipe.id}
              onClick={() => void replace(recipe.id)}
              type="button"
            >
              <span>{recipe.title}</span>
              <small>
                {replacing === recipe.id ? 'Replacing…' : 'Choose recipe'}
              </small>
            </button>
          ))}
        </div>
        {nextCursor === null ? null : (
          <button
            className="secondary-button"
            disabled={loadingMore}
            onClick={() => void loadMore()}
            type="button"
          >
            {loadingMore ? 'Loading…' : 'Load more recipes'}
          </button>
        )}
      </section>
    </div>
  );
}

function messageFrom(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'MacroMap encountered an unexpected problem.';
}
