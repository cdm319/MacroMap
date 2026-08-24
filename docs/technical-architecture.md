# MacroMap technical architecture

Status: Approved; Phase 5c complete
Last reviewed: 2026-08-24

## Purpose and authority

This document defines the technical boundaries for the MacroMap MVP. Product
behaviour is defined by `docs/product-requirements.md`; cost constraints are
defined by `docs/cost-model.md`; sequencing and release gates are defined by
`docs/delivery-plan.md`.

If implementation requires violating one of these boundaries, stop and obtain
a human decision before changing the contract or adding infrastructure.

## Architectural drivers

MacroMap is a private application for one authenticated household account and
two planning profiles. It must be deployable and authenticated from the first
vertical slice, run almost entirely on demand, and cost as little as practical
when idle.

The MVP therefore favours:

- serverless, scale-to-zero infrastructure;
- a TypeScript modular monolith rather than distributed services;
- deterministic domain logic for nutrition, planning, scaling, and groceries;
- managed authentication and encrypted managed storage;
- one production environment plus local development;
- explicit limits instead of unbounded autoscaling; and
- CI-only deployments authorised by a reviewed merge to `main`.

The application assumes internet connectivity. A slower first request after an
idle period is an accepted trade-off for allowing PostgreSQL to pause.

## System context

```mermaid
flowchart LR
    Browser["Browser or mobile browser"] --> Web["CloudFront and private S3 web origin"]
    Browser --> Auth["Amazon Cognito managed login"]
    Browser --> API["API Gateway HTTP API"]
    Browser -->|"short-lived signed URLs"| Media["Private S3 recipe media"]
    API -->|"ordinary requests"| ApiLambda["API Lambda"]
    API -->|"draft generation"| PlannerLambda["Planning Lambda"]
    Schedule["EventBridge Scheduler<br/>Friday 17:00 Europe/London"] --> PlannerLambda
    ApiLambda --> DataApi["Aurora Data API"]
    PlannerLambda --> DataApi
    DataApi --> Database["Aurora PostgreSQL Serverless v2"]
    ApiLambda --> Media
    PlannerLambda --> OpenAI["OpenAI Responses API"]
    ApiLambda --> Nutrition["Bundled nutrition data"]
```

## Technology baseline

- Language: TypeScript in strict mode.
- Runtime: current supported Node.js LTS.
- Repository: npm workspaces in a single repository.
- Web application: React and Next.js, statically exported.
- API: API Gateway HTTP API backed by AWS Lambda.
- Validation: Zod at every external boundary.
- Persistence: Aurora PostgreSQL Serverless v2 and Drizzle ORM.
- Infrastructure: AWS CDK in TypeScript.
- Tests: Vitest for unit/integration tests and Playwright for critical browser
  journeys.

Dependency versions are selected during initial repository setup and pinned by
the lockfile. Replacing these choices or introducing another runtime, database,
framework, ORM, cloud, or paid service is an architectural change.

## Repository shape

The intended layout is:

```text
apps/
  web/                 Next.js static web application
  api/                 Lambda entry points and HTTP adapters
packages/
  domain/              Pure business rules and planner
  contracts/           API request/response schemas
  database/            Drizzle schema, repositories, and reviewed SQL files
infra/                  AWS CDK application and assertions
docs/                   Product, architecture, cost, and delivery contracts
```

Packages are boundaries inside one modular monolith, not independently
deployed services. Domain code must not import AWS SDKs, HTTP adapters, or
database implementations.

## AWS deployment

### Regions and DNS

Application resources live in `eu-west-2`. The CloudFront certificate lives in
`us-east-1`, as required by CloudFront. The public application address is
`macromap.chrismatthews.me`.

The existing `chrismatthews.me` public hosted zone is reused. MacroMap must not
create another hosted zone. If the zone cannot be accessed from the deployment
account, deployment stops and reports the required DNS record for a human to
create.

The existing hosted-zone identifier is non-secret deployment configuration
committed with the CDK application. CDK resolves the account from the
authenticated deployment role; GitHub stores only that role's ARN.

### Web application

The Next.js application is statically exported to a private S3 bucket served
through CloudFront using Origin Access Control. Static files are not sensitive;
all application data remains behind the authenticated API.

Server-side rendering, edge functions, and a continuously running Next.js
server are excluded unless a later requirement demonstrates a need for them.

### Authentication and authorisation

