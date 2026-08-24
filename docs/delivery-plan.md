# MacroMap MVP delivery plan

Status: Approved implementation sequence; Phase 5c complete
Last reviewed: 2026-08-24

## Delivery principles

MacroMap is delivered as small authenticated vertical slices. Each phase ends
with working behaviour, automated tests, updated documentation, and a reviewable
diff. Production is never deployed from a developer machine.

The order below is intentional: later work depends on stable recipe, nutrition,
and snapshot contracts. A human-approved merge authorises its automatic
production deployment.

Current progress:

- Phase 0 is complete and merged.
- Phase 1 is deployed in production. Database initialization, household login,
  private-session smoke testing, and Aurora pause/resume verification completed
  on 17 August 2026.
- Phase 2 is complete. Macro targets, snack reserve settings, the manual recipe
  library, bulk meal-type editing, private photos, and cooking mode are
  implemented.
- Phase 3 is complete. Direct JSON and URL-based Schema.org import, mandatory
  review, primary-photo copying, and deterministic bundled nutrition estimates
  are implemented.
- Phase 4a is complete. Recipe search, sorting, and bulk meal-type filtering
  cover the full saved collection.
- Phase 4c is complete. The app generates and displays a deterministic weekly
  draft with per-profile portions, macro summaries, same-day duplicate
  avoidance, meal-type variation, recent dinner penalties, and shortfall
  diagnostics. Portions can be adjusted per profile, recipes can be replaced
  and pinned, and regeneration plans every unpinned slot around the fixed
  meals. Generation uses a dedicated bounded planning Lambda and is covered at
  a 500-recipe library size.
- Phase 4d is complete. The current draft produces an authenticated provisional
  grocery list that scales exact recipe quantities by planned batch size,
  consolidates compatible units and reliable ingredient identities, and
  updates after every plan change. Ambiguous units remain separate and visible
  for human review.
- Phase 4e is complete. Planner tie-breaking has an identifier fallback, and a
  single DST-aware Friday schedule creates the next week's draft only when it
  does not already exist. Retries and concurrent creation remain idempotent.
- Phase 5a is complete. Approval records immutable per-slot recipe
  snapshots, removes draft-only pins, and creates an independently versioned
  active grocery list. The active list supports additions, edits, removals, and
  checked state. The owner applied and verified the additive
  `007-active-week.sql` production schema update on 23 August 2026; release now
  runs on that schema.
- Phase 5b is complete. Today's and future approved meals support
  direct recipe replacement and human portion changes. Each change updates
  only the affected snapshot, recalculates macros from approved snapshots, and
  reconciles the grocery list while retaining additions, overrides, removals,
  and checked state. Past meals are read-only, and approved weeks are available
  from plan history. This slice needed no database schema update.
- Phase 5c is complete. A bounded OpenAI interpretation step turns
  free text into a strict, versioned intent; deterministic code validates and
  applies the smallest viable draft change, including whole-week meal-type
  restrictions backed by matching saved recipes. The USD 5 monthly application
  ceiling is reserved before every attempt and usage is recorded. The owner
  applied and verified its additive `008-ai-calls.sql` production schema update,
  created its runtime secret, and deployed the slice on 24 August 2026.
- Phase 6 has not started.

## Phase 0: Repository and contracts

Deliverables:

- npm workspace and shared TypeScript configuration;
- formatting, linting, type checking, unit tests, and build commands;
- package boundaries described by the technical architecture;
- initial API error and identifier conventions;
- local PostgreSQL development setup;
- pull-request CI with dependency install, lint, type check, tests, build, CDK
  assertions, and CDK synthesis; and
- committed lockfile and dependency policy.

Exit criteria:

- a clean checkout can run all validation with documented commands;
- tests and builds do not contact AWS, OpenAI, or USDA; and
- architectural and cost controls are represented by tests where practical.

## Phase 1: Deployable authenticated vertical slice

Deliverables:

- static Next.js application with responsive shell;
- Cognito managed login and logout;
- authenticated `/v1/session` endpoint;
- initial household and Chris/Alex profiles;
- Aurora Serverless v2, Data API, Drizzle schema, and initial schema SQL;
- CloudFront, private S3 origin, and `macromap.chrismatthews.me`;
- documented least-privilege requirements for an owner-created GitHub OIDC role;
- automatic production deployment after a reviewed merge to `main`;
- completed owner-run first-release database initialization;
- USD 8 and USD 15 budget notifications; and
- a waking-database state in the web application.

The existing account-level GitHub OIDC provider is reused. One dedicated
MacroMap deployment role is required. The human owner creates this account
prerequisite manually; no repository workflow provisions it. Application
deployment remains CI-only. Its ARN is the only repository variable; the budget
notification email remains an environment secret.

