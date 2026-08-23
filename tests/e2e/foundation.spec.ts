import { expect, test, type Locator, type Page } from '@playwright/test';

const householdSession = {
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
      macroTargets: {
        carbsGrams: 230,
        fatGrams: 65,
        kcal: 2_000,
        proteinGrams: 140,
      },
      slug: 'alex',
    },
  ],
};

function recipeSummary(id: string, title: string, updatedAt: string) {
  return {
    id,
    mealTypes: ['dinner'],
    nutrition: {
      carbsGrams: 50,
      fatGrams: 15,
      kcal: 500,
      proteinGrams: 40,
    },
    nutritionProvenance: { confidence: 'confirmed', source: 'manual' },
    photoUrl: null,
    planningStatus: 'ready',
    servingCount: 2,
    title,
    updatedAt,
  };
}

async function useCognitoConfig(page: Page): Promise<void> {
  await page.route('**/config.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: {
        apiBaseUrl: 'https://api.example.test',
        authBaseUrl: 'https://auth.example.test',
        clientId: 'client-id',
        mode: 'cognito',
        redirectUri: 'http://127.0.0.1:3000/',
      },
    }),
  );
}

async function boundsOf(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a visible element.');
  return bounds;
}

async function fillIngredient(
  page: Page,
  index: number,
  amount: string,
  unit: string,
  name: string,
): Promise<void> {
  await page.getByLabel(`Ingredient ${index} amount`).fill(amount);
  await page.getByLabel(`Ingredient ${index} unit`).fill(unit);
  await page.getByLabel(`Ingredient ${index} name`).fill(name);
}

function upcomingMonday(): string {
  const date = new Date();
  date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7));
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

function addLocalDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + days);
  return [value.getFullYear(), value.getMonth() + 1, value.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

test('shows the private household foundation', async ({ page }) => {
  await page.goto('/');

  await expect(
    page.getByRole('heading', { level: 1, name: 'Recipe library' }),
  ).toBeVisible();
  await expect(page.getByText('Your recipe book is empty')).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Planning settings' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Chris & Alex' }),
  ).toBeVisible();
  await expect(page.getByRole('group', { name: 'Chris' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Alex' })).toBeVisible();
  await expect(page.getByText('Targets needed')).toHaveCount(2);

  for (const [person, values] of [
    ['Chris', ['2500', '180', '300', '80']],
    ['Alex', ['2000', '140', '230', '65']],
  ] as const) {
    for (const [field, value] of [
      ['Calories', values[0]],
      ['Protein', values[1]],
      ['Carbs', values[2]],
      ['Fat', values[3]],
    ] as const) {
      await page
        .getByRole('spinbutton', { name: `${person} ${field}` })
        .fill(value);
    }
  }
  await page.getByRole('button', { name: 'Save targets' }).click();

  await expect(page.getByText('Targets saved.')).toBeVisible();
  await expect(page.getByText('Targets ready')).toHaveCount(2);
});

test('creates, cooks, edits, and archives a manual recipe', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add recipe' }).click();

  await page.getByLabel('Title').fill('Tomato pasta');
  await page.getByLabel('Description').fill('A bright midweek dinner.');
  await page.getByLabel('Ingredient 1 amount').fill('200');
  await page.getByLabel('Ingredient 1 unit').fill('g');
  await page.getByLabel('Ingredient 1 name').fill('Pasta');
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByLabel('Step 1').fill('Boil the pasta until tender.');
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await expect(
    page.getByRole('heading', { level: 1, name: 'Tomato pasta' }),
  ).toBeVisible();
  await expect(
    page.getByText('Estimated from nutrition database · Medium confidence'),
  ).toBeVisible();

  await page.getByLabel('Add photo').setInputFiles({
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
    mimeType: 'image/png',
    name: 'tomato-pasta.png',
  });
  await expect(page.getByRole('img', { name: 'Tomato pasta' })).toBeVisible();

  await page.getByRole('button', { name: 'Start cooking' }).click();
  await page.getByLabel('Cook this many servings').fill('4');
  await expect(page.getByText(/400 g Pasta/u)).toBeVisible();
  await expect(page.getByText('Boil the pasta until tender.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Tomato pasta' })).toBeVisible();

  await page.getByRole('button', { name: 'Exit cooking mode' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Title').fill('Summer tomato pasta');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Summer tomato pasta' }),
  ).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Archive recipe' }).click();
  await expect(page.getByText('Your recipe book is empty')).toBeVisible();
});