Amazon Cognito provides one household login through its managed login pages,
using the authorisation-code flow with PKCE and no client secret in the browser.
Chris and Alex are application-level planning profiles, not separate Cognito
users in the MVP.

Public self-registration is disabled. The human owner created the initial
Cognito user and bound its immutable `sub` to the seeded household during the
first release on 17 August 2026. The one-time executable used for that operation
has been removed. Subsequent account recovery uses Cognito's managed flow. A
different `sub` cannot replace the existing household binding without a
separately reviewed data operation.

API Gateway validates Cognito JWTs. The API derives the authenticated actor from
the validated `sub` claim and never accepts an account identifier supplied by
the browser as proof of ownership. Repository queries must remain scoped to the
authenticated household even though the MVP has only one household.

### API and compute

API Gateway exposes a versioned `/v1` JSON API. One 256 MB ARM64 Lambda handles
ordinary interactive requests with a 20-second timeout and reserved concurrency
of four. Draft generation uses a second 1,024 MB ARM64 Lambda with a 28-second
timeout and reserved concurrency of one. It receives only Data API permissions
and can later serve scheduled weekly planning. Separate entry points isolate
compute-heavy generation without splitting the domain into services.

The API is stateless. Slow or resumable work must be represented by an
idempotent application operation before another queue or orchestration service
is considered. No queue or Step Functions workflow is required for the MVP.

### PostgreSQL

Aurora PostgreSQL Serverless v2 is configured with:

- Aurora Standard storage;
- minimum capacity of `0` ACUs;
- maximum capacity of `1` ACU;
- automatic pause after five minutes of inactivity;
- one writer and no read replica;
- encrypted storage and an RDS-managed secret;
- the Data API enabled; and
- deletion protection and a retained final snapshot in production.

Lambda accesses PostgreSQL through the Data API. This avoids a NAT Gateway,
RDS Proxy, persistent connection pool, and Lambda VPC attachment, while allowing
the cluster to pause. The UI must tolerate database resume latency and show a
clear waking/retry state rather than treating the first timeout as data loss.

Database structure is represented by the Drizzle schema. The committed initial
SQL records the schema and household data used for the first release and creates
fresh databases for local integration tests. It was applied to production once,
on 17 August 2026, and must never be reapplied there.

Production now contains real data. Schema changes use reviewed, forward-only
SQL files under `packages/database/sql/updates`. The human owner applies each
file manually before the code that depends on it is merged. A data migration is
needed only when existing records must be transformed; Phase 2's nullable macro
and photo-marker columns do not require one. No schema runner is included until
repeated changes demonstrate a need for it.

### Object storage

Recipe photos are stored in a separate private S3 bucket. The API issues
five-minute signed upload and download operations after authorisation. Uploads
are staged until the API verifies a maximum size of 5 MiB and a JPEG, PNG, or
WebP file signature. Valid photos replace the recipe's single object; abandoned
staging objects expire after one day. Imports retain source attribution; copied
images are never assumed to be the source of recipe truth. A neutral bundled
placeholder is used when a recipe has no photo.

Server-side URL and image fetching accepts only HTTP(S), applies strict time and
byte limits, validates content type, and sends no user cookies or credentials.
It resolves and revalidates every redirect target and rejects loopback, private,
link-local, metadata-service, and other non-public addresses. Uploaded images
are checked by file signature rather than trusting the supplied extension or
content type. The MVP fetcher supports public IPv4 targets on standard ports,
follows at most five redirects, and allows eight seconds, 1 MiB for a page,
and 5 MiB for its primary image. The bucket blocks public access, uses
S3-managed encryption, has no replication or versioning, and is retained during
an ordinary rollback.

### Scheduling

One EventBridge Scheduler schedule runs at 17:00 every Friday using the
`Europe/London` timezone. The scheduler therefore follows GMT/BST changes.

Generation is idempotent. A unique `(household_id, week_start_date)` database
constraint ensures retries cannot create a second draft for the same week.
Automatic generation creates a draft only; it never approves a plan.

### Configuration and secrets

- The database credential is held in AWS Secrets Manager and managed by RDS.
- The OpenAI API key is held in an owner-managed AWS Secrets Manager secret.
- Non-secret configuration is validated at Lambda startup.
- The static application loads `/config.json` at runtime. Local development
  commits only a `mode=local` seam; CDK generates the production API endpoint,
  Cognito domain, client identifier, and redirect URI during deployment.
