# API conventions

Status: Phase 5c complete
Last reviewed: 2026-08-24

## Phase 1 session endpoint

`GET /v1/session` is the first authenticated endpoint. API Gateway validates
the Cognito token and the handler uses only its `sub` claim to locate the
household. A successful response is strictly validated as:

```json
{
  "household": {
    "displayName": "Chris & Alex",
    "id": "00000000-0000-4000-8000-000000000001",
    "snackReserve": 0.15
  },
  "people": [
    {
      "displayName": "Chris",
      "id": "00000000-0000-4000-8000-000000000101",
      "macroTargets": {
        "carbsGrams": 300,
        "fatGrams": 80,
        "kcal": 2500,
        "proteinGrams": 180
      },
      "slug": "chris"
    }
  ]
}
```

The real household returns both active profiles in display order. Missing JWT
identity returns `401`; a valid but unbound Cognito identity returns `403`; and
a database resume or temporary Data API failure returns `503` with code
`DATABASE_WAKING`. The web app treats that last response as a retryable waking
state.

## Household settings

`PUT /v1/household-settings` replaces the complete planning settings for the
authenticated household. The request contains `snackReserve` as a fraction and
one complete set of daily targets for every active person:

```json
{
  "people": [
    {
      "id": "00000000-0000-4000-8000-000000000101",
      "macroTargets": {
        "carbsGrams": 300,
        "fatGrams": 80,
        "kcal": 2500,
        "proteinGrams": 180
      }
    }
  ],
  "snackReserve": 0.15
}
```

The Cognito `sub` determines the household. Every supplied person identifier
must belong to that household, and every active person must appear exactly
once. The household reserve and all targets are saved in one transaction. A
successful response is the updated session shape above.

## Resource and transport conventions

- All application endpoints use HTTPS and live below `/v1`.
- JSON keys use `camelCase`; URL path segments use lower-case plural nouns.
- Request and response bodies are validated by schemas in `packages/contracts`.
- Content types must be explicit. Successful JSON responses use
  `application/json`.
- Timestamps are UTC RFC 3339 strings. Meal and week dates are local ISO
  `YYYY-MM-DD` values interpreted in `Europe/London`.
- Resource identifiers are opaque UUIDs. Clients must not infer ordering,
  ownership, or resource type from an identifier.
- The authenticated Cognito JWT `sub`, not a request field, determines the
  account identity.

## Errors