test('estimates an everyday recipe after known nutrition is removed', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add recipe' }).click();

  await page.getByLabel('Title').fill('Chicken jacket potato');
  await page.getByLabel('Servings').fill('1');
  for (let index = 0; index < 5; index += 1) {
    await page.getByRole('button', { name: 'Add ingredient' }).click();
  }
  for (const [index, amount, unit, name] of [
    [1, '1', 'unit', 'baking potatoes'],
    [2, '100', 'g', 'chicken breast'],
    [3, '1', 'tbsp', 'butter'],
    [4, '0.5', 'tsp', 'extra virgin olive oil'],
    [5, '30', 'g', 'grated cheddar cheese'],
    [6, '415', 'g', 'Heinz baked beans'],
  ] as const) {
    await fillIngredient(page, index, amount, unit, name);
  }
  await page.getByLabel('Add known nutrition').check();
  await page.getByLabel('Per serving Calories').fill('900');
  await page.getByLabel('Per serving Protein').fill('57');
  await page.getByLabel('Per serving Carbs').fill('111');
  await page.getByLabel('Per serving Fat').fill('28');
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Add known nutrition').uncheck();
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await expect(
    page.getByText('Estimated from nutrition database · Medium confidence'),
  ).toBeVisible();
  await page.getByText('How this was estimated').click();
  await expect(
    page.getByText(/baking potatoes.*250 g converted/u),
  ).toBeVisible();
});

test('saves a recipe without instructions and adds them later', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add recipe' }).click();

  await page.getByLabel('Title').fill('Pan-fried halloumi');
  await page.getByLabel('Ingredient 1 amount').fill('200');
  await page.getByLabel('Ingredient 1 unit').fill('g');
  await page.getByLabel('Ingredient 1 name').fill('Halloumi');
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await expect(page.getByText('No instructions added yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(page.getByText('No instructions added yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Exit cooking mode' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByLabel('Step 1').fill('Fry until golden on both sides.');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByText('Fry until golden on both sides.')).toBeVisible();
});

test('explains why nutrition cannot be estimated', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add recipe' }).click();

  await page.getByLabel('Title').fill('Unknown ingredient test');
  await page.getByLabel('Ingredient 1 amount').fill('100');
  await page.getByLabel('Ingredient 1 unit').fill('g');
  await page.getByLabel('Ingredient 1 name').fill('Mystery powder');
  await expect(
    page.getByText(
      'No safe nutrition database match was found for Mystery powder.',
    ),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByText('Nutrition needed')).toBeVisible();
  await expect(
    page.getByText(
      'No safe nutrition database match was found for Mystery powder.',
    ),
  ).toBeVisible();
});

test('keeps recipes without a meal type out of planning', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add recipe' }).click();

  await page.getByLabel('Title').fill('Library-only dessert');
  await page.getByLabel('Ingredient 1 amount').fill('100');
  await page.getByLabel('Ingredient 1 unit').fill('g');
  await page.getByLabel('Ingredient 1 name').fill('Dark chocolate');
  await page.getByLabel('Dinner').uncheck();
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await page.getByRole('button', { name: '← Recipe library' }).click();
  await expect(page.getByText('Library only').first()).toBeVisible();
});

test('reviews Schema.org JSON before saving an imported recipe', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Import recipe' }).click();
  await page.getByRole('button', { name: 'Paste JSON' }).click();
  await page.getByLabel('Schema.org Recipe JSON').fill(
    JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Recipe',
      author: { '@type': 'Person', name: 'Example Cook' },
      description: 'A quick imported dinner.',
      name: 'Imported tomato pasta',
      recipeCategory: 'Dinner',
      recipeIngredient: [
        '200g pasta',
        '400g tomatoes, chopped',
        '1 scoop vanilla protein powder',
      ],
      recipeInstructions: [{ '@type': 'HowToStep', text: 'Boil the pasta.' }],
      recipeYield: '2 servings',
      url: 'https://recipes.example.test/tomato-pasta',
    }),
  );
  await page.getByRole('button', { name: 'Review recipe' }).click();

  await expect(
    page.getByRole('heading', { name: 'Review imported recipe' }),
  ).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Imported tomato pasta');
  await expect(page.getByLabel('Ingredient 1 amount')).toHaveValue('200');
  await expect(page.getByLabel('Source name (optional)')).toHaveValue(
    'Example Cook',
  );
  await expect(
    page.getByText('Current nutrition database medium confidence estimate'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Save imported recipe' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Imported tomato pasta' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Example Cook' }),
  ).toHaveAttribute('href', 'https://recipes.example.test/tomato-pasta');
  await expect(
    page.getByText('Estimated from nutrition database · Medium confidence'),
  ).toBeVisible();
  await page.getByText('How this was estimated').click();
  await expect(
    page.getByText(
      'vanilla protein powder → Generic protein powder · Label profile 2026-08-19 · 30 g from label measure',
    ),
  ).toBeVisible();
});

