# MacroMap production deployment runbook

Status: Phase 5c pre-release
Last reviewed: 2026-08-23

## Boundaries

Application and infrastructure deployments run automatically after a reviewed
pull request is merged to `main`. The merge is the human deployment approval.
Agents may prepare or repair the workflow through pull requests, but must never
push or merge to `main` or dispatch a retry without an explicit human request.

Production contains real data. The first-release database initialization is
complete and its executable has been removed. Never apply the initial schema SQL
to production. Future schema or data operations need a reviewed, forward-only
plan and explicit approval.

## Phase 2 schema update record

The owner applied and verified
`packages/database/sql/updates/001-person-macro-targets.sql` in production on 17
August 2026. It added four nullable columns and validation constraints to
`person` without transforming existing data. Do not reapply it to production.

The owner applied and verified
`packages/database/sql/updates/002-recipe-library.sql` in production on 17
August 2026. It created four empty recipe tables and their supporting index
without transforming existing data. Do not reapply it to production.

The owner applied and verified the recipe photo schema update in production on
18 August 2026. The source-controlled update is
`packages/database/sql/updates/003-recipe-photos.sql`. It added one nullable
timestamp to `recipe` without transforming the two existing recipes. Do not
reapply it to production.

## Phase 3 schema update record

The owner applied and verified
`packages/database/sql/updates/004-recipe-imports.sql` in production on 18
August 2026. It added two nullable source-attribution columns to `recipe` and
created an empty `recipe_import` preview table with its expected indexes. It did
not transform existing recipe data. Do not reapply it to production.

The owner applied and verified
`packages/database/sql/updates/005-recipe-nutrition-provenance.sql` in
production on 18 August 2026. It added one nullable JSONB column to `recipe`;
both existing recipes remained unchanged. Do not reapply it to production.

## Phase 4 schema update record

The owner applied and verified
`packages/database/sql/updates/006-weekly-plans.sql` in production on 22 August 2026. It created one empty `weekly_plan` table without altering existing
household, profile, recipe, or import data. Do not reapply it to production.

Phase 4e has no database schema or data operation.

## Phase 5 schema update record

The owner applied and verified
`packages/database/sql/updates/007-active-week.sql` in production on 23 August 2026. It added nullable `approved_at` and `meal_snapshots` columns to
`weekly_plan` and created an empty `grocery_list` table. It did not transform
existing data. Do not reapply it to production.

Phase 5b reuses those columns and rows. It has no database schema or manual data
operation.

Phase 5c requires the reviewed additive
`packages/database/sql/updates/008-ai-calls.sql` update before its application
code is merged. It creates an empty per-household AI usage ledger and its lookup
index. It does not transform existing data. Apply it once, verify the table and
index, then do not reapply it.

The expected USD 2-6 monthly cost envelope is now live. The
database-not-pausing failure case remains approximately USD 51 per month. Check
current official prices and the PR's cost classification before merging. The
deployment workflow records a CDK diff immediately before deploying the same
cloud assembly.

## Production configuration

The `production` environment is restricted to deployments from `main`. It does
not require a reviewer because reviewed merges deploy automatically. The
repository has one deployment variable:

| Name                  | Purpose                                  |
| --------------------- | ---------------------------------------- |
| `AWS_DEPLOY_ROLE_ARN` | Owner-created production deployment role |

`MACROMAP_BUDGET_EMAIL` is an environment secret for the USD 8 and USD 15 budget
notifications. Never store its value in the repository.

Phase 5c also expects `/macromap/production/openai-api-key` to exist as an SSM
Standard SecureString in `eu-west-2`. The key is an owner-managed runtime secret,
not a GitHub variable or secret, and the deployment role does not need to read
it. The planner Lambda can decrypt only that named parameter.

The account-level GitHub OIDC provider for `token.actions.githubusercontent.com`
and CDK bootstrap stacks in `eu-west-2` and `us-east-1` must already exist. The
human owner creates the dedicated MacroMap role manually; no repository
workflow creates it.

The deployment role trusts only
`repo:cdm319@2217666/MacroMap@1335442523:environment:production` and may assume
the CDK bootstrap roles required to look up, publish, and deploy assets in both
regions. Pull-request workflows receive no AWS credentials.

The `chrismatthews.me` hosted-zone identifier is non-secret configuration in
`infra/src/config.ts`. CDK resolves the account from the authenticated role, so
neither value requires another GitHub variable.

The `Application` user-defined cost-allocation tag is active. During the normal
billing-data delay, use direct account billing review as the authoritative cost
check.

## First release record

- Pull request #2 merged as commit `783986a` on 17 August 2026.
- The automatic deployment workflow completed successfully.
- `MacroMapEdge` and `MacroMapProduction` reached `CREATE_COMPLETE`.
- The initial schema, Chris and Alex profiles, Cognito user, and immutable
  identity binding were created successfully.
- The owner confirmed the managed login and private household view at
  `https://macromap.chrismatthews.me`.
- Aurora auto-pause and resume were observed during initialization.
- The `Application` cost-allocation tag is active; USD 8 and USD 15 budgets each
  have actual and forecast notifications.

## Phase 2 release record

- Pull request #6 merged as commit `8b6d1c1` on 18 August 2026.
- The automatic production deployment completed successfully.
- The owner confirmed recipe photos can be added, displayed in the recipe
  library and cooking mode, replaced, and removed.

## Phase 3 release record

- Schema.org JSON and URL import, mandatory review, primary-photo copying, and
  deterministic bundled nutrition estimation are live and owner-verified.
- The owner completed the one-off Paprika library import locally; its private
  source data and temporary import tool were not committed.
- AI webpage extraction and USDA fallback are deliberately deferred to Phase N
  rather than included in the MVP.

## Phase 4 release record

- Timetable generation, pinning, recipe replacement, manual portion changes,
  and provisional grocery lists are live and owner-verified.
- Phase 4e adds one Friday 17:00 `Europe/London` schedule to create the next
  week's draft through the existing planner Lambda.
- Scheduled generation skips a week that already has a draft and treats a
  concurrent manual generation as a successful no-op.
- Stable recipe-identifier tie-breaking makes planning independent of database
  row order when seeded scores collide.

## Smoke and cost checks

For later releases, verify the changed production surface and continue to
monitor:

- an unauthenticated `/v1/session` request is rejected;
- the household login reaches the private view and shows Chris and Alex;
- signing out returns to the private sign-in screen;
- the production stack has exactly one enabled weekly plan schedule at Friday
  17:00 in the `Europe/London` timezone;
- after the first scheduled run, the next Monday-to-Sunday draft exists once,
  with no duplicate or replacement when a draft already existed;
- the USD 8 and USD 15 budget subscriptions are confirmed;
- the production stack has one Aurora writer, zero readers, and a 0-1 ACU
  range; and
- after at least five idle minutes, Aurora reaches 0 ACUs, then the next visit
  shows the waking state and successfully recovers.

Actual monthly spend is not yet available. The first monthly review must compare
tagged Cost Explorer data with the cost model, and budget-email delivery can
only be confirmed when a notification is emitted.

Live checks are not satisfied by local tests or CDK synthesis and must be
recorded after deployment.

## Later releases and rollback

For ordinary changes, merge to `main` after review and successful validation;
deployment then starts automatically. Use manual dispatch only to retry a failed
run. Before any later schema change, agree and document a forward-only update
plan suitable for real data.

To roll back application or infrastructure code, revert the responsible commit
through another reviewed pull request. Merging the revert deploys it. Retained
S3 buckets, Cognito users, database deletion protection, and final snapshots
prevent an ordinary rollback from silently deleting user data.