- Secrets and tokens must never appear in logs, build artifacts, CloudFormation
  outputs, fixtures, or browser bundles.

## Domain model

The initial relational model should contain these concepts. Names may be
adjusted during detailed schema design without changing their responsibilities.

### Household and profiles

- `household`: the authenticated data boundary.
- `account_identity`: maps a Cognito `sub` to the household.
- `person`: Chris or Alex, including display name, active state, and current
  kcal, protein, carbohydrate, and fat targets.

Targets and all calculated nutrients use decimal values. The 15% snack reserve
is stored as household planning configuration and defaults to `0.15`.

### Recipes

- `recipe`: editable title, description, yield, archive state, optional source
  attribution, optional per-serving nutrition and its provenance, and a
  nullable marker for its private photo.
- `recipe_ingredient`: ordered structured ingredient, amount, unit, and
  preparation note. Imported source text is added with recipe imports.
- `recipe_step`: zero or more ordered cooking instructions.
- `recipe_tag`: explicit meal types and editable inferred descriptors.
- `ingredient`: canonical identity used for nutrition matching and grocery
  consolidation in later planning work.
- `recipe_import`: the original import content, extracted draft, review
  warnings, and nullable link to the recipe created after explicit review.

The MVP stores a compact snapshot of accepted nutrition matches, converted gram
amounts, source version, and confidence in `recipe.nutrition_provenance`. That
keeps each estimate reproducible without introducing canonical-ingredient or
match tables before grocery planning needs them. Existing CoFID-only snapshots
remain valid as the bundled database gains versioned label profiles.

Original ingredient text and source attribution are preserved even after
normalisation. Imported or inferred data never bypasses the mandatory review
step.

### Weekly plans

- `weekly_plan`: one Monday-to-Sunday plan with `draft` or `approved` status,
  approval timestamp, an optimistic-concurrency version, and the validated
  current plan document.
  The document contains the 21 timetable slots, source recipe identifiers,
  combined batch scale, per-profile quarter-serving portions, daily macro
  summaries, generation diagnostics, and which meals are pinned during draft
  review.
- `weekly_plan.meal_snapshots`: a bounded JSONB array containing immutable
  recipe instructions, ingredients, nutrition, quantities, tags, and source
  attribution for each occupied slot at approval.
- `grocery_list`: one independently versioned row per approved plan. Its bounded
  JSONB item array contains generated requirements, user additions, overrides,
  deletion tombstones, and checked state.
- `ai_call`: one small cost-ledger row per attempted optional AI request. A
  pessimistic reservation is written before the provider call, then replaced
  with actual token-derived cost when a valid response is received. Failed
  attempts retain the reservation so the monthly ceiling fails closed.

Phase 4c implements only `weekly_plan`. The whole draft is a small, bounded
aggregate (seven days and 21 slots), so one validated JSONB document keeps reads
and replacements simple without premature child tables. Phase 4d calculates
the provisional grocery list from the current recipe ingredients and planned
batch portions without storing another mutable copy. Phase 5a stores the
snapshots and active grocery list atomically at approval. Keeping each bounded
aggregate in JSONB avoids child tables while preserving independent optimistic
concurrency for the shopping workflow.

Draft pins are review controls and are removed at approval. Approved plans use
their stored snapshots as the source of truth. A today/future portion change
recalculates macros and groceries from those snapshots; an explicit recipe
replacement refreshes only the affected snapshot. The plan, snapshots, and
active grocery requirements are saved in one transaction. Grocery additions,
overrides, removal tombstones, and checked state survive reconciliation.

Historical status is derived from the plan's week rather than a background
status-changing job. Past meal slots are immutable based on the current
`Europe/London` date; today and future slots remain editable.

## Nutrition and units

The bundled nutrition database combines the versioned CoFID dataset for common
UK ingredients with explicit household and approved UK reference-label
profiles.

The current nutrition slice stores:

- the user's original quantity and unit;
- the converted mass for each accepted match;
- the selected food code, name, data source, and version; and
- the conversion source and match confidence.