Errors use one envelope:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "The request could not be validated.",
    "requestId": "request-123",
    "details": {}
  }
}
```

- `code` is a stable `UPPER_SNAKE_CASE` application code.
- `message` is safe to show to the user and must not expose implementation or
  security details.
- `requestId` correlates safe structured logs and is omitted only when no
  request context exists.
- `details` is optional structured information defined by the specific error.
- Stack traces, SQL errors, upstream response bodies, and secrets never cross
  the API boundary.

Common status mapping:

| HTTP status | Meaning                                                |
| ----------- | ------------------------------------------------------ |
| 400         | Malformed request or failed validation                 |
| 401         | Missing or invalid authentication                      |
| 403         | Authenticated but not permitted                        |
| 404         | Resource absent within the authenticated household     |
| 409         | Version, idempotency, or state conflict                |
| 422         | Structurally valid request that violates a domain rule |
| 429         | Bounded rate or usage limit reached                    |
| 500         | Unexpected internal failure                            |
| 503         | Temporary dependency wake-up or availability failure   |

## Mutations and retries

- Retriable create operations accept an idempotency key where a natural
  resource key is insufficient.
- Aggregates with realistic concurrent editors use a monotonically increasing
  version and reject stale updates with `409`.
- Household settings are whole-form, last-write-wins in the single-login MVP.
  Add versioning only if concurrent household editing becomes a real need.
- Scheduled work uses a natural uniqueness key, such as household plus week
  start. Add a separate invocation key only when the natural key is
  insufficient.
- Mutations are transactional at the domain aggregate boundary.

Interactive generation replaces the single draft identified by household and
week start in one transaction. Scheduled generation leaves that draft
unchanged when it already exists; the same unique household/week key also
prevents a concurrent retry from creating a duplicate.

## Lists

- Small bounded child collections may be returned inline.
- Potentially unbounded top-level lists use opaque cursor pagination.
- Sorting is explicit and stable, with the resource identifier as a final
  tie-breaker.
- Filtering values are validated and unknown filters are rejected rather than
  ignored.

Detailed endpoint schemas are introduced with their owning product slice. This
document defines shared behaviour, not permission to invent endpoints ahead of
requirements.

## Recipe library endpoints

- `GET /v1/recipes` returns active recipe summaries. `sort=updated` is the
  default; `sort=title` provides case-insensitive A-Z order. An optional
  case-insensitive `search` matches recipe titles and ingredient names. Search
  is limited to 100 characters. An optional `mealType` of `breakfast`, `lunch`,
  `dinner`, or `library-only` filters the complete collection. An optional
  opaque `cursor` continues the same filters and sort; a cursor cannot be
  reused with different list settings.
- `GET /v1/recipes/{recipeId}` returns the complete editable recipe.
- `PUT /v1/recipes/{recipeId}` creates or replaces that recipe as one
  transaction. The client supplies the UUID, so retrying the same request does
  not create a duplicate.
- `DELETE /v1/recipes/{recipeId}` archives the recipe and returns `204`.
- `PATCH /v1/recipes/meal-types` adds and removes explicit meal-type tags for
  up to 500 recipe IDs in one transaction and returns `204`. The `add` and
  `remove` lists must be disjoint. The update is idempotent and fails without
  changing anything if any recipe is unavailable to the household.
- `POST /v1/recipes/{recipeId}/photos` validates the declared JPEG, PNG, or WebP
  type and maximum 5 MiB size, then returns a short-lived staged upload.
- `PUT /v1/recipes/{recipeId}/photos/{uploadId}` verifies the staged object's
  size and file signature, publishes it, and returns its short-lived view URL.
- `DELETE /v1/recipes/{recipeId}/photos` removes the current photo and returns
  `204`.

A recipe document contains its title, description, serving count, ordered
structured ingredients, zero or more ordered instructions, explicit meal types,
editable cuisine/protein/flavour tags, and optional per-serving kcal, protein,
carbohydrate, and fat. An empty meal-type list marks a recipe as library-only
and excludes it from planning. Responses include nullable
`nutritionProvenance`, a nullable signed `photoUrl`, and a `planningStatus` of
`ready`, `needs-nutrition`, or `library-only`. Provenance distinguishes
confirmed manual values, reviewed Schema.org values, legacy CoFID estimates,
and current bundled nutrition-database estimates with per-match source
versions, confidence, converted mass, and selected ingredient matches.

When nutrition is omitted, saving tries the bundled nutrition database using
exact matches, explicit aliases, and bounded low-confidence rules for familiar
UK ingredient wording. It contains CoFID 2021 and versioned household or
approved UK reference-label profiles. Unqualified egg noodles default to fresh; explicit fresh, dried,
and cooked qualifiers are otherwise preserved. Direct weights,
ingredient-specific measures, label measures, and conservative default
household quantities are supported. Owner-reviewed household quantities are
medium confidence; unreviewed defaults remain low confidence. Recipe imports also
recognise leading list bullets, simple multiplicative masses such as `2 x
200g`, common written and qualitative measures, citrus shorthand, and a
standalone salt or pepper line as one pinch. These inferred structures remain
editable during review. The response records every converted or assumed
weight; explicitly allowlisted dried seasonings up to 10 g may be omitted and
are recorded too. Curry powder, garam masala, sesame seeds, onion granules, and
chilli flakes are always calculated. A complete estimate is stored with the recipe. Otherwise
nutrition stays absent and the recipe remains unavailable to the future
planner. Confirmed manual or valid imported nutrition is retained. Missing
instructions remain valid for storage, planning, and cooking. The editor and
recipe detail show every unmatched ingredient or unsupported measure when an
estimate cannot be completed.

Recipe edits are whole-document, last-write-wins operations for the single-login
MVP. The Cognito `sub` determines ownership; recipe requests never accept a
household identifier.

Photo operations first verify that the recipe belongs to the authenticated
household. Signed URLs expire after five minutes. The browser uploads directly
to the private bucket, but the staged object is not displayed until the API has
validated its actual bytes. Unfinished staging objects expire after one day.

## Recipe import endpoints

- `POST /v1/recipe-imports/preview` accepts either bounded Schema.org Recipe
  JSON/JSON-LD or an HTTP(S) recipe URL. URL imports fetch the page on the
  server, extract its JSON-LD, and copy only the first usable photo into
  temporary private storage. When a document contains multiple recipes, the
  endpoint returns candidate titles and requires the user to choose one before
  creating a preview.
- A preview may contain incomplete fields and review warnings. It is not a
  recipe and cannot appear in planning or the recipe library.
- `POST /v1/recipe-imports/{importId}/save` accepts the complete, corrected
  recipe. The import UUID becomes the recipe UUID, making retries idempotent.
  Only a preview owned by the authenticated household can be saved.
- The supplied or extracted JSON, extracted draft, warnings, and reviewed
  recipe link are retained. Reusing an import for another recipe returns `409`.

Direct JSON importing performs no network or AI call. Valid supplied nutrition
is retained; otherwise a structurally complete recipe receives the same bundled
nutrition-database attempt and review warnings before saving. Direct JSON previews identify a
primary photo but do not copy it. URL imports are limited to public IPv4 HTTP(S)
targets on standard ports, five redirects, eight seconds, and 1 MiB. Every
redirect is resolved and checked again. Photos are limited to 5 MiB and JPEG,
PNG, or WebP content whose bytes match its declared type. Imported photos are
published only when the reviewed recipe is saved.

Before the preview, imported whole onion or red onion is converted to onion
granules, onion powder is normalised to granules, and fresh chilli is converted
to chilli flakes using the approved household measures. The original supplied
content remains stored with the import.

## Weekly plan endpoints

- `GET /v1/weekly-plans` returns the authenticated household's approved weeks,
  newest first, for the plan-history selector.
- `GET /v1/weekly-plans/{weekStart}` returns the authenticated household's
  draft or approved plan for a Monday `YYYY-MM-DD` week start. `approvedAt` is
  null for a draft and an ISO timestamp for an approved plan. It returns
  `404 PLAN_NOT_FOUND` before a plan exists.
- `POST /v1/weekly-plans/{weekStart}/generate` deterministically creates or
  replaces that draft. An existing draft requires its current `version` and
  preserves pins by default; `preservePins: false` starts over. It returns
  `MACRO_TARGETS_REQUIRED` with status 422 until every active profile has
  complete targets.
- `PATCH /v1/weekly-plans/{weekStart}` applies one versioned `replace-meal`,
  `set-portion`, or `set-pin` action. Replacement accepts a saved
  planning-ready recipe tagged for that meal type. Portion changes select one
  profile and one of `0.5`, `0.75`, `1`, `1.5`, or `2` servings.
  In a draft, replacement and portion changes leave every other slot unchanged
  and pin the changed meal. In an approved week, pins are unavailable and past
  dates are immutable; today's and future changes refresh only the affected
  snapshot, recalculate daily macros, and reconcile active grocery requirements
  in the same transaction. Existing grocery additions, overrides, removals, and
  checked state are retained. Previously stored 0.25-serving portions remain
  readable but cannot be generated or selected. A stale plan or grocery-list
  version returns `409` without a partial update.
- `POST /v1/weekly-plans/{weekStart}/approve` accepts the current plan
  `version`. It snapshots the complete recipe behind every occupied slot,
  removes draft-only pins, derives the active grocery list from those snapshots,
  and commits all three changes atomically. A concurrent draft change returns
  `409 PLAN_VERSION_CONFLICT`; repeat approval returns
  `409 PLAN_ALREADY_APPROVED`.
- `POST /v1/weekly-plans/{weekStart}/revise` accepts a trimmed free-text
  `instruction` of at most 500 characters and the current draft `version`.
  OpenAI translates it into at most four constrained operations; MacroMap then
  validates all referenced dates, profiles, recipes, meal types, pins, and
  serving values before deterministic minimal-change planning. One bulk
  meal-type restriction can replace every nonconforming unpinned slot from an
  allowlist of matching saved recipes. A high-confidence interpretation must
  contain at least one operation. The response contains the versioned draft, a
  short interpretation summary, and the exact meal or portion changes.
  Low-confidence or unsupported requests return `422 REVISION_NEEDS_REVIEW`
  without changing the draft. Provider failure
  returns `503 AI_UNAVAILABLE`, the monthly application ceiling returns
  `429 AI_BUDGET_REACHED`, and stale versions return
  `409 PLAN_VERSION_CONFLICT`.
- `GET /v1/weekly-plans/{weekStart}/grocery-list` returns a discriminated
  response. `kind: provisional` derives items from the exact draft version.
  `kind: active` returns the independently versioned stored list created from
  approval snapshots. Both preserve exact batch scaling, solid measures in
  grams, true liquids in millilitres, reliable canonical consolidation, and
  visible review flags.
- `PATCH /v1/weekly-plans/{weekStart}/grocery-list` applies one versioned
  `add-item`, `update-item`, `remove-item`, or `set-checked` action to an active
  list. Generated-item removals are retained internally so a later
  recalculation cannot silently restore them; user-added items are removed
  outright. A stale list version returns
  `409 GROCERY_LIST_VERSION_CONFLICT`.

The response contains seven ordered days. Each day contains breakfast, lunch,
and dinner slots; independently allocated quarter-serving portions; the total
batch servings to cook; and planned-versus-target kcal, protein, carbohydrate,
and fat for every profile. Each slot also states whether it is pinned.
Automatic generation gives no person more than one recipe serving; explicit
human overrides may use 1.5 or 2 servings.
The calorie target excludes the household snack reserve; protein,
carbohydrate, and fat show the full daily targets. A day is in range when
calories are within 10% of the non-snack target, protein reaches at least 90%,
and carbohydrate and fat are each 70-110% of their full targets. Empty slots
and unsatisfied objectives remain visible through machine-readable diagnostics
rather than making generation fail.

A normal week targets at least three distinct breakfasts, four distinct
lunches, and five distinct dinners. Breakfasts normally appear no more than
three times; lunches and dinners normally appear no more than twice. The
response reports a meal-type-specific diagnostic when the planner cannot meet
one of these best-effort targets. It likewise avoids placing the same recipe in
multiple slots on one day and reports when that is unavoidable.

Regeneration treats every pinned meal as fixed before search begins, including
pins later in the week. Their portions, macros, repetition, flavour, history,
and ingredient reuse all affect the alternatives. Pins override best-effort
variation and macro objectives; any resulting shortfall remains visible in the
diagnostics. A separate start-over request removes all pins.

Material macro-range breaches take priority over variation. Once a plan is
inside the accepted ranges, repetition and flavour objectives are evaluated
before small differences in exact calorie or protein proximity.

Only active, unarchived, planning-ready saved recipes are candidates. The
planner uses the previous 14 days of stored dinners as a penalty and never
calls AI. Generation changes only the selected week's current draft. A trusted
Friday schedule invokes the same deterministic application path and creates
the next week's draft only when one does not already exist. Phase 5a implements
approval, immutable meal snapshots, and persistent grocery edits. Phase 5b adds
approved-plan history and safe current/future edits based on those snapshots.
Phase 5c adds bounded conversational revision of the current draft; ordinary
generation remains deterministic and makes no AI call.