The static application receives generated non-secret environment identifiers
through a deployment-time `/config.json`. During the first release, the human
owner applied the committed initial SQL and bound the first Cognito `sub` in one
transaction. The one-time runner was then removed. Browser-supplied household
ownership remains prohibited.

Exit criteria:

- an unauthenticated caller cannot read application data;
- the one household login can load both planning profiles;
- the database pauses to zero and successfully resumes;
- no resource outside the approved architecture appears in CDK diff; and
- only a protected merge to `main` or an explicit human retry can start the
  production workflow.

## Phase 2: Profiles and recipe library

Deliverables:

- editable per-person kcal, protein, carbohydrate, and fat targets;
- snack reserve configuration defaulted to 15%;
- recipe list, detail, create, edit, and archive flows;
- structured ingredients and optional instructions;
- explicit meal-type and editable inferred tags;
- bulk add/remove editing for breakfast, lunch, and dinner tags;
- optional private recipe-photo upload; and
- mobile-friendly cooking mode without timers or offline support.

Exit criteria:

- a recipe can be created manually and cooked at a selected scale, with a clear
  placeholder when instructions have not been added;
- recipes missing a usable yield or quantities cannot enter automatic planning;
- authoritative nutrition survives ingredient edits until the user explicitly
  chooses re-estimation; and
- all household-owned resources enforce authorisation in repository queries.

## Phase 3: Import and nutrition estimation

Deliverables:

- direct Schema.org `Recipe` JSON/JSON-LD import;
- URL fetching with Schema.org extraction first;
- mandatory import-review screen;
- versioned CoFID ingestion;
- ingredient matching, confidence, provenance, and review warnings; and
- deterministic recipe nutrition calculation.

Exit criteria:

- imports never save without human review;
- fixtures cover malformed JSON-LD, multiple recipe nodes, missing yields,
  ambiguous quantities, prompt-injection text, redirect loops, private-network
  targets, oversized responses, invalid image data, and inaccessible URLs;
- estimated nutrition is reproducible from stored matches and quantities; and
- nutrition-estimation failure does not block manual or valid Schema.org
  imports.

## Phase 4: Weekly planner and grocery list

Deliverables:

- **4a — Recipe discovery:** case-insensitive title and ingredient search, plus
  recent-update and A-Z sorting, across the complete recipe library; bulk edit
  also filters by meal type or the absence of one.
- **4c — Timetable and planning:** Monday-to-Sunday breakfast, lunch, and dinner
  slots; automatic quarter-serving portion allocation capped at one serving
  per person, with 1.5- and 2-serving human overrides; sensible batch rounding;
  a deterministic bounded planner; shortfall diagnostics; daily macro summaries;
  same-day duplicate avoidance; the three-breakfast, four-lunch, and five-dinner
  variety targets; the two-week dinner-history penalty; direct recipe
  replacement and portion adjustment; pinned-aware regeneration; and isolated
  planner compute sized for a 500-recipe library.
- **4d — Grocery generation:** a provisional grocery list generated from the
  current plan, with exact portion scaling, compatible-unit and
  canonical-ingredient consolidation; solid household measures are reconciled
  in grams while true liquids remain in millilitres. Ordering is deterministic
  and quantities that cannot be safely combined remain visibly marked.
- **4e — Hardening:** stable deterministic tie-breaking and idempotent Friday
  17:00 `Europe/London` draft generation through the bounded planner Lambda.

Exit criteria:

- search and sorting operate across the complete recipe library rather than
  only the currently loaded page;
- golden tests cover the full priority order, meal-type repetition, impossible
  targets, deterministic tie-breaking, pinned meals, and DST;
- the scheduler cannot create duplicate weekly drafts;
- no AI call occurs during ordinary plan generation.

## Phase 5: Review, conversational revision, and active week

Deliverables:

- structured interpretation of conversational revisions;
- minimal-change re-planning and a consequential-change summary;
- draft approval with immutable recipe snapshots and an active grocery list
  reconciled exactly to those snapshots;
- preservation of grocery additions, overrides, deletions, and checked state;
- past-meal freezing with current/future edits; and
- approved-plan history.

Delivery slices:

- **5a — Approval and active groceries:** immutable per-slot recipe snapshots,
  atomic approval, and an independently editable active grocery list. Draft
  pins end at approval.
- **5b — Active-week safety and history:** preserve snapshots and grocery
  decisions through atomic current/future meal changes, freeze past meals, and
  expose approved plan history. Implemented without another table or schema
  update.