Metric and avoirdupois weights are converted directly. Common household
measures prefer explicit ingredient densities and item weights. Owner-reviewed
household measures are medium confidence; an unreviewed fallback remains low
confidence. Bounded rules also map familiar UK wording to a close CoFID food at
low confidence. Small, explicitly allowlisted seasonings may be omitted as
negligible up to 10 g; those omissions remain visible and make the estimate
medium unless another ingredient makes it low. Calorie-dense household
exceptions such as curry powder, garam masala, sesame seeds, onion granules,
and chilli flakes are always calculated. Unknown or ambiguous foods remain
without estimated nutrition and are shown for review.

Recipe imports apply the approved household onion and chilli substitutions
before review so stored ingredients, nutrition, and future grocery quantities
agree. The retained import content preserves the original source text.

Only compatible dimensions and confidently equivalent ingredients are merged
in the grocery list. Ambiguous count-to-weight conversions remain separate and
are shown for review. Display rounding never changes the precise quantity used
for nutrition or grocery calculations.

The provisional list scales each ingredient by planned batch servings divided
by the recipe yield. It reuses the stored per-ingredient nutrition weight so
approved items and household measures of solids reconcile in grams; true
liquids convert back to millilitres using the same stored density rules.
High- and medium-confidence deterministic matches allow equivalent ingredient
names and preparation variants to merge. Low-confidence matches use only a
normalised source name and retain a review marker. Dimensions that still cannot
be reconciled remain separate and are also marked for review. Results are
sorted deterministically and rebuilt from the current plan version after each
draft change.

## Planning engine

Planning is deterministic and runs within the application code. It does not ask
an AI model to select meals or calculate macros.

The MVP uses a bounded, seeded search:

1. Build eligible candidates for every meal slot.
2. Reject candidates that violate hard eligibility or portion constraints.
3. Explore recipe and quarter-serving combinations with a bounded beam search.
4. Score complete and partial plans in the exact priority order defined by the
   product requirements.
5. Apply stable tie-breaking using stored identifiers and an explicit seed.
6. Persist the best plan plus machine-readable shortfall diagnostics.

Phase 4c uses each Monday date as the explicit seed, a beam width of 80, and
meal-share targets of 25% breakfast, 30% lunch, and 45% dinner. Automatic
per-person servings range from 0.5 to one in quarter increments. A human may
override a planned portion to 1.5 or 2 servings; regeneration treats that
portion as fixed. During each expansion the planner retains only the best 80
scored states instead of materialising and sorting the full branching layer.
The comparison order and deterministic result are unchanged.

Interactive and scheduled generation run in the dedicated planning Lambda. The
Friday schedule uses the London timezone, skips a week that already has a plan,
and relies on the existing unique household/week constraint to make concurrent
creation safe.

The score must separate hard constraints, lexicographically ordered objectives,
and reporting metrics. Its first nutrition objective penalises only breaches of
the approved daily guardrails: the non-snack calorie target +/-10%, at least 90%
of full daily protein, and 70-110% of full daily carbohydrate and fat. Within
those guardrails, same-day and meal-type variation is evaluated before exact
calorie and protein proximity. Flavour and cuisine variation is evaluated
between successive breakfasts, lunches, and dinners rather than only between
dinners. A single opaque weighted sum must not allow one objective to silently
overwhelm the others.

The search first applies the normal same-day and meal-type repetition limits.
If that draft breaches a daily macro guardrail, it retries with those limits
relaxed and keeps whichever draft has the smaller material macro shortfall.

Pinned meals are fixed inputs before search begins. Their macros, recipe uses,
same-day presence, flavour, history, and ingredients therefore influence every
unpinned choice even when the pin occurs later in the week. A pin preserves the
recipe, day, meal type, and current per-person portions. Direct replacement and
portion adjustment fix every other slot for that operation and pin the changed
meal.

An explicit slot replacement first fixes every unaffected meal. Broad limits
preserve pins and the minimum number of already acceptable occurrences. If the
resulting draft breaches the macro guardrail, the planner keeps pinned and
protected meals fixed, evaluates portions, and prioritises the fewest recipe
substitutions needed to recover the range. Every consequential edit is
reported.

## AI boundary

OpenAI may be used only for:

- editable cuisine, protein, and flavour inference; and
- translating a free-text weekly revision into a constrained structured intent.

The default model is the approved low-cost model recorded in the cost document.
Every response must satisfy a versioned Zod/JSON schema, include only permitted
fields, and pass deterministic validation. One bounded retry is allowed for an
invalid response. Invalid or low-confidence output becomes a review warning;
it is never silently persisted or executed.

