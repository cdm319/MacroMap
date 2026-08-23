# MacroMap

Automated weekly meal planning and shopping list generation to match
macronutrient requirements.

## Project documentation

- [Product requirements](docs/product-requirements.md)
- [Technical architecture](docs/technical-architecture.md)
- [Cost model and guardrails](docs/cost-model.md)
- [Delivery plan](docs/delivery-plan.md)
- [API conventions](docs/api-conventions.md)
- [Dependency policy](docs/dependency-policy.md)
- [Production deployment runbook](docs/deployment-runbook.md)

Repository-wide implementation and delivery rules are defined in
[`AGENTS.md`](AGENTS.md).

## Local development

Prerequisites:

- Node.js 24 LTS
- npm 11
- Docker with Docker Compose

Install dependencies and start the local PostgreSQL service:

```sh
npm install
npx playwright install chromium
docker compose up -d --wait postgres
```

Copy `.env.example` to `.env`, then run the complete local validation suite:

```sh
npm run validate
```

The main development commands are:

```sh
npm run dev
npm test
npm run test:e2e
npm run cdk:synth
```

Local development uses the non-secret `apps/web/public/config.json` seam and
shows the seeded Chris and Alex household without contacting Cognito or AWS.
Production replaces that file during deployment with generated Cognito and API
identifiers.

Infrastructure deploys automatically after a reviewed pull request is merged to
`main`. Production was first deployed and initialized on 17 August 2026. The
initial schema SQL remains source-controlled for reference and local integration
tests, but must never be reapplied to production.

Later additive schema updates live in `packages/database/sql/updates` and are
applied manually by the owner before merging the code that uses them. Phase 5a
uses `007-active-week.sql`; the owner applied it to production on 23 August 2026. It adds nullable approval snapshot fields and one active grocery-list
table without transforming existing data, and must not be reapplied. Phase 5b
reuses that structure and has no database command for the owner to run. Phase
5c uses the additive `008-ai-calls.sql` update, which the owner applied and
verified in production on 24 August 2026; it must not be reapplied. Phase 5c
also uses the owner-managed Secrets Manager secret
`macromap/production/openai-api-key`, created on 24 August 2026. CI manages
neither operation.