- **5c — Conversational revision:** bounded structured AI interpretation,
  deterministic validation, and the smallest viable plan change. Implemented
  with a 500-recipe limit, no provider-side response storage, one retry only
  for invalid structured output, whole-meal-type restrictions represented as a
  single operation, and an application-enforced USD 5 monthly ceiling.

Exit criteria:

- explicit changes remain local when the resulting plan is acceptable;
- re-planning expands to the smallest viable set of substitutions;
- later recipe edits do not alter approved snapshots; and
- conversational text cannot bypass planner constraints or execute arbitrary
  application operations.

## Phase 6: Release hardening

Deliverables:

- accessibility and mobile interaction review;
- browser-native routing and history navigation so back, forward, and swipe
  gestures do not re-enter authentication or produce an auth error;
- cold-start, timeout, retry, and failure-state testing;
- production backup/restore runbook;
- cost-tag, budget, log-retention, concurrency, and auto-pause verification;
- dependency and security review;
- seeded demonstration data or an onboarding path; and
- final MVP acceptance checklist against every product requirement and explicit
  exclusion.

Exit criteria:

- all validation passes from a clean checkout;
- infrastructure matches the approved CDK diff;
- actual post-deployment idle behaviour is measured;
- remaining limitations are documented without being disguised as completed;
  and
- the human owner explicitly accepts the MVP.

## Phase N: Future improvements

These are deliberately outside the MVP delivery sequence and have no current
delivery commitment:

- AI-assisted extraction from recipe webpages without usable Schema.org data;
  and
- cached USDA FoodData Central fallback for ingredients that the bundled
  nutrition database cannot match confidently; and
- additional recipe-library filtering by structured attributes such as
  planning readiness, cuisine, protein, or flavour; and
- recipe difficulty and preparation, cooking, and total time, with a weekly cap
  on demanding recipes; and
- per-person meal attendance, including partial-day macro handling and
  one-person or empty meal slots.

## CI and deployment workflows

### Pull-request validation

The pull-request workflow is read-only with respect to production. It runs:

1. lockfile-based dependency installation;
2. formatting and lint checks;
3. TypeScript type checking;
4. unit and PostgreSQL integration tests;
5. critical Playwright journeys against local fixtures;
6. production builds;
7. CDK assertion tests and synthesis; and
8. a cost-impact summary for infrastructure changes.

No PR workflow calls OpenAI, mutates AWS, applies production schema updates, or
deploys.

### Production deployment

Production deployment:

- runs only from committed `main` through GitHub Actions;
- starts automatically after a merge, with manual dispatch available for retry;
- uses GitHub OIDC rather than stored AWS credentials;
- uses one owner-created deployment role;
- produces a CDK diff before deploying the same cloud assembly;
- treats the human merge decision as deployment approval;
- uses concurrency control to prevent overlapping deployments; and
- records the deployed commit and stack outputs.

Agents may build or repair this workflow only through pull requests. They must
never push or merge to `main`, and must not manually dispatch a retry unless the
human explicitly asks.

### Database initialization and later schema changes

The zero-data first release used one committed initial SQL file. The human owner
completed that operation on 17 August 2026, and the executable runner has been
removed. The SQL remains the historical baseline and a local integration-test
fixture; it must never be reapplied to production.

Schema changes use reviewed, forward-only SQL files applied manually by the
human owner. Destructive or contracting changes require a backup decision and
explicit approval. Use expand-and-contract releases:

1. apply an additive, backward-compatible schema update;
2. backfill through a bounded, resumable operation only if existing rows need
   new values;
3. deploy code using the new shape; and
4. remove the old shape only in a later approved release.

## Validation strategy

- Pure domain tests exercise macros, portions, unit conversion, planning score,
  minimal revisions, and grocery reconciliation.
- Repository integration tests run against real ephemeral PostgreSQL.
- Contract tests validate every API and AI schema.
- Import tests use captured local fixtures, never live recipe websites.
- OpenAI tests use recorded synthetic responses and failure cases, never paid
  calls.
- CDK assertions enforce cost limits such as zero-minimum/one-maximum Aurora,
  no NAT Gateway, one scheduler, finite retention, and bounded concurrency.
- Playwright covers login hand-off through a local auth seam, recipe review,
  draft review, grocery edits, and cooking mode.

Production smoke checks are documented separately and run only after an
approved deployment. Passing local or CI tests must not be described as proof
that production is healthy.

## Definition of done for every slice

A slice is complete only when:

- acceptance behaviour is implemented;
- relevant unit, integration, contract, and browser tests pass;
- lint, type check, build, CDK synth, and diff checks pass where applicable;
- security and cost impacts are stated;
- requirements and architecture documents remain accurate;
- no unrelated user changes are included; and
- deployment, production schema/data, and live-call actions taken or
  deliberately not taken are reported plainly.