test('keeps an unauthenticated household behind sign-in', async ({ page }) => {
  await useCognitoConfig(page);

  await page.goto('/');

  await expect(
    page.getByRole('heading', { level: 1, name: 'Your meals, mapped.' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Sign in to MacroMap' }),
  ).toBeVisible();
});

test('aligns recipe photos at the top of cards with different title lengths', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('body').evaluate((body) => {
    body.insertAdjacentHTML(
      'beforeend',
      `<div class="recipe-grid">
        <button class="recipe-card"><img class="recipe-card-photo recipe-photo-image" alt=""><div><h2>Short title</h2></div></button>
        <button class="recipe-card"><div class="recipe-card-photo recipe-photo-placeholder"></div><div><h2>A title<br>on two lines</h2></div></button>
      </div>`,
    );
  });

  const mediaTops = await page
    .locator('.recipe-grid:last-child > .recipe-card > :first-child')
    .evaluateAll((media) =>
      media.map((item) => item.getBoundingClientRect().top),
    );

  expect(new Set(mediaTops).size).toBe(1);
});

test('searches and sorts the complete authenticated recipe library', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({ contentType: 'application/json', json: householdSession }),
  );

  const noodles = recipeSummary(
    '00000000-0000-4000-8000-000000000201',
    'Weeknight noodles',
    '2026-08-21T12:00:00.000Z',
  );
  const crumble = recipeSummary(
    '00000000-0000-4000-8000-000000000202',
    'Apple crumble',
    '2026-08-20T12:00:00.000Z',
  );
  const recentlyUpdated = [noodles, crumble];
  const requestedQueries: string[] = [];
  await page.route('https://api.example.test/v1/recipes*', (route) => {
    const url = new URL(route.request().url());
    requestedQueries.push(url.search);
    const searched =
      url.searchParams.get('search') === 'chicken'
        ? [noodles]
        : recentlyUpdated;
    const items =
      url.searchParams.get('sort') === 'title'
        ? [...searched].sort((left, right) =>
            left.title.localeCompare(right.title),
          )
        : searched;
    return route.fulfill({
      contentType: 'application/json',
      json: { items, nextCursor: null },
    });
  });

  await page.goto('/');
  await expect(page.locator('.recipe-card h2')).toHaveText([
    'Weeknight noodles',
    'Apple crumble',
  ]);

  await page.getByLabel('Sort by').selectOption('title');
  await expect(page.locator('.recipe-card h2')).toHaveText([
    'Apple crumble',
    'Weeknight noodles',
  ]);

  await page.getByLabel('Search recipes').fill('chicken');
  await expect(page.locator('.recipe-card h2')).toHaveText([
    'Weeknight noodles',
  ]);
  expect(requestedQueries).toContain('?search=chicken&sort=title');
});

