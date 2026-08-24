# MacroMap — MVP Product Requirements

## Product goal

MacroMap is a private, mobile-friendly application that manages weekly meal
planning from saved recipes through to cooking and grocery shopping.

It plans breakfast, lunch, and dinner for two people, balances each person's
daily macros, encourages variety while reusing ingredients, and prepares a
draft automatically every week.

## Household and nutrition

- One household account manages two people: Chris and Alex.
- Each person has individual daily targets for:
  - Kilocalories
  - Protein
  - Carbohydrates
  - Fat
- The application reserves 15% of daily calories for snacks, which it does not
  plan. It does not reserve a fixed share of each macro.
- On complete days, all planned meals are evaluated against these ranges:
  - Calories: the remaining 85%, approximately +/-10%
  - Protein: at least 90% of the full daily target
  - Carbohydrates and fat: 70-110% of the full daily targets
- Targets apply to each person's complete day, not individual meals.
- Both people eat the same recipe at each meal but may receive different
  portions.
- Automatic planning uses quarter-serving increments from 0.5 to one serving
  per person. A human can override a planned portion to 1.5 or 2 servings.
- The planner prioritises sensible serving sizes over mathematically perfect
  macro matching.

## Weekly planning

- Every week contains breakfast, lunch, and dinner slots for Monday through
  Sunday, with both people included in every MVP slot.
- A draft for the following Monday through Sunday is generated every Friday at
  17:00 in the `Europe/London` timezone.
- Generation accounts for GMT and British Summer Time automatically.
- Only one draft is created for a given week, and it is never automatically
  approved.
- Plans use only recipes saved by the user. The planner must never invent
  recipes.
- If the library cannot satisfy every objective, the planner produces its best
  attempt and clearly explains the shortfalls.

Planner priorities, in order:

1. Sensible portions and cooking quantities
2. Avoidance of material daily macro-range shortfalls
3. Avoidance of the same recipe in multiple slots on one day
4. Dinner uniqueness
5. Breakfast and lunch repetition targets
6. Flavour and cuisine variation within each meal type
7. Avoidance of recently served dinners
8. Exact calorie and protein proximity within the acceptable ranges
9. Reuse of ingredients across the week

Plans inside the accepted calorie, protein, carbohydrate, and fat guardrails
are compared on variety before small differences in exact macro fit. This keeps
macro safety ahead of variety without allowing a fractionally closer meal to
dominate the whole week.

Repetition rules:

- A recipe should not appear in more than one meal slot on the same day.
- A normal week should contain at least three distinct breakfasts, with no
  breakfast appearing more than three times.
- A normal week should contain at least four distinct lunches, with no lunch
  appearing more than twice.
- A normal seven-dinner week should contain at least five distinct dinner
  recipes.
- No dinner should normally appear more than twice.
- Dinners used during the previous two weeks receive a soft penalty but remain
  eligible.
- These are best-effort targets. If the saved recipe library or higher-priority
  macro constraints prevent them, the draft explains the shortfall, including
  any unavoidable same-day repetition.

## Recipe management

Recipes can be added through:

- A webpage URL
- Direct Schema.org `Recipe` JSON or JSON-LD
- Manual entry

URL imports require valid Schema.org recipe data. A recipe from a page without
usable Schema.org data can still be entered manually.

Every import opens a mandatory review screen before saving. The user can
correct:

- Title and description
- Yield and serving count
- Structured ingredient names, quantities, and units
- Instructions
- Meal-type tags
- Nutrition
- Source attribution
- Photo
- Inferred descriptive attributes

Before review, imports apply the household's approved cooking substitutions:
whole onion or red onion becomes onion granules, onion powder is normalised to
onion granules, and fresh chilli becomes chilli flakes. The imported source is
retained unchanged alongside the editable normalised ingredients.

Instructions are optional. A recipe without them can be saved, planned, and
shown in cooking mode with a clear placeholder until instructions are added.

Breakfast, lunch, and dinner eligibility must be explicitly tagged. Cuisine,
primary protein, and flavour attributes may be inferred automatically but
remain editable. These inferred attributes are used only as soft planning
signals.

A recipe may have no meal-type tags. It remains available in the recipe
library and cooking mode but is explicitly excluded from automatic planning.

Recipe photos are optional. Imported photos are copied into application
storage; recipes without a photo use a neutral placeholder. When an import
contains multiple photos, MacroMap keeps only its primary photo.

The recipe library supports case-insensitive search across recipe titles and
ingredient names. It sorts by recent update by default and can be changed to
title A-Z. Search and sorting apply to the complete saved collection. The user
can also select currently shown recipes and add or remove their breakfast,
lunch, and dinner tags together. Bulk editing opens in a compact list that can
be switched back to recipe tiles, defaults to title order, and retains the
selection while the user searches or changes sorting.
During bulk editing, the complete collection can be filtered to breakfast,
lunch, dinner, or recipes with no meal type.

## Nutrition estimation

- Manually confirmed nutrition takes precedence.
- Valid imported nutrition is retained.
- When nutrition is missing, it is estimated from structured ingredients using
  the bundled nutrition database.