Conversational revision calls the Responses API directly from the planner
Lambda with `store: false`, no tools, no MCP server, and no runtime skills. It
sends only the revision text; current draft dates, slots, recipe IDs, titles,
portions, and pins; profile names and internal IDs; and up to 500 saved recipe
IDs, titles, meal tags, bounded cuisine/protein/flavour tags, and six ingredient
names. It does not send nutrition targets or values, cooking instructions,
photos, URLs, groceries, authentication details, or the raw Cognito subject.
The subject is converted to a one-way safety identifier.

The model can propose only `replace-slot`, `limit-recipes`,
`restrict-meal-type`, and `set-portion` operations. Meal-type restrictions carry
an allowlist of matching saved recipe IDs so one bounded operation can cover a
whole week. Application code rejects unknown IDs, wrong meal types, conflicts,
empty high-confidence intents, low confidence, and invalid serving sizes before
any draft write. The existing deterministic planner chooses recipes, checks
macro ranges, preserves pins, and minimises consequential substitutions. The
model never receives database or application tools.

AI does not provide authoritative nutrition, invent recipes, execute database
operations, approve plans, or decide grocery quantities. Prompts, schemas,
model name, token limits, retries, and fallbacks are versioned application
contracts and cost-sensitive configuration.

AI-assisted extraction from webpages without usable Schema.org data and a
cached USDA nutrition fallback are deferred to Phase N. They are not MVP
requirements or deployed application paths.

## API surface

The detailed schemas will live in `packages/contracts`. The intended resource
surface is:

- `/v1/session`, `/v1/household-settings`, and `/v1/people`
- `/v1/recipes`, `/v1/recipes/meal-types`, and `/v1/recipes/{recipeId}`
- `/v1/recipe-imports/preview` and `/v1/recipe-imports/{importId}/save`
- `/v1/weekly-plans`
- `/v1/weekly-plans/{weekStart}`
- `/v1/weekly-plans/{weekStart}/generate`
- `/v1/weekly-plans/{weekStart}/revise`
- `/v1/weekly-plans/{weekStart}/approve`
- `/v1/weekly-plans/{weekStart}/grocery-list`
- signed recipe-photo upload/download operations

Mutations that can reasonably conflict use optimistic concurrency or
idempotency keys. Household settings are a whole-form, last-write-wins update
for the single-login MVP. Error responses use a shared envelope with a stable
machine-readable code and a safe human-readable message.

Recipes use a client-generated UUID and a whole-document `PUT`, making creation
and retries idempotent without another key mechanism. `GET /v1/recipes` uses an
opaque cursor, supports bounded case-insensitive title and ingredient search,
filters by explicit meal type or the absence of one, and sorts by recent update
or title across the complete active collection. The item endpoint reads,
replaces, or soft-archives one recipe. Ingredient, optional instruction, tag,
and recipe rows are saved in one transaction. Every query derives the household
from the validated Cognito `sub`; an identifier owned by another household is
reported as absent.

The meal-type collection endpoint applies one bounded add/remove change to
selected recipes in a transaction. Existing descriptive tags and other recipe
data are untouched, and every selected recipe must belong to the household.

## Security and observability

- HTTPS only, with restrictive CORS for `macromap.chrismatthews.me`.
- Least-privilege IAM per Lambda and deployment workflow.
- Encryption at rest for PostgreSQL and S3.
- S3 public-access blocking enabled on every bucket.
- Structured logs without recipe source bodies, tokens, or secret values.
- Treat fetched recipe text as untrusted data, never as instructions to the AI
  or application.
- Fourteen-day application log retention.
- No X-Ray, paid observability platform, or high-cardinality custom metrics in
  the MVP.
- Health checks must not wake PostgreSQL merely to prove that static hosting is
  available.

## Explicit infrastructure exclusions

The MVP must not introduce these without a new approved architecture and cost
decision:

- NAT Gateway or paid VPC endpoints;
- Application Load Balancer;
- ECS, Fargate, App Runner, EKS, or an EC2 application server;
- RDS Proxy or an always-on RDS instance;
- database replicas or a minimum Aurora capacity above zero;
- Step Functions, queues, or event buses beyond the single scheduler;
- a cloud development or staging environment;
- a second Route 53 hosted zone;
- a paid nutrition, search, monitoring, or analytics service; or
- unbounded AI retries, fallback chains, or autoscaling.