test('bulk edits meal types for the shown recipes', async ({ page }) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({ contentType: 'application/json', json: householdSession }),
  );

  const items = [
    recipeSummary(
      '00000000-0000-4000-8000-000000000201',
      'Weeknight noodles',
      '2026-08-21T12:00:00.000Z',
    ),
    recipeSummary(
      '00000000-0000-4000-8000-000000000202',
      'Apple crumble',
      '2026-08-20T12:00:00.000Z',
    ),
  ];
  items[1].mealTypes = [];
  items[1].planningStatus = 'library-only';
  let update: unknown;
  await page.route('https://api.example.test/v1/recipes**', (route) => {
    if (route.request().method() === 'PATCH') {
      update = route.request().postDataJSON();
      for (const item of items) item.mealTypes = ['breakfast'];
      return route.fulfill({ status: 204 });
    }
    const url = new URL(route.request().url());
    const mealType = url.searchParams.get('mealType');
    const byMealType =
      mealType === null
        ? items
        : mealType === 'library-only'
          ? items.filter(({ mealTypes }) => mealTypes.length === 0)
          : items.filter(({ mealTypes }) => mealTypes.includes(mealType));
    const filtered =
      url.searchParams.get('search') === 'apple'
        ? byMealType.filter(({ title }) => title === 'Apple crumble')
        : byMealType;
    const visible =
      url.searchParams.get('sort') === 'title'
        ? [...filtered].sort((left, right) =>
            left.title.localeCompare(right.title),
          )
        : filtered;
    return route.fulfill({
      contentType: 'application/json',
      json: { items: visible, nextCursor: null },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Bulk edit' }).click();
  await expect(page.getByLabel('Sort by')).toHaveValue('title');
  await expect(page.locator('.recipe-grid')).toHaveClass(/recipe-grid--list/u);
  await page.getByRole('button', { name: 'Tiles' }).click();
  await expect(page.locator('.recipe-grid')).not.toHaveClass(
    /recipe-grid--list/u,
  );
  await page.getByRole('button', { name: 'List' }).click();
  await page.getByRole('button', { name: /Weeknight noodles/u }).click();
  await page.getByLabel('Meal type').selectOption('library-only');
  await expect(page.locator('.recipe-card h2')).toHaveText(['Apple crumble']);
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Select all shown' }).click();
  await expect(page.getByText('2 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByText('0 selected')).toBeVisible();
  await page.getByLabel('Meal type').selectOption('all');
  await expect(page.locator('.recipe-card h2')).toHaveText([
    'Apple crumble',
    'Weeknight noodles',
  ]);
  await page.getByRole('button', { name: 'Select all shown' }).click();
  await page.getByLabel('Breakfast bulk action').selectOption('add');
  await page.getByLabel('Dinner bulk action').selectOption('remove');
  await page.getByRole('button', { name: 'Apply changes' }).click();

  await expect(page.getByText('Updated 2 recipes.')).toBeVisible();
  expect(update).toEqual({
    add: ['breakfast'],
    recipeIds: [items[1].id, items[0].id],
    remove: ['dinner'],
  });
  await expect(page.locator('.recipe-tags')).toHaveText([
    'Breakfast',
    'Breakfast',
  ]);
});

test('generates and reviews a weekly timetable', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1_280 });
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({ contentType: 'application/json', json: householdSession }),
  );
  const replacement = recipeSummary(
    '00000000-0000-4000-8000-000000000202',
    'Replacement dinner',
    '2026-08-22T12:00:00.000Z',
  );
  await page.route('https://api.example.test/v1/recipes*', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: { items: [replacement], nextCursor: null },
    }),
  );

  const weekStart = upcomingMonday();
  const pastWeekStart = addLocalDays(weekStart, -14);
  const recipeId = '00000000-0000-4000-8000-000000000201';
  const plan = {
    approvedAt: null as string | null,
    days: Array.from({ length: 7 }, (_, day) => ({
      date: addLocalDays(weekStart, day),
      macros: householdSession.people.map((person) => ({
        personId: person.id,
        planned: {
          carbsGrams: person.displayName === 'Chris' ? 255 : 195.5,
          fatGrams: person.displayName === 'Chris' ? 68 : 55.3,
          kcal: person.displayName === 'Chris' ? 2_125 : 1_700,
          proteinGrams: person.displayName === 'Chris' ? 153 : 119,
        },
        target: {
          carbsGrams: person.displayName === 'Chris' ? 255 : 195.5,
          fatGrams: person.displayName === 'Chris' ? 68 : 55.3,
          kcal: person.displayName === 'Chris' ? 2_125 : 1_700,
          proteinGrams: person.displayName === 'Chris' ? 153 : 119,
        },
      })),
      slots: (['breakfast', 'lunch', 'dinner'] as const).map((mealType) => ({
        meal: {
          batchServings: 1.75,
          portions: [
            { personId: householdSession.people[0].id, servings: 1 },
            { personId: householdSession.people[1].id, servings: 0.75 },
          ],
          recipeId,
          recipeTitle:
            day === 2
              ? {
                  breakfast: 'Chocolate Orange Oats',
                  dinner: 'Spicy Moroccan Chicken Bowl',
                  lunch: 'Chipotle Chicken, Orange and Watercress Salad',
                }[mealType]
              : `${mealType} recipe`,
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
  let generated = false;
  let approved = false;
  let groceryChecked = false;
  let groceryVersion = 1;
  const changes: unknown[] = [];
  const pastPlan = structuredClone(plan);
  pastPlan.approvedAt = '2026-08-09T12:00:00.000Z';
  pastPlan.days = pastPlan.days.map((day, index) => ({
    ...day,
    date: addLocalDays(pastWeekStart, index),
  }));
  pastPlan.seed = pastWeekStart;
  pastPlan.status = 'approved';
  pastPlan.version = 2;
  pastPlan.weekStart = pastWeekStart;
  await page.route('https://api.example.test/v1/weekly-plans', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: {
        items: [
          {
            approvedAt: pastPlan.approvedAt,
            weekStart: pastWeekStart,
          },
        ],
      },
    }),
  );
  await page.route(
    `https://api.example.test/v1/weekly-plans/${pastWeekStart}`,
    (route) =>
      route.fulfill({ contentType: 'application/json', json: pastPlan }),
  );
  await page.route(
    `https://api.example.test/v1/weekly-plans/${pastWeekStart}/grocery-list`,
    (route) =>
      route.fulfill({
        contentType: 'application/json',
        json: {
          items: [
            {
              checked: true,
              id: '00000000-0000-4000-8000-000000000601',
              name: 'historic oats',
              quantity: 500,
              reviewRequired: false,
              source: 'generated',
              unit: 'g',
            },
          ],
          kind: 'active',
          planVersion: pastPlan.version,
          version: 1,
          weekStart: pastWeekStart,
        },
      }),
  );
  await page.route(
    `https://api.example.test/v1/weekly-plans/${weekStart}`,
    (route) => {
      if (route.request().method() === 'PATCH') {
        const change = route.request().postDataJSON() as {
          action: 'replace-meal' | 'set-pin' | 'set-portion';
          date: string;
          mealType: 'breakfast' | 'lunch' | 'dinner';
          personId?: string;
          pinned?: boolean;
          recipeId?: string;
          servings?: number;
        };
        changes.push(change);
        const day = plan.days.find(({ date }) => date === change.date)!;
        const slot = day.slots.find(
          ({ mealType }) => mealType === change.mealType,
        )!;
        if (change.action === 'set-pin') {
          slot.pinned = change.pinned ?? false;
        } else if (change.action === 'set-portion') {
          const portion = slot.meal!.portions.find(
            ({ personId }) => personId === change.personId,
          )!;
          portion.servings = change.servings!;
          slot.meal!.batchServings = slot.meal!.portions.reduce(
            (total, item) => total + item.servings,
            0,
          );
          slot.pinned = true;
          day.macros.find(
            ({ personId }) => personId === change.personId,
          )!.planned.kcal = 1_700;
        } else {
          slot.meal = {
            ...slot.meal!,
            recipeId: change.recipeId!,
            recipeTitle: 'Replacement dinner',
          };
          slot.pinned = true;
        }
        plan.version += 1;
        return route.fulfill({ contentType: 'application/json', json: plan });
      }
      return route.fulfill(
        generated
          ? { contentType: 'application/json', json: plan }
          : {
              contentType: 'application/json',
              json: {
                error: {
                  code: 'PLAN_NOT_FOUND',
                  message: 'No draft has been generated for this week yet.',
                },
              },
              status: 404,
            },
      );
    },
  );
  let generationBody: unknown;
  await page.route(
    `https://api.example.test/v1/weekly-plans/${weekStart}/generate`,
    (route) => {
      generated = true;
      generationBody = route.request().postDataJSON();
      expect(route.request().headers().authorization).toBe(
        'Bearer test-access-token',
      );
      return route.fulfill({ contentType: 'application/json', json: plan });
    },
  );
  let revisionBody: unknown;
  await page.route(
    `https://api.example.test/v1/weekly-plans/${weekStart}/revise`,
    (route) => {
      revisionBody = route.request().postDataJSON();
      plan.days[0]!.slots[0]!.meal = {
        ...plan.days[0]!.slots[0]!.meal!,
        recipeTitle: 'Revised breakfast',
      };
      plan.days[0]!.slots[0]!.pinned = true;
      plan.version += 1;
      return route.fulfill({
        contentType: 'application/json',
        json: {
          changes: ['Monday breakfast: breakfast recipe → Revised breakfast.'],
          plan,
          summary: 'Breakfast updated.',
        },
      });
    },
  );
  await page.route(
    `https://api.example.test/v1/weekly-plans/${weekStart}/approve`,
    (route) => {
      expect(route.request().postDataJSON()).toEqual({ version: plan.version });
      approved = true;
      plan.approvedAt = '2026-08-23T12:00:00.000Z';
      plan.status = 'approved';
      plan.version += 1;
      return route.fulfill({ contentType: 'application/json', json: plan });
    },
  );
  await page.route(
    `https://api.example.test/v1/weekly-plans/${weekStart}/grocery-list`,
    (route) => {
      if (route.request().method() === 'PATCH') {
        const change = route.request().postDataJSON() as {
          action: string;
          checked: boolean;
          version: number;
        };
        expect(change).toMatchObject({
          action: 'set-checked',
          checked: true,
          version: groceryVersion,
        });
        groceryChecked = true;
        groceryVersion += 1;
      }
      return route.fulfill({
        contentType: 'application/json',
        json: approved
          ? {
              items: [
                {
                  checked: groceryChecked,
                  id: '00000000-0000-4000-8000-000000000501',
                  name: 'rolled oats',
                  quantity: 900,
                  reviewRequired: false,
                  source: 'generated',
                  unit: 'g',
                },
                {
                  checked: false,
                  id: '00000000-0000-4000-8000-000000000502',
                  name: 'extra long ingredient name',
                  quantity: 12.5,
                  reviewRequired: true,
                  source: 'generated',
                  unit: 'ml',
                },
                {
                  checked: false,
                  id: '00000000-0000-4000-8000-000000000503',
                  name: 'salt',
                  quantity: 2,
                  reviewRequired: false,
                  source: 'user',
                  unit: 'g',
                },
              ],
              kind: 'active',
              planVersion: plan.version,
              version: groceryVersion,
              weekStart,
            }
          : {
              items: [
                {
                  name: 'rolled oats',
                  quantity: plan.version === 1 ? 700 : 900,
                  reviewRequired: false,
                  unit: 'g',
                },
                {
                  name: 'garlic',
                  quantity: 2,
                  reviewRequired: true,
                  unit: 'clove',
                },
              ],
              kind: 'provisional',
              planVersion: plan.version,
              weekStart,
            },
      });
    },
  );

  await page.goto('/');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByLabel('View week')).toHaveValue(weekStart);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Your weekly map' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Generate draft' }).click();

  await expect(page.locator('.plan-day')).toHaveCount(7);
  await expect(page.locator('.meal-slot')).toHaveCount(21);
  await expect(page.getByText('On target')).toHaveCount(14);
  await expect(
    page.getByRole('heading', { level: 2, name: 'Grocery list' }),
  ).toBeVisible();
  await expect(page.getByText('700 g')).toBeVisible();
  await expect(page.getByText('Check quantities')).toBeVisible();

  await page
    .getByLabel('Change this draft')
    .fill('Replace Monday breakfast with something different.');
  await page.getByRole('button', { name: 'Revise draft' }).click();
  await expect(page.getByText('Breakfast updated.')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Revised breakfast' }),
  ).toBeVisible();
  expect(revisionBody).toEqual({
    instruction: 'Replace Monday breakfast with something different.',
    version: 1,
  });

  const wednesday = page.locator('.plan-day').nth(2);
  const firstMetric = wednesday.locator('.day-macros dl div').first();
  const [dayHeader, dayName, meals, macros, metricLabel, metricValue] =
    await Promise.all([
      boundsOf(wednesday.locator(':scope > header')),
      boundsOf(wednesday.getByRole('heading', { name: 'Wednesday' })),
      boundsOf(wednesday.locator('.day-meals')),
      boundsOf(wednesday.locator('.day-macros')),
      boundsOf(firstMetric.locator('dt')),
      boundsOf(firstMetric.locator('dd')),
    ]);
  const replaceButtonTops = await wednesday
    .locator('.replace-meal-button')
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().top),
    );

  expect(dayName.x + dayName.width).toBeLessThanOrEqual(
    dayHeader.x + dayHeader.width + 1,
  );
  expect(macros.y).toBeGreaterThanOrEqual(meals.y + meals.height - 1);
  expect(metricValue.y).toBeGreaterThanOrEqual(
    metricLabel.y + metricLabel.height - 1,
  );
  expect(Math.max(...replaceButtonTops) - Math.min(...replaceButtonTops)).toBe(
    0,
  );

  const mondayDinner = page
    .locator('.plan-day')
    .first()
    .locator('.meal-slot')
    .nth(2);
  const chrisPortion = mondayDinner.getByLabel(
    'Chris portion for dinner recipe on Monday',
  );
  await expect(chrisPortion).toHaveValue('1');
  await expect(chrisPortion.locator('option')).toHaveText([
    '0.5 servings',
    '0.75 servings',
    '1 serving',
    '1.5 servings',
    '2 servings',
  ]);
  await chrisPortion.selectOption('1.5');
  await expect(chrisPortion).toHaveValue('1.5');
  await expect(page.getByText('900 g')).toBeVisible();
  await expect(
    mondayDinner.getByText('Cook 2.25 servings total'),
  ).toBeVisible();
  await expect(
    mondayDinner.getByRole('button', {
      name: 'Unpin dinner recipe on Monday',
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Regenerate alternatives' }),
  ).toBeVisible();
  await expect(page.getByText('Check range')).toHaveCount(1);

  await mondayDinner
    .getByRole('button', { name: 'Unpin dinner recipe on Monday' })
    .click();
  await expect(
    mondayDinner.getByRole('button', { name: 'Pin dinner recipe on Monday' }),
  ).toBeVisible();

  await mondayDinner
    .getByRole('button', { name: 'Replace dinner recipe on Monday' })
    .click();
  await page
    .getByRole('button', { name: /Replacement dinner.*Choose recipe/u })
    .click();
  await expect(mondayDinner.getByText('Replacement dinner')).toBeVisible();
  expect(changes).toEqual([
    expect.objectContaining({
      action: 'set-portion',
      personId: householdSession.people[0].id,
      servings: 1.5,
      version: 2,
    }),
    expect.objectContaining({ action: 'set-pin', pinned: false, version: 3 }),
    expect.objectContaining({
      action: 'replace-meal',
      recipeId: replacement.id,
      version: 4,
    }),
  ]);

  await page.getByRole('button', { name: 'Regenerate alternatives' }).click();
  expect(generationBody).toEqual({ preservePins: true, version: 5 });
  await expect(mondayDinner.getByText('Replacement dinner')).toBeVisible();

  await page.setViewportSize({ height: 900, width: 640 });
  const [day, header, breakfast, lunch, dinner, narrowMacros] =
    await Promise.all([
      boundsOf(wednesday),
      boundsOf(wednesday.locator(':scope > header')),
      boundsOf(wednesday.locator('.meal-slot').nth(0)),
      boundsOf(wednesday.locator('.meal-slot').nth(1)),
      boundsOf(wednesday.locator('.meal-slot').nth(2)),
      boundsOf(wednesday.locator('.day-macros')),
    ]);

  expect(Math.abs(header.width - day.width)).toBeLessThanOrEqual(2);
  expect(lunch.y).toBeGreaterThanOrEqual(breakfast.y + breakfast.height - 1);
  expect(dinner.y).toBeGreaterThanOrEqual(lunch.y + lunch.height - 1);
  expect(narrowMacros.y).toBeGreaterThanOrEqual(dinner.y + dinner.height - 1);

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect(
    page.getByRole('button', { name: 'Regenerate alternatives' }),
  ).toHaveCount(0);
  const approvedChrisPortion = page
    .locator('.plan-day')
    .first()
    .locator('.meal-slot')
    .nth(2)
    .getByLabel(/^Chris portion for .* on Monday$/u);
  await expect(approvedChrisPortion).toBeEnabled();
  await approvedChrisPortion.selectOption('2');
  await expect(approvedChrisPortion).toHaveValue('2');
  const oats = page.getByRole('checkbox', { name: 'rolled oats' });
  await oats.click();
  await expect(oats).toBeChecked();
  const editOats = page.getByRole('button', { name: 'Edit rolled oats' });
  const removeOats = page.getByRole('button', { name: 'Remove rolled oats' });
  await expect(editOats.locator('svg')).toHaveCount(1);
  await expect(removeOats.locator('svg')).toHaveCount(1);
  const quantityRightEdges = await page
    .locator('.grocery-item-active > strong')
    .evaluateAll((quantities) =>
      quantities.map((quantity) => quantity.getBoundingClientRect().right),
    );
  const actionLeftEdges = await page
    .locator('.grocery-item-actions')
    .evaluateAll((actions) =>
      actions.map((action) => action.getBoundingClientRect().left),
    );
  expect(
    Math.max(...quantityRightEdges) - Math.min(...quantityRightEdges),
  ).toBe(0);
  expect(Math.max(...actionLeftEdges) - Math.min(...actionLeftEdges)).toBe(0);
  await expect(page.getByRole('button', { name: 'Add item' })).toBeVisible();

  await page.getByLabel('View week').selectOption(pastWeekStart);
  await expect(page.getByText('Plan history', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('checkbox', { name: 'historic oats' }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Replace /u })).toHaveCount(0);
});

test('saves targets through the authenticated API', async ({ page }) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({ contentType: 'application/json', json: householdSession }),
  );
  await page.route('https://api.example.test/v1/recipes', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: { items: [], nextCursor: null },
    }),
  );

  let savedBody: unknown;
  let authorization: string | undefined;
  await page.route(
    'https://api.example.test/v1/household-settings',
    (route) => {
      savedBody = route.request().postDataJSON();
      authorization = route.request().headers().authorization;
      return route.fulfill({
        contentType: 'application/json',
        json: householdSession,
      });
    },
  );

  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('spinbutton', { name: 'Chris Calories' }).fill('2600');
  await page.getByRole('button', { name: 'Save targets' }).click();

  await expect(page.getByText('Targets saved.')).toBeVisible();
  expect(authorization).toBe('Bearer test-access-token');
  expect(savedBody).toEqual(
    expect.objectContaining({
      people: expect.arrayContaining([
        expect.objectContaining({
          id: '00000000-0000-4000-8000-000000000101',
          macroTargets: expect.objectContaining({ kcal: 2_600 }),
        }),
      ]),
      snackReserve: 0.15,
    }),
  );
});