- Estimated values show their source and confidence.
- Unrecognised or ambiguous ingredients are flagged for review.
- A recipe without a usable yield or ingredient quantities is excluded from
  automatic planning until corrected.
- A structurally complete recipe with low-confidence nutrition may still be
  planned, but displays a warning.
- Editing ingredients triggers nutrition re-estimation unless the user has
  supplied authoritative values.
- Up to 10 g of an allowlisted dried herb, spice, or baking agent may be
  recorded and omitted as negligible. Curry powder, garam masala, sesame
  seeds, onion granules, and chilli flakes are always calculated.

## Practical quantities

- Individual portions are automatically allocated in quarter-serving
  increments between 0.5 and one serving.
- Either person's portion can be adjusted directly in the current draft,
  including explicit 1.5- or 2-serving overrides. The meal is then pinned so
  regeneration preserves the chosen portions.
- The combined quantity for both people determines the batch being cooked.
- The whole recipe is scaled proportionally.
- Weights and volumes are displayed at sensible cooking precision rather than
  excessive mathematical precision.
- Grocery calculations and macro estimates reflect the final planned batch.
- Grocery quantities remain package-agnostic; the human decides which package
  sizes to purchase.

## Draft review and revisions

The weekly draft supports both:

- Direct controls for portions, recipe replacement, and meal pins
- A free-text conversational interface

Instructions such as "less chicken this week" apply only to that week and do
not become permanent preferences.

Conversational revision is available only while reviewing the current draft.
It supports direct meal replacement, broad recipe limits such as "less
chicken", meal-type restrictions such as "only overnight oats for breakfast",
and explicit per-person portion changes. Ambiguous or unsupported requests ask
for human review rather than guessing. AI interprets the request; deterministic
application code remains responsible for recipe selection, macros, portions,
pins, and persistence.

When processing a change, the planner:

1. Applies the explicitly requested change.
2. Leaves all other meals unchanged if macro tolerances remain acceptable.
3. Adjusts serving sizes if necessary.
4. Makes the smallest possible number of additional substitutions only when
   required.
5. Clearly reports any consequential changes.

A recipe can be pinned to its current day and meal slot. Regeneration preserves
the pinned recipe and portions, counts them towards macros and variation, and
changes only unpinned slots. Manual replacement or portion adjustment
automatically pins the changed meal. If pins make another planning objective
impossible, pins win and the draft explains the shortfall. Starting over
explicitly removes every pin.

Pins apply only to the current draft. Once a week is active, past meals are
frozen while today's and future meals remain editable.

Drafts use the latest recipe data. Approval snapshots recipe instructions,
nutrition, and quantities so later library edits cannot silently alter the
active plan or grocery list. Subsequent plan revisions create updated snapshots
only for affected meals. Approved weeks remain available as read-only plan and
grocery history once they are in the past.

## Grocery list

- A provisional grocery list appears below the draft timetable.
- It updates as the plan changes.
- On approval, it becomes the active grocery list for the week.
- It includes every required ingredient because pantry contents are not
  tracked.
- Equivalent ingredients and compatible units are consolidated where reliably
  possible.
- Quantities reflect exact recipe requirements rather than retailer package
  sizes.
- Items can be checked, added, edited, or removed.

Simple recalculation rules:

- Generated requirements update when the plan changes.
- User-added items remain.
- User quantity overrides and deletions remain effective for that week.
- Matching items retain their checked state.
- The list represents current requirements only; it does not track surplus
  purchases or purchase history.

## Cooking mode

The mobile-friendly cooking view provides:

- The scaled combined recipe
- Each person's suggested serving
- A checkable ingredient list
- One instruction step at a time, or a clear placeholder when none exist
- An option to keep the screen awake
- The recipe photo or a neutral placeholder

Integrated timers and offline operation are not required.

## History

- Previous weekly plans are retained.
- Dinner history from the preceding two weeks informs recipe-selection scoring.
- Historical plans do not provide analytics, nutrition trends, or reporting in
  the MVP.

## Explicitly out of scope

- Planning snacks
- Micronutrients, fibre, or medical nutrition advice
- Allergy, intolerance, or dietary-safety validation
- Separate recipes for two people attending the same meal
- Multi-component meals such as separately planned mains and sides
- Deliberate leftovers, batch-cooking, or leftover inventory
- Pantry tracking
- Supermarket pricing, package optimisation, retailer integrations, or ordering
- Preparation-time optimisation
- Automatic weather awareness
- Persistent conversational preferences
- Automatically sourcing or inventing recipes
- Native mobile applications
- Push notifications
- Offline cooking
- Integrated cooking timers
- Multiple households or separate household-member accounts
- Grocery surplus reconciliation or purchase history
- Nutrition and meal-plan analytics
- Per-person meal attendance and partial-day planning

## Future improvements

These are not MVP requirements:

- AI-assisted extraction from recipe webpages without usable Schema.org data
- Cached USDA FoodData Central fallback for ingredients that the bundled
  nutrition database cannot match confidently
- Additional recipe-library filtering by structured attributes such as
  planning readiness, cuisine, protein, or flavour
- Recipe difficulty and preparation, cooking, and total time, with a weekly cap
  on demanding recipes
- Per-person meal attendance, including one-person and empty meal slots
