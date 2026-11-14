# CLAUDE.md — ManQI

ManQI is a self-hosted CMMS (maintenance management system): assets, work orders, preventive maintenance, spare parts, an offline-capable technician PWA, and MQTT/REST sensor ingestion with rules. It is maintained by a **small team**, so simplicity beats cleverness every time.

## Source of truth (read before working)

| Doc | Use it for |
|---|---|
| `docs/IMPLEMENTATION_PLAN.md` | **What to do next.** Work on the first unchecked task of the current milestone. Tick it when done. |
| `docs/PRD.md` | Requirements (IDs like `WO-03`, `IOT-05`) and acceptance criteria. |
| `docs/ARCHITECTURE.md` | How to build: stack, layout, DB portability rules, API conventions, sync, IoT, jobs. **Binding.** |
| `docs/DECISIONS.md` | Resolved product/architecture choices. `Proposed` = implement as written; `Open` = stop and ask. |

Read only the sections relevant to the current task, but always read ARCHITECTURE §6 (database rules) before touching SQL or migrations.

## Non-negotiable rules

1. **One process, few parts.** Never add a service, container, queue, cache, ORM or framework. Never add an npm dependency that is not in ARCHITECTURE §3. If one seems necessary, stop, propose it as a new entry in DECISIONS.md, and ask. ManQI is MIT-licensed: any proposed dependency must be MIT, ISC, BSD, 0BSD or Apache-2.0, or MPL-2.0 if used unmodified. Never GPL, LGPL, AGPL, SSPL or BUSL.
2. **Database portability.** Code must work on SQLite, PostgreSQL and SQL Server. Use only Kysely and the helpers in `src/server/db/`. In particular:
   - migrations use `col.*` helpers, never raw type names;
   - ids are app-generated UUIDv7;
   - timestamps are UTC ISO strings, and date math happens in TypeScript;
   - no booleans (nullable timestamp or 0/1 int), DB enums, decimals, JSON queries, `RETURNING`/`OUTPUT`, upserts, `ON DELETE CASCADE` or `FOR UPDATE`;
   - lists go through `paginate()`;
   - codes are upper-cased and emails lower-cased before writing.
3. **Authorization on the server.** Every route calls `authorize()` and every list query filters by the user's sites. A UI that hides a button is not a security control.
4. **Audit and idempotency.** Business mutations write `audit_events` in the same transaction. Create/command endpoints accept `op_id`, and retries must not duplicate anything.
5. **Business rules are pure functions in `src/shared/domain/`.** They take no I/O and no `Date.now()`; time is passed in. They are shared by server and offline client and need 100% test coverage.
6. **Don't invent product behavior.** If the PRD/DECISIONS don't answer a question, add an `Open` item to DECISIONS.md and ask the user instead of guessing.
7. **Stay in scope.** Do only the current task. No drive-by refactors, renames or "improvements" in unrelated files.

## Code conventions

- TypeScript strict. Node 24 runs `.ts` directly (type stripping), so:
  - no `enum` or `namespace` (use `as const` objects + union types);
  - no constructor parameter properties and no decorators;
  - use `import type` for types and the `.ts` extension in relative imports.
- Server module = `routes.ts` (validate with shared zod schema → `authorize` → call service) + `service.ts` (Kysely + domain functions). There are no classes, DI, repositories or controllers.
- API: `/api/v1`, `snake_case` JSON, errors `{ error: { code, message, details } }` with codes from `src/shared/errors.ts`.
- UI strings go through `t('key')`. Dates and numbers use `Intl`, shown in the site's time zone.
- Prefer boring, explicit code. A 20-line function beats a generic abstraction used once.
- Format and lint with Biome. Don't hand-format.

## Commands

(Created in milestone M1. Keep this list accurate when scripts change.)

| Command | What it does |
|---|---|
| `npm run dev` | Server (watch) + Vite dev server, SQLite in `./data` |
| `npm run check` | Biome + `tsc --noEmit` + unit tests with coverage + integration tests on SQLite. **Must pass before any task is done.** |
| `npm test` | Unit tests only (fast loop) |
| `npm run test:int` | Integration tests; `TEST_DB=postgres` or `TEST_DB=mssql` to target another engine (needs `docker compose --profile postgres|mssql up -d`) |
| `npm run test:e2e` | Playwright |
| `npm run manqi -- <cmd>` | CLI: `migrate`, `create-admin`, `export`, `import`, `backup` |
| `npm run seed` | Load demo plant data |

On Windows (PowerShell) use `$env:TEST_DB='postgres'; npm run test:int`. Docker setup guides: `docs/dev/docker-on-windows.md`, `docs/dev/docker-on-linux.md`.

## Workflow for each task

1. Identify the task in IMPLEMENTATION_PLAN.md and the PRD IDs and decisions it references. Re-read them.
2. If anything is ambiguous or `Open`, ask before coding.
3. Write or extend tests first for domain rules and API behavior. Cover the happy path, validation error, permission denial, foreign-site denial and idempotent retry.
4. Implement the smallest change that passes.
5. Run `npm run check`. For changes touching SQL or migrations, also run `test:int` on PostgreSQL and SQL Server if Docker is available. If it isn't, say so explicitly in your summary.
6. Update docs in the same change: ARCHITECTURE/DECISIONS if a design detail was settled, `.env.example` for new config, OPERATIONS/guides for user-visible behavior.
7. Tick the task in IMPLEMENTATION_PLAN.md. Summarize what changed, what was tested and on which engines, and anything that needs human review.

## Definition of done

- Acceptance criteria of the referenced PRD IDs are met and covered by tests.
- `npm run check` passes. Domain coverage is 100%. No skipped or weakened tests.
- Migrations use only portable helpers and have been run on all three engines (or the gap is reported).
- Server-side authorization and site filtering are in place and tested with direct API calls.
- Audit events are written for business mutations.
- No new dependency outside the budget. No secrets or real personal data in code, tests or fixtures.
- Docs and the plan checkbox are updated.

## Changes that always need explicit human review

Flag these in your summary: authentication/sessions/permissions, offline sync, migrations, IoT rule evaluation, file upload handling, export/import, anything that deletes data.

## Commits

- Commit only when the user asks. Every commit is signed off (`git commit -s`) per the DCO policy in DECISIONS B-17.
- ManQI is an independent open-source project. Never put an organization's real data (asset lists, names, plant layouts, screenshots of real installations) in the repository; demo data is invented.

## Don't

- Don't edit a migration that may already have been applied. Add a new one.
- Don't use `Date.now()` / `new Date()` inside services or domain code. Use the injected `ctx.now`.
- Don't mock the database in integration tests.
- Don't log passwords, session ids, API keys or raw telemetry payloads.
- Don't commit `.env`, `data/`, or generated `dist/`.