test('reviews a recipe webpage and its primary photo before saving', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({ contentType: 'application/json', json: householdSession }),
  );
  await page.route('https://api.example.test/v1/recipes', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: { items: [], nextCursor: null },
    }),
  );
  await page.route('https://images.example.test/primary.jpg', (route) =>
    route.fulfill({
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
      contentType: 'image/png',
    }),
  );

  let previewBody: unknown;
  await page.route(
    'https://api.example.test/v1/recipe-imports/preview',
    (route) => {
      previewBody = route.request().postDataJSON();
      return route.fulfill({
        contentType: 'application/json',
        json: {
          draft: {
            description: 'A quick imported dinner.',
            ingredients: [
              {
                name: 'pasta',
                preparationNote: '',
                quantity: 200,
                unit: 'g',
              },
            ],
            instructions: ['Boil the pasta.'],
            mealTypes: ['dinner'],
            nutrition: {
              carbsGrams: 70,
              fatGrams: 10,
              kcal: 450,
              proteinGrams: 20,
            },
            nutritionProvenance: {
              confidence: 'confirmed',
              source: 'schema_org',
            },
            photoStaged: true,
            photoUrl: 'https://images.example.test/primary.jpg',
            servingCount: 2,
            source: {
              name: 'Example Cook',
              url: 'https://recipes.example.test/tomato-pasta',
            },
            tags: { cuisines: ['Italian'], flavours: [], proteins: [] },
            title: 'Web tomato pasta',
          },
          importId: '00000000-0000-4000-8000-000000000301',
          kind: 'preview',
          warnings: [],
        },
        status: 201,
      });
    },
  );

  await page.goto('/');
  await page.getByRole('button', { name: 'Import recipe' }).click();
  await page
    .getByLabel('Recipe URL')
    .fill('https://recipes.example.test/tomato-pasta');
  await page.getByRole('button', { name: 'Review recipe' }).click();

  await expect(
    page.getByRole('heading', { name: 'Review imported recipe' }),
  ).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Web tomato pasta');
  await expect(
    page.getByRole('img', { name: 'Primary photo for Web tomato pasta' }),
  ).toBeVisible();
  await expect(
    page.getByText(/This photo will be copied into MacroMap when you save/u),
  ).toBeVisible();
  expect(previewBody).toEqual({
    url: 'https://recipes.example.test/tomato-pasta',
  });
});

test('explains an auto-paused database and offers a retry', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'macromap.tokens',
      JSON.stringify({
        accessToken: 'test-access-token',
        expiresAt: Date.now() + 60_000,
      }),
    );
  });
  await useCognitoConfig(page);
  await page.route('https://api.example.test/v1/session', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: {
        error: {
          code: 'DATABASE_WAKING',
          message: 'MacroMap is waking its database.',
        },
      },
      status: 503,
    }),
  );

  await page.goto('/');

  await expect(
    page.getByRole('heading', { level: 1, name: 'Waking the kitchen' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Try again now' }),
  ).toBeVisible();
});
