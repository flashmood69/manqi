# ManQI Decision Log

| Field | Value |
|---|---|
| Last updated | 2026-11-20 |
| Version | 1.0 |
| Purpose | Single record of architecture and product decisions, including the answers to PRD §15 open decisions. |

**Status meanings**

- **Accepted**: binding; implement as written.
- **Proposed**: a concrete default chosen so development is never blocked. The coding agent implements it as written. The product owner confirms or changes it at the milestone's human checkpoint. A changed decision updates this file first, then the code.
- **Open**: must be decided by a human before the milestone listed. The agent must not guess. It stops and asks.
- **Superseded by X**: no longer applies; decision X replaces it. Kept for history.

To add a decision, append a row/section with the next number. Never renumber.

---

## Part A — Architecture Decisions

| ID | Decision | Rationale | Status |
|---|---|---|---|
| A-01 | **TypeScript on Node.js 26 LTS** for the server, **React 19** SPA/PWA for the browser, in **one npm package**. | One language for a small team and for the coding agent; shared validation and domain rules between server and offline client. | Accepted |
| A-02 | **Single process** per installation. No horizontal scaling. | Removes the need for Redis, a job queue, a separate MQTT broker, sticky sessions and distributed locks. | Accepted |
| A-03 | **Kysely** query builder with SQLite, PostgreSQL and SQL Server dialects. No ORM. | The only mature TypeScript option where one set of migrations and queries targets all three engines. Prisma needs one schema per provider and has no JSON on SQL Server. ORMs hide SQL that must stay portable. | Superseded by A-19 (Kysely stays, PostgreSQL dialect only) |
| A-04 | Portable data conventions: app-generated UUIDv7 ids, ISO-8601 text timestamps, no booleans/enums/decimals/JSON queries/cascades/upserts. See ARCHITECTURE §6. | Each rule removes a known behavior difference between the three engines. | Superseded by A-19 |
| A-05 | **SQLite is the default** engine; PostgreSQL and SQL Server are selected by `MANQI_DB_CLIENT`. CI tests all three. | Zero-setup install for small sites, enterprise engines where IT requires them. | Superseded by A-19 |
| A-06 | **Fastify** HTTP server with plain functions (routes → services). No NestJS, no DI, no decorators. | Fewer concepts to learn and maintain. Decorators are incompatible with Node type stripping. | Accepted |
| A-07 | Server runs `.ts` files directly with **Node 26 type stripping**; only the SPA is built (Vite). | No server build or transpile step. Fallback, if a blocker appears, is `tsx` (record a new decision). | Accepted |
| A-08 | Uploaded files in a **local directory** (`MANQI_DATA_DIR/files`) behind a small `FileStore` interface. | No object store (e.g. MinIO) to run. Backups are "copy one folder". An S3 implementation can be added later behind the same interface. | Accepted |
| A-09 | **Embedded Aedes MQTT broker** in the app process; optional external broker via the `mqtt` client. | Meets IOT-03 with no extra container. | Accepted |
| A-10 | **Server-Sent Events** for real-time invalidation. No Socket.io. | One-way updates are enough; built on plain HTTP; no client library. | Accepted |
| A-11 | **Server-side sessions** (opaque cookie, hashed id in DB) and `crypto.scrypt` passwords. No JWT, no Passport, no NextAuth. | Simple, revocable, no extra libraries. NextAuth does not fit a non-Next.js app. | Accepted |
| A-12 | SSO via **OIDC only** (`openid-client`) when P1 SSO is scheduled. Google, Microsoft Entra ID, Keycloak, Authentik covered. LDAP via an OIDC provider (e.g. Keycloak/Entra). GitHub (OAuth2, not OIDC) and direct LDAP are *Later*. Added in M15: `openid-client` 6.9.1 with its dependencies `oauth4webapi` 3.8.9 and `jose` 6.3.1, all MIT; product rules in B-103. | One protocol to implement and test. | Accepted |
| A-13 | **Offline = technician module only**, using a full "work package" snapshot plus a command outbox. See ARCHITECTURE §10. | Bounded, testable scope; append-only commands remove overwrite conflicts. | Accepted |
| A-14 | **In-process scheduler** with idempotent jobs and DB unique constraints. No cron library. | Single process (A-02) makes this safe. | Accepted |
| A-15 | **Biome** for lint + format; **Vitest** for unit/integration/component tests; **Playwright** for e2e. No Jest, ESLint or Prettier. | One tool per job. | Accepted |
| A-16 | Docker image **and** native run (systemd on Linux, WinSW service on Windows) from the same source tree. | Matches both container-based and Windows-server environments. | Accepted |
| A-17 | Built-in **`manqi export` / `manqi import`** (JSON Lines + manifest + files) to move a whole instance between engines and as the open-format full export. | Makes "switch database" an operation, not a project. | Superseded by A-19 (full export = `pg_dump` + files directory) |
| A-18 | UI text through a minimal `t()` helper with an English dictionary from day one. Additional languages: B-114 (Italian, German, Spanish, French and Brazilian Portuguese in release 1, amended 2026-12-23). Dates/numbers formatted with `Intl`. | Retro-fitting i18n is expensive; doing it now costs almost nothing. | Accepted |
| A-19 | **PostgreSQL 18+ is the only supported database** (decided 2026-11-14). Kysely with the PostgreSQL dialect and the `pg` driver; native PostgreSQL types and features per ARCHITECTURE §6 (uuid, timestamptz, boolean, numeric, jsonb, `CHECK`-constrained text for enumerations, sequences, `RETURNING`, `ON CONFLICT`). Automatic daily `pg_dump` backups. Docker installs ship app + PostgreSQL in one `compose.yaml`. Replaces A-03, A-04, A-05 and A-17. | ManQI is developed and maintained by one developer with a coding agent. One engine means one set of behaviors to test, one CI job, no portability helpers, and a schema that uses the database properly. Trade-offs accepted: no zero-setup SQLite install (Docker Compose still gives a one-command install); organizations standardized on SQL Server must run PostgreSQL for ManQI. | Accepted |
| A-21 | **BlueOak-1.0.0 is an allowed dependency license** (decided 2026-11-14). `@fastify/static` (in the dependency budget) depends on `glob`, which brings `glob`, `minimatch`, `minipass`, `path-scurry`, `lru-cache` and `@isaacs/nonrecursive-glob-match` under the Blue Oak Model License 1.0.0. | OSI-approved, permissive, compatible with MIT (keep the notice, no copyleft). Avoids replacing a tested, budgeted plugin with hand-written static file serving. `THIRD_PARTY_NOTICES` (M16) lists these packages. | Accepted |
| A-22 | **CSP allows inline styles** (decided 2026-11-14): `style-src 'self' 'unsafe-inline'`; everything else stays `'self'`. | Radix (under shadcn/ui) injects a `<style>` element to lock page scrolling while a Dialog, Sheet, Select, Popover or menu is open, which `default-src 'self'` blocks. Inline styles cannot run code, scripts remain strictly `'self'`. A per-request nonce was considered and rejected: `index.html` would stop being a static file for little gain. | Accepted |
| A-20 | **No production/development switch** (decided 2026-11-14). `MANQI_PUBLIC_URL` is optional: when unset, ManQI uses `http://localhost:<MANQI_PORT>` (`https` when built-in TLS is configured) and logs a warning at start-up that QR codes and notification links only work on that computer. Invalid configuration stops start-up with one message listing every problem by variable name, never by value. | One environment variable fewer and no behavior that differs between modes. A real installation notices the warning and the localhost links the first time it prints a QR label. | Accepted |
| A-23 | **API keys are scoped to sites through a join table** `api_key_sites (api_key_id, site_id)` (decided 2026-11-14). A key acts only on its listed sites; there is no "all sites" key. | Mirrors `user_sites`; real foreign keys (a `uuid[]` column cannot have them); one key may serve a gateway that feeds several sites. | Accepted |
| A-24 | **Lookups are global, not per site** (decided 2026-11-14). `lookups` has no `site_id`; Admins and Managers edit the one shared set (PRD §13). | One vocabulary for criticality, failure codes, labor categories and units keeps reports comparable across sites. Per-site lists can be added later with a nullable `site_id`. | Accepted |

---

## Part B — Product Decisions (closing PRD §15 open decisions)

### B-01 Release boundary for P1 items (closes OD-01) — Accepted

- **In release 1:** OIDC SSO (A-12) as the last functional milestone; can be dropped without affecting anything else.
- **Not in release 1:** equipment bills of materials beyond the simple asset↔part link; material reservations; multiple storerooms per site; purchasing; email notifications; UI languages beyond the six of B-114 (amended 2026-12-23); S3 file storage; Modbus/OPC-UA.

### B-02 Work-order lifecycle and authority (closes OD-02) — Accepted

States: `open`, `in_progress`, `on_hold` (label "Pending parts"; reason required: parts / access / other), `completed`, `verified`, `cancelled`.

| From → To | Who | Conditions |
|---|---|---|
| open → in_progress | Assignee, Manager, Admin | WO has an assignee (starting it self-assigns a technician if the WO is unassigned and `wo.self_assign` is on) |
| in_progress → on_hold | Assignee, Manager, Admin | reason required |
| on_hold → in_progress | Assignee, Manager, Admin | — |
| in_progress → completed | Assignee, Manager, Admin | completion rules (B-04) pass |
| completed → verified | Manager, Admin | if `wo.verify_not_self` is on (default on), verifier ≠ completer |
| completed → in_progress ("reopen") | Manager, Admin | reason required |
| open / in_progress / on_hold → cancelled | Manager, Admin | reason required |
| verified, cancelled | terminal | Further work = new WO with `parent_wo_id` ("follow-up") |

Every transition is a `wo_events` row (from, to, user, at, reason). Work requests: `new → converted` (creates a WO, links both) or `new → rejected` (reason required); only Manager/Admin.

The verification step can be switched off per installation (`wo.require_verification`, default on). If off, `completed` is terminal for reporting.

### B-03 Planning and scheduling detail (closes OD-03) — Accepted

Release 1 planning fields on a WO: `assignee_id` (one technician), `planned_start_on`, `due_on`, `estimated_minutes`, `priority`, required parts (free list from asset's linked parts, informational; clarified by B-61: the list is the asset's links, read when shown, not stored on the WO). Views: backlog list (filter by site, status, priority, due, assignee), "my work" list, and a simple week calendar per site showing WOs by `planned_start_on`. No resource-capacity leveling, crews, or drag-and-drop scheduling board in release 1.

### B-04 Required completion data (closes OD-04) — Accepted

At `in_progress → completed`:

- all checklist items marked `required` have a result (`ok` / `not_ok` / `n_a` / numeric value);
- **corrective** WOs: problem, cause and remedy codes required (`wo.require_failure_codes`, default on); PM WOs use the fixed code `PM`;
- at least one labor entry (`wo.require_labor`, default on);
- completion note optional; photo optional (`wo.require_photo`, default off).

Labor is entered as minutes per entry (with optional labor category); no timers in release 1.

### B-05 Public request portal (closes OD-05) — Accepted (refined by B-27, B-28, B-30)

- Public page `/request` (and `/request?asset=CODE`, which an asset QR also offers when the user is not signed in). Enabled per site (`requests.public_enabled`, default off).
- Fields: name (required), contact (optional), site, asset/location (optional, searchable by name/code only), description (required), one optional photo.
- Abuse controls: rate limit 5/hour per IP, honeypot field, 2,000-char limit, optional site PIN (`requests.public_pin`).
- The requester receives a reference number and an unguessable status link showing status only (new / accepted / rejected / done) — never internal notes.
- Signed-in Requester users see their own requests in-app.

### B-06 Offline scope and sync (closes OD-06) — Accepted (see ARCHITECTURE §10)

Supported offline actions: start, hold, resume, note, labor, checklist result, part consumption, photo, complete, create work request (**release 1: online only**, B-84). No offline creation of work orders, no editing of WO descriptive fields, no manager functions. Cache is replaced on each pull; no expiry while signed in. Logout wipes local data after confirming unsynced ops.

### B-07 Sensor data contract (closes OD-07) — Accepted (see ARCHITECTURE §11)

Identity = asset code + sensor key, both configured in ManQI before data is accepted. Units = the sensor's configured unit (payload carries values only). Timestamps = RFC 3339 with offset or `Z`, stored UTC; default = server receipt time. Limits = 500 readings/request, 256 KB, 10 requests/s per key (configurable). Duplicates ignored; out-of-order stored but not rule-driving; future (>5 min) or too-old readings rejected.

### B-08 Rule semantics (closes OD-08) — Accepted (see ARCHITECTURE §11)

Threshold + optional duration + optional hysteresis. One alert per firing episode. At most one open rule-generated WO per rule; repeats add events to it. No escalation chains in release 1 (an alert can notify site managers; a Critical-priority WO triggers the escalation notification). Stale-sensor ("no data for X minutes") alerts are *Later*.

### B-09 Authentication (closes OD-09) — Accepted (A-11, A-12, ARCHITECTURE §9)

### B-10 Import and portability (closes OD-10) — Accepted

- CSV import (UI, with dry-run validation report) for: sites, users, assets (with parent by code and custom fields as `cf.<name>` columns), parts and stock, sensors.
- CSV and JSON export of every list view (respecting filters and permissions).
- Full-instance export: `pg_dump` (plain SQL or custom format) plus a copy of the files directory (A-19, ARCHITECTURE §6.4). No custom export/import tool.
- CSV format (decided 2026-11-14, `src/shared/csv.ts`): RFC 4180, UTF-8. **Export** uses commas, CRLF line endings and a UTF-8 BOM so Excel shows accented characters; numbers use `.` as decimal separator. Text cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` so spreadsheets do not run them as formulas (OWASP CSV injection); numeric values are never prefixed. **Import** accepts comma or semicolon (detected from the header line, because Excel in many European locales saves with semicolons), any line ending and an optional BOM; blank lines are skipped; malformed quoting is reported with line and column. Excel users in semicolon locales open exports via *Data → From Text/CSV*.

### B-11 Notifications (closes OD-11) — Accepted

Channels: in-app list (always) + Web Push (opt-in per device). Events and recipients:

| Event | Recipients |
|---|---|
| WO assigned to you | assignee |
| WO priority set to Critical (created or changed) | assignee + site managers |
| Alert fired | site managers (+ assignee of the rule-generated WO) |
| Work request submitted | users routed for the request's site and category, else site managers (B-30) |
| Part stock fell to or below reorder point | site managers (once per crossing) |
| WO rejected during sync | the technician (in-app) |
| Database backup failed or skipped (added by B-100) | every active Admin |

No email in release 1. Users can mute push per event type.

### B-12 Production targets (closes OD-12) — Accepted

On the reference workload (ARCHITECTURE §14):

- p95 API latency < 300 ms for lists/details;
- dashboard < 1 s;
- sustained ingestion ≥ 50 readings/s with bursts of 500;
- PWA first load on 4G < 3 s;
- clean install to dashboard < 10 minutes (Docker Compose: app + PostgreSQL);
- backup RPO 24 h (daily automatic backup), RTO 4 h (documented restore).

No availability SLA is promised by the product; it depends on the operator.

### B-13 Accessibility (closes OD-13) — Accepted

WCAG 2.2 level AA for all screens; automated axe checks in e2e on key screens plus a manual keyboard pass in M15.

### B-14 Supported platforms (closes OD-14) — Accepted

- **Server:** Linux x64/arm64 (Docker or native), Windows Server 2019+ (native), Raspberry Pi 4/5 with 4 GB+ (64-bit OS, ManQI and PostgreSQL on the same device, reduced workload — "best effort").
- **Database:** PostgreSQL 18+ only (A-19); CI tests 18. Managed PostgreSQL services (Azure, AWS, Google Cloud) are expected to work because ManQI needs no extensions or superuser rights, but they are not tested and therefore "best effort". Rule: a PostgreSQL version is supported only if CI tests it. When a new major version is released, CI tests it alongside the current minimum before it is declared supported.
- **Browsers:** latest two major versions of Chrome, Edge, Firefox, Safari; iOS Safari 16.4+ and Android Chrome for the PWA.

### B-15 Inventory transactions (closes OD-15) — Accepted

One stock record per part per site. Transactions: `receive`, `adjust` (reason required, Manager/Admin), `consume` (from a WO), `return` (to stock, from a WO). Stock can go negative only if `inventory.allow_negative` is on (default off → consumption rejected with a clear error). Quantities have 3 decimals; one unit per part (clarified by B-61: the unit is chosen from the global `unit` lookup, per A-24, instead of free text). No valuation, purchasing, reservations or multiple bins in release 1.

### B-16 PDF reports (closes OD-16) — Accepted

Fixed templates, A4 portrait/landscape, English, header with installation name, site, period, filters, generation time and user. Reports with a PDF: WO list, WO detail (with photos thumbnails), PM compliance, MTTR, technician workload, asset history. Max 2,000 rows per PDF (CSV has no limit). No report designer.

### B-17 License, contributions and support (closes OD-17) — Accepted

**ManQI is licensed under the MIT License** (`/LICENSE`, `"license": "MIT"` in `package.json`).

Why MIT:

- **Most permissive.** Anyone may use, modify, embed, sell or relicense ManQI, including in closed products. The only condition is to keep the copyright and license notice.
- **Compatible with every dependency.** Every library in ARCHITECTURE §3 is MIT, ISC, BSD, Apache-2.0 or MPL-2.0. All of these may be used by an MIT project.
- **Legally robust in the EU.** Public-domain dedications (Unlicense, CC0) are not reliably valid in several EU jurisdictions, so MIT gives more legal certainty than they do.
- **Widely understood.** It is the default license of the Node/React ecosystem ManQI is built on.

Obligations this creates for ManQI releases:

1. **Third-party notices.** Release artifacts (the Docker image and the built SPA bundle) contain third-party code, so each release ships a `THIRD_PARTY_NOTICES` file listing every bundled package with its license text. It is generated at release time (M16).
2. **MPL-2.0 (`web-push`).** It is used unmodified as a separate package, which is allowed. If ManQI ever modifies its source files, those modified files must stay under MPL-2.0 and be published.
3. **Apache-2.0 dependencies** (e.g. Playwright, TypeScript, the Roboto fonts bundled by pdfmake). Keep their `NOTICE` content in `THIRD_PARTY_NOTICES` where they ship in a release artifact.
4. **Not part of the distribution.** The PostgreSQL container image used by `compose.yaml` and in CI is pulled by the operator under the PostgreSQL License (permissive). ManQI does not redistribute it. The Debian-based Node base image's system packages, including the PostgreSQL client tools (`pg_dump`), are separate programs aggregated in the image, not linked into ManQI.
5. **New dependencies** must keep this compatibility. Allowed: MIT, ISC, BSD-2/3-Clause, 0BSD, Apache-2.0, BlueOak-1.0.0 (A-21), MPL-2.0 (unmodified). Not allowed: GPL, LGPL, AGPL, SSPL, BUSL, "Commons Clause" or any non-OSI license.

**Project status and ownership.** ManQI is an independent spare-time project. Copyright stays with its contributors ("The ManQI contributors"). Any organization, including the author's employer, uses it under the same MIT license as everyone else; no separate transfer or agreement is needed. Organization-specific setup lives in each installation's configuration and data, never in this repository. The repository must never contain an organization's real data (asset lists, names, plant layouts, screenshots of real installations).

**Contribution policy.** Outside contributions are suspended (B-112 point 3); this applies if they reopen.

- **Inbound = outbound.** Every contribution is accepted under the MIT License, the same license the project is distributed under. There is no separate contributor license agreement (CLA).
- **Developer Certificate of Origin (DCO 1.1, <https://developercertificate.org>).** Every commit carries a `Signed-off-by: Name <email>` line (`git commit -s`). By adding it, the contributor certifies they have the right to submit the code under the project license. This matters for contributors whose employers may have rights to their work: the sign-off confirms they checked. Use a name you are known by and an email you control (GitHub's `noreply` address is fine).
- CI checks sign-offs on pull requests once the repository accepts outside contributions.
- Contributions follow `CLAUDE.md` rules (database conventions, tests, dependency budget) whether written by hand or with an AI agent. The contributor remains responsible for code generated by tools they use.

**Support statement.**

- Community support is **best effort** through GitHub Issues and Discussions. There are no guaranteed response times, SLAs or warranty (as stated in the MIT License).
- **Security vulnerabilities** are reported privately through GitHub's private vulnerability reporting, never in public issues. Maintainers aim to acknowledge reports within 14 days. Fixes ship in the next release, with an advisory.
- Only the latest release receives fixes.
- Organizations needing guaranteed support may arrange it separately with whoever they choose. Such arrangements do not change the project's license or governance.

**Community files**, required before the repository is made public (whichever milestone that happens in) and at the latest at release (M16):

| File | Content |
|---|---|
| `README.md` | What ManQI is, screenshot, quick start (Docker Compose), links to docs, license badge |
| `CONTRIBUTING.md` | Dev setup (links to `docs/dev/`), workflow, DCO sign-off, PR checklist mirroring the CLAUDE.md Definition of Done |
| `CODE_OF_CONDUCT.md` | Contributor Covenant 2.1, and how to report conduct |
| `SECURITY.md` | Supported versions and private vulnerability reporting, as above |

Repository settings when going public: enable private vulnerability reporting, Discussions, branch protection on `main` (CI green + review required), and a DCO check on pull requests.

### B-18 KPI definitions (refines PRD §12) — Accepted

| KPI | Definition |
|---|---|
| PM compliance (period) | PM WOs with `due_on` in period that reached `completed` on or before `due_on + pm.grace_days` (default 3) ÷ PM WOs with `due_on` in period, excluding `cancelled`. Cancelled shown separately. |
| MTTR | For corrective WOs completed in period: `completed_at − first in_progress_at − time spent in on_hold`, averaged; shown with count and median. |
| Open backlog | WOs in `open`, `in_progress`, `on_hold` at the moment of the report, by priority and age band. |
| Technician workload | Per technician and period: assigned, completed, labor minutes, overdue open. |
| Planned work share | WOs with `planned_start_on` set before work started ÷ all WOs started in period. |
| Asset health overview | Count of assets by status, plus assets with open Critical/High WOs or unacknowledged alerts. Not a prediction. |

### B-19 Roles and permissions (finalizes PRD §13) — Accepted

The matrix in PRD §13 is the source for `src/shared/domain/permissions.ts`. Admin is global; all other roles are scoped to their assigned sites.

Clarified 2026-11-14: technicians can view all work requests of their sites (read-only; convert/reject stays Manager/Admin). Requesters see only their own.

### B-20 Asset QR codes — Accepted (refined by B-28, B-29)

QR content is the URL `${MANQI_PUBLIC_URL}/a/<ASSET-CODE>`. Any phone camera can open it, not just the in-app scanner. Signed-in users with access see the asset; others get the login page or, if the site's public portal is enabled, a "report a problem with this asset" form. Labels are printable from the asset list as an A4 sheet (PDF).

### B-21 Temporary passwords set by an admin — Accepted (2026-11-15)

When an admin creates a user or resets a password, the admin types the temporary password (at least 12 characters, like every password); the form offers a "Generate" button that fills in a random 16-character password in the browser. The admin hands it to the user, who must change it at the next sign-in (`is_password_temporary`). Setting a temporary password ends all sessions of that user. `manqi create-admin` keeps generating and printing its own temporary password.

### B-22 Admins cannot lock themselves out — Accepted (2026-11-15)

An admin cannot disable their own account or change their own role. At least one enabled admin must always remain: disabling or demoting the last one is refused (`409 LAST_ADMIN`). The rule is a pure function in `src/shared/domain/users.ts`. `manqi create-admin` remains the recovery path (IAM-04).

### B-23 Codes of sites and lookups — Accepted (2026-11-15)

- Site and lookup codes use `A–Z`, `0–9`, `_` and `-`, start with a letter or digit, have at most 32 characters, and are upper-cased on input. They are safe in CSV files, URLs and labels.
- A lookup's code cannot change after creation (imports and reports match by code); its label and sort order can. To replace a code, archive it and create a new one. A site's code can be edited.
- A new installation starts with every lookup list empty; each organization enters its own vocabulary. Demo values come with the seed script (M3).

### B-24 Audit log visibility and display — Accepted (2026-11-15)

- Admins see every audit event. Managers see only events whose site is one of their sites; events of no site (users, lookups, sign-ins, settings) are Admin only, even when a manager made the change (PRD §13 "read (own sites)").
- The audit log shows times in the viewer's own time zone, labelled with the zone, because one list mixes sites and site-less events. Storage and filters are UTC; date filters are picked as local days.
- Successful sign-ins and sign-outs are audited (`auth.login`, `auth.logout`, actor and record = the user, no IP or user agent). Failed sign-ins are only logged by the server (warn, with the email), because they have no account and could flood the table.
- Nothing in ManQI updates or deletes audit events. Retention is unlimited until a retention setting is decided (WO-10: "administrator-configurable or documented").
- CSV export of the filtered, scoped list is capped at 10,000 rows; a final line says when more matched.

### B-25 API key lifecycle — Accepted (2026-11-15)

- A key cannot be renamed or re-scoped after creation. To change one, revoke it and create a new one, so a key's scope is always exactly what was handed to the device.
- Revoking is final; there is no restore. Revoked keys stay listed (on request) for history and audit.
- `last_used_at` is written at most once a minute per key, so frequent ingest does not write on every request.
- The whole key is shown once, in the response that creates it (`Cache-Control: no-store`). A retried create with the same `op_id` returns the key with `secret: null`; the admin revokes it and creates a new one if the first answer was lost.
- A key whose sites are all archived authenticates as nothing.

### B-26 CSV import behavior — Accepted (2026-11-15)

- An import matches records by their natural key (sites: `code`; users: `email`). A new key creates the record; an existing key updates it. The dry run reports each row as new, changed or unchanged, and importing the same file again changes nothing, which also makes a retried import safe.
- Imports never change a record's status: archived sites stay archived; users are never disabled or enabled, and existing users keep their password.
- New users get a generated 16-character temporary password each (B-21). The passwords are returned once, by the request that imported them, and offered as an `email,temporary_password` CSV download. No password is ever read from a CSV file.
- The B-22 rules apply to role changes in an import.
- Files: comma or semicolon separated (detected), UTF-8 with or without BOM, header names case-insensitive, at most 5,000 data rows and 5 MB. Rows are numbered as a spreadsheet shows them (header = row 1).
- Every problem is reported with its row, column and reason; with any problem, nothing is written. The Sites and Users CSV exports have exactly the import columns, so an export can be edited and imported again.

### B-27 Reaching the request portal from outside the company network — Accepted (2026-11-15)

Refines B-05. "Public" in B-05 means *no account needed*, not *reachable from the internet*. Many employees report from personal phones on mobile data, and many organizations will not expose ManQI. ManQI supports three setups. Each organization picks one with its own network configuration; ManQI itself has no mode switch.

| Setup | How people report | What IT does |
|---|---|---|
| Intranet only | Company PCs, a shared tablet or kiosk, phones on company Wi-Fi | Nothing extra |
| Guest Wi-Fi | Any phone joins the guest Wi-Fi and scans the label | Lets the guest network reach only the portal paths below |
| Portal on the internet | Any phone, any network | A reverse proxy publishes only the portal paths below; everything else stays internal |

- **Fixed portal paths.** Everything an unauthenticated reporter needs is under: pages `/request`, `/a/*` (QR resolver), `/r/*` (status page); API `/api/v1/public/*`; static files `/assets/*` (the SPA bundle contains code only, no data). Nothing outside these paths works without a session, so one allow-list rule in the proxy is enough. `docs/OPERATIONS.md` gives the rule for IIS, nginx and Caddy.
- **`MANQI_PORTAL_URL`** (optional, default `MANQI_PUBLIC_URL`): the base URL printed in QR labels and requester status links, e.g. the internet address while staff keep using the internal `MANQI_PUBLIC_URL`. Its origin is accepted by the CSRF `Origin` check for `/api/v1/public/*` only.
- **Staff scanning a label that points to the portal URL** get the report form (their session cookie belongs to the internal host) with a "Staff: open in ManQI" link to `MANQI_PUBLIC_URL/a/<CODE>`. The in-app scanner takes the asset code from any URL ending in `/a/<CODE>`, whatever the host, so technicians never notice.
- **`MANQI_TRUST_PROXY`** (optional, list of proxy IP addresses/CIDRs, Fastify's built-in `trustProxy`): behind a proxy every request otherwise comes from the proxy's address, and the per-IP portal rate limit (B-05) would block everyone together. Only the listed proxies are trusted for `X-Forwarded-For`. This also improves the login rate limit (ARCHITECTURE §9).
- Email intake (reporting by sending an email) is *Later*: it needs an IMAP client outside the dependency budget, and B-01 excludes email from release 1.

### B-28 Signed QR labels — Accepted (2026-11-15)

Refines B-20 and B-05. Asset codes are easy to guess, and a site PIN printed on a poster protects nothing, so a label proves that the reporter stood in front of it.

- QR content: `${MANQI_PORTAL_URL}/a/<ASSET-CODE>?k=<token>`. `token` = the first 16 characters of base64url(HMAC-SHA256(`qr.secret`, asset id)), 96 bits. It is computed, not stored: no table, no per-asset state.
- `qr.secret` (32 random bytes) is generated at first start and kept in `settings`, like the VAPID keys. Changing it invalidates every printed label; there is no rotation screen in release 1 (*Later*). Because the token signs the asset **id**, a label stops working if its asset code is ever given to a different asset.
- A public submission with a valid token is accepted for that asset's site (if `requests.public_enabled`) without a PIN, with the asset preselected. An invalid or missing token on `/a/<CODE>` shows the form without the asset, as for `/request`.
- `/request` without a scanned label (e.g. a link on the intranet) is accepted only if the site also enables `requests.public_without_qr` (default off); then the optional site PIN (`requests.public_pin`) applies as in B-05.
- Rate limit, honeypot and length limits of B-05 stay. A photographed label can still be misused from anywhere; the rate limit, rejection by a manager and, if needed, reprinting with a new secret are the answers.
- Signed-in users ignore `k`; their access is decided by their session (B-29).

### B-29 What a QR scan shows to a signed-in user — Accepted (2026-11-15)

Refines B-20. `/a/<CODE>` with a session:

- user who may view assets of the asset's site (Admin, Manager, Technician of that site) → the asset page, with a "Report a problem" action;
- Requester of that site → the in-app request form with the asset preselected (they cannot open asset details, PRD §13); the request then appears in their own list;
- user without access to that site → treated as not signed in: the public form if the site enables it, otherwise "You do not have access to this asset".

### B-30 Work categories and request routing — Accepted (2026-11-15)

Requests are not all for the same people: a water leak goes to the facility manager, a machine fault to maintenance. Category and routing are part of the request intake.

- **Categories** are a global lookup list `work_category` (A-24, codes per B-23), e.g. Mechanical, Electrical, Plumbing, Building, Cleaning, IT, Other. Labels are shown to reporters, so they must be plain words. A new installation has none (B-23); the seed adds demo ones including `OTHER`, and organizations are advised to keep a catch-all.
- **On a request** the category is required whenever at least one active category exists (public form, in-app form, offline `create_request`). If the asset's type has a `default_work_category`, it is preselected; the reporter can change it. With no categories configured the field is hidden and routing falls back to site managers.
- **Routing** is per site and category: `request_routes (site_id, category_id, user_id)`. Routed users must be Managers of that site or Admins (only they can convert or reject, B-02). Admins and Managers of the site edit the routing on the site's settings screen; changes are audited.
- **Effect of routing:** the "Work request submitted" notification (B-11) goes to the routed users of the request's site and category. If there are none — no category, no route, or every routed user is disabled or no longer has the site — it goes to all managers of the site, as before. The review queue opens on "Routed to me", with a switch to "All requests of my sites".
- **Routing never restricts access:** any Manager or Admin of the site can still see, recategorize, convert or reject any request of the site (holidays, absences). Changing a request's category notifies the new category's routed users and is audited.
- **On work orders:** `work_orders.category_id` (nullable). A converted WO inherits the request's category; Managers/Admins can set or change it on any WO, and technicians when creating a corrective WO. PM- and rule-generated WOs have none in release 1 unless edited. Backlog lists, exports and reports can filter and group by category.
- Teams (named groups of users, also usable for WO assignment) are *Later*; they would replace the user list per route without changing the rest.

### B-31 Asset codes and asset type codes — Accepted (2026-11-15)

- An **asset code** follows the format of B-23 (`A–Z`, `0–9`, `_`, `-`, starts with a letter or digit, at most 32 characters, upper-cased on input) and is **unique in the whole installation**, archived assets included. The QR URL `/a/<CODE>` (B-20, B-28) names no site, so the code alone must identify one asset. The database enforces both (`assets_code_check`, `assets_code_key`). Plant tags with other characters (dots, slashes, spaces) are entered with `-` or `_` instead; to be confirmed against a real plant extract at the M3 checkpoint.
- **Asset types** are global, like lookups (A-24), and have a **code** (B-23 rules, unique, archived included, unchangeable) as well as a name. Asset CSV imports match the type by its code.

### B-32 Custom fields of asset types — Accepted (2026-11-15)

Refines PRD AST-02. An asset type carries an ordered list of field definitions; assets of the type store their values in `custom_fields`. The rules are pure functions in `src/shared/domain/custom-fields.ts`.

- **A field** has a `key` (`a–z`, `0–9`, `_`, starting with a letter, at most 32; unique in the type; the CSV column is `cf.<key>`), a label (at most 100 characters), a type and a required flag. Types: **text** (at most 1,000 characters), **number** (a JSON number), **date** (`YYYY-MM-DD`), **select** (one of 1–100 unique options, each at most 100 characters). At most 50 fields per type.
- **Values:** text is trimmed; an empty value (`null`, `''`, blank text) means "no value" and is not stored. A required field must have a value. Keys the type does not define are rejected.
- **Editing a type:** label, required flag, options and order can change, and fields can be added. A saved field's key and type cannot change (`400 VALIDATION_FAILED` on `field_defs.<i>.type`). A field or a select option cannot be removed while any asset of the type, archived ones included, still has that value (`409 FIELD_IN_USE`, `details.fields` and `details.options`); the values must be cleared on the assets first. No stored value is ever dropped or hidden by an edit of the type.
- **Making a field required** does not rewrite existing assets: the rule applies the next time each asset is saved.
- Asset types are read by every role (`asset_types.view`, for asset forms and the request category preselection of B-30) and managed by Admins and Managers.

### B-33 Asset hierarchy and lifecycle — Accepted (2026-11-15)

Refines PRD AST-01. The rules are pure functions in `src/shared/domain/assets.ts`.

- **Kind ordering:** a **location** sits at the top of its site or under a location (building → floor → area); **equipment** sits at the top, under a location or under equipment (skids, package units); a **component** sits under equipment or another component, never at the top or directly under a location. Changing an asset's kind is refused when its active children would no longer fit (`kind`: "its children cannot sit under this kind").
- **Parents** must be in the same site (also enforced by the composite foreign key of `0005_assets`), not archived, and never the asset itself or one of its descendants (no cycles). Violations are `400 VALIDATION_FAILED` on `parent_id`.
- **Site:** fixed at creation. Moving an asset to another site means archiving it and creating it again, so work and audit history stay in their site.
- **Code:** can be changed (B-31 format and uniqueness). The QR token signs the asset id (B-28), so a reprinted label works at once; labels printed with the old code stop resolving, and the edit screen warns about it.
- **Archiving:** refused while the asset has children that are not archived (`409 HAS_ACTIVE_CHILDREN`, `details.children`). Restoring is refused while the parent is archived (`409 PARENT_ARCHIVED`). Nothing is archived or restored in cascade.
- **Custom fields** are checked against the asset type (B-32) on create, and on edit whenever the type or the values change. A newly chosen type must be active; an archived type may stay on its assets.
- **Visibility:** every role lists and reads assets of its own sites only. Requesters get `id`, `site_id`, `code`, `name` and `kind` (PRD §13 "name/code only"); Admins, Managers and Technicians get the full record. An asset of a site the user does not have answers `404 NOT_FOUND`, for reading and for changes. Creating in a site the user does not manage is `403 FORBIDDEN`.
- Status is changed by its own command, not by the asset edit; criticality is an ordinary edit field (B-34).

### B-34 Asset status and criticality — Accepted (2026-11-15)

Refines PRD AST-03 and AST-06.

- **Status** (Operational, Degraded, Down, Decommissioned) is set with `POST /assets/:id/status` `{ version, status, note? }` by Admins and Managers of the asset's site, the same people who edit assets. Technicians report a broken asset through a request or work order (M4/M5); letting them set the status directly can be added later.
- Each change writes one `asset.status` audit event with `from`, `to` and the optional note (at most 500 characters). The asset history panel (M5) reads status changes from these events; there is no separate status-history table.
- **Idempotency without `op_id`:** the command sets a value. Setting the status the asset already has returns it unchanged, writes nothing and ignores `version`, so a retried command never duplicates an event. A different status with a stale `version` is `409 VERSION_CONFLICT`. This meets ARCHITECTURE §8 ("retries must not duplicate anything") without storing operation ids.
- **Decommissioned** is only a status in release 1: it does not block editing, children or archiving. Whether PM skips decommissioned assets is decided with M6 (it does: B-57).
- **Criticality** is an ordinary field of asset create and edit (`criticality_id`). A newly chosen value must be an active `criticality` lookup; an archived one may stay on its assets. Changes appear in the `asset.update` audit event.
- **Lists** filter by `status` and `criticality_id` and sort by `code` (default), `name` or `criticality`, each reversible with `-`. Criticality sorts by the lookup's sort order; assets without a criticality come last in both directions.

### B-35 Asset screens — Accepted (2026-11-15)

- **One page `/assets`** with a List | Tree switch. The list searches code, name and field values and filters by site (default: all of the user's sites), kind, status, type and criticality, sorts per B-34 and pages by 50. The tree shows one site at a time and loads one level per expand (at most 500 children per level; a note points to the list beyond that). View, filters and page are kept in the URL.
- **Detail page `/assets/:id`:** breadcrumb from the site down to the parent, status, kind, type, criticality, custom fields (dates as calendar days, never shifted; created/changed instants in the site's time zone), children, and the maintenance history (M5, B-54). Admins and Managers of the site edit, change status, archive/restore and add assets below it.
- **Create/edit is a dialog.** The parent is chosen by searching the asset's site; only kinds that may hold the asset are offered (B-33). Editing the code warns that printed labels must be reprinted.
- **API support:** staff list and detail responses carry `has_children` (active children exist), and `GET /assets/:id` carries `ancestors` (`id`, `code`, `name`, top first). Requesters' reduced view is unchanged.
- **Requesters have no Assets section** in the navigation (sidebar and phone bar). They pick an asset on the request form (M4, B-29), which uses their reduced view.

### B-36 QR labels and the scan page — Accepted (2026-11-15)

Implements B-20, B-28 and B-29 for signed-in users; the public form is M4.

- **Label URL:** `${MANQI_PORTAL_URL}/a/<CODE>?k=<token>` (B-28). `MANQI_PORTAL_URL` (optional, default `MANQI_PUBLIC_URL`) exists from M3 so labels printed before M4 already carry the portal address; changing it means reprinting. The token helper is `src/server/qr/token.ts` (it needs `node:crypto`, which `src/shared` may not use) and is held to 100% coverage like the domain rules.
- **`qr.secret`** is created when the server starts (and, as a fallback, on first use), audited as a system `setting.create` without its value, and never logged or returned by the API.
- **Who:** printing labels and the QR image per asset are for Admins and Managers of the asset's site (PRD §13 "print QR labels"). `GET /assets/:id/qr.svg` answers `Cache-Control: private, no-cache`.
- **Label sheet** (`GET /assets/labels.pdf`, pdfmake): A4 portrait, 3 × 8 labels of 70 × 37 mm, no sheet margin; everything stays at least 4 mm inside each label, clear of the unprintable border of office printers. Each label shows a 24 mm QR code (drawn from the same `qrcode` encoder as the SVG, centred vertically, 5 mm from the label's left edge), the asset code, the name (shortened to 60 characters), the site code and "Scan to report a problem". It takes the asset list filters or one `id`; archived assets are never printed; `start` (1–24) is the first free position on a partly used sheet; at most 600 labels per PDF; an empty or larger selection is `400 VALIDATION_FAILED`. Fonts: Roboto bundled with pdfmake (Apache-2.0); no URL or other file is read.
- **Scan page `/a/<CODE>`** (signed in; the `k` token is ignored): staff who may view the asset's site go to its page (archived assets included); a Requester of the site sees the asset and, until M4 adds the form, a note that reporting comes with work requests; anyone else, and any unknown code, sees "You do not have access to this asset" — the same answer, so codes cannot be probed. Signed-out users get the sign-in page, which returns to the label afterwards.
- **Dependencies added** (both already in the ARCHITECTURE §3.1 budget): `qrcode` 1.5.4 and `pdfmake` 0.3.14, with 50 transitive packages, all MIT, ISC, Apache-2.0 or BlueOak-1.0.0 (`png-js` declares no licence field but ships an MIT LICENSE). Dev: `@types/qrcode`. pdfmake 0.3 has no type declarations; `src/server/types/pdfmake.d.ts` declares the part ManQI uses.

### B-37 Asset CSV import and export, demo plant — Accepted (2026-11-15)

Implements B-10 and B-26 for assets.

- **Columns** (export = import, so an export can be edited and imported again): `site, code, name, kind, parent, type, criticality, status`, then `cf.<key>` for the fields of the asset types in the file. Site, parent, type and criticality are given by code; the asset `code` is the natural key. Exports list the `cf.*` columns of the exported assets' types, by type code and then each type's field order; CSV and JSON exports follow the list filters, contain only the user's sites, and are for Admins, Managers and Technicians (Requesters cannot export).
- **Left-out column vs empty cell:** a column missing from the file keeps the stored values; an empty cell clears them (parent: top of the site; type, criticality, `cf.*`: none). An empty `status` keeps the current status (new assets: Operational). A non-empty `cf.<key>` that is not a field of the row's type is an error; an empty one clears a value left from an earlier type.
- **Rules:** the same as the API, judged as if the whole file were applied: parents may come later in the file or already exist; same site, active parent, kind ordering and no cycles (B-33); custom fields per the type (B-32); new type or criticality choices must be active; the site of an existing asset cannot change (B-33). Admins import into any site; Managers only rows of their own sites. New assets are inserted parents first, all in one transaction.
- **Status:** importable. A changed status is recorded as its own `asset.status` event with the note "CSV import", next to the `asset.update` event for the other changes, so the status history stays complete (B-34). Imports never archive or restore; archived assets can be updated and stay archived (B-26).
- **Demo plant** (`npm run seed` = `manqi seed`): two invented sites (Riverside Plant, Hillside Warehouse), the demo vocabulary for every lookup list (including the `OTHER` work category, B-30), eight asset types with custom fields and default work categories, and 68 assets covering every kind and the operational, degraded and down statuses. No users. It loads only into an installation without assets, demo site codes or demo asset type codes, and otherwise loads nothing and says why; existing lookups with the same code are kept. Everything is written in one transaction and audited as a system action with `via: 'seed'`. All names, codes and makers are invented. Demo users and activity are a separate option (B-113).

### B-38 Work-order and request records — Accepted (2026-11-15)

Settles details of WO-01, WO-02 and B-05 that the PRD leaves open (migration `0006_work`).

- **Title and description:** a work order has a required short `title` (shown in lists and the calendar) and an optional `description`. Converting a request prefills the title from the start of the request's description; the manager can edit it.
- **Kind:** `corrective` or `preventive` (B-04 distinguishes only these). Whether rule-generated WOs (M11) are corrective or a third kind is decided then; adding a kind is a one-line `CHECK` migration. Decided in B-94: no third kind.
- **Default priority:** `medium` when none is set, e.g. a converted portal request.
- **Request reference and status link:** requests are numbered from their own sequence `work_request_number_seq`, shown as `RQ-000123`. The status link of a portal request carries an unguessable 128-bit token of which only the SHA-256 is stored (like sessions), so the link is shown once, right after submitting, and cannot be shown again. In-app requests have no status link; their submitters see them in the app (B-05).
- **Link between request and WO:** `work_orders.request_id` (unique), so a request converts into at most one WO.

### B-39 Work-order state machine details — Accepted (2026-11-15)

Settles the points of B-02 that it leaves open; implemented in `src/shared/domain/workorder.ts`.

- **Named transitions:** `start`, `hold`, `resume`, `complete`, `verify`, `reopen`, `cancel`, the same names as the offline commands (ARCHITECTURE §10). "Who" in B-02 is the permission matrix (PRD §13): `start`, `hold`, `resume` and `complete` are `work_orders.execute` (the assignee, or any technician of the site with `wo.technician_execute_any`), `verify` and `reopen` are `work_orders.verify`, `cancel` is `work_orders.plan`.
- **`wo.self_assign`** defaults to **on**: a technician of the site who starts an unassigned WO becomes its assignee. Managers and Admins are never self-assigned, so they cannot start an unassigned WO; with the setting off, nobody can.
- **`wo.require_verification` off** removes the verify step: `completed → verified` is refused and `completed` is final. Reopening (`completed → in_progress`) stays available to Managers and Admins.
- **Reasons:** a hold needs its reason code (parts / access / other); the text is optional, also for `other`. Reopen and cancel need a non-blank reason text. Any transition may carry an optional text, recorded on its `wo_events` row.
- **Order of checks:** permission, then current status, then required reasons, then the conditions (assignee, verifier ≠ completer, verification on). The completion rules of B-04 are checked by the caller before `complete` (M5).

### B-40 Creating and editing work orders — Accepted (2026-11-15)

Settles how WO-01, B-03 and the PRD §13 rows "Create work orders" and "Assign, prioritize, plan, cancel" meet in the API (`src/server/modules/workorders`).

- **Endpoints:** `POST /work-orders` (`op_id`; a retry returns the WO it created), `GET /work-orders/:id`, `PATCH /work-orders/:id` (`version`). Numbers come from `work_order_number_seq` and are shown as `WO-000123` (`woNumber()`). Lists and views come with the views task of M4; cancelling is the `cancel` transition of `POST /work-orders/:id/transition`.
- **Technicians** may create corrective WOs (`wo.technician_create_corrective`) but not set the planning fields — priority, assignee, `planned_start_on`, `due_on`, `estimated_minutes` — which need `work_orders.plan` ("prioritize, assign, plan" is a Manager/Admin row). Sending any of them is `403 FORBIDDEN` with `details.action = work_orders.plan`. Their WO starts unassigned and at `medium`; with `wo.self_assign` (B-39) they can then start it themselves.
- **Editing** (title, description, asset, category, priority, assignee, planning fields) is `work_orders.plan`: Admins and Managers of the site. Site and kind are fixed after creation; status changes only through transitions. A verified or cancelled WO is final (B-02) and cannot be edited: `409 WO_CLOSED`. Every change is one `work_order.update` audit event with the changed fields; an edit that changes nothing writes nothing.
- **References:** a newly chosen asset must be an active asset of the WO's site, a category an active `work_category` lookup, and an assignee an enabled **technician** with that site (B-03 "one technician"). References kept from before stay valid even if archived or disabled since.
- WOs of a site the user does not have are reported as not found (`404`), like assets.

### B-41 Work-order transition endpoint — Accepted (2026-11-15)

Implements B-02 and B-39 over HTTP (`POST /work-orders/:id/transition`, `transitionWorkOrder()` in `src/server/modules/workorders`); the offline push (M9) calls the same service function.

- **Body:** `{ op_id, transition, hold_reason?, reason? }`, where `transition` is one of `start`, `hold`, `resume`, `complete`, `verify`, `reopen`, `cancel`. It is a command checked against the WO's current state, so it takes no `version`; it does bump the WO's `version`, so an edit based on the old state gets `409 VERSION_CONFLICT`.
- **Effect, in one transaction:** the WO's status and hold reason (cleared when leaving `on_hold`), the assignee on self-assignment (B-39), one `wo_events` row (`status_change`: from, to, user, `occurred_at` = request time, hold reason, reason text as `body`) and one `work_order.transition` audit event.
- **Idempotency:** `op_id` is unique on `wo_events`. A retry returns the WO as it is now and records nothing; an `op_id` already used for another WO is `400 VALIDATION_FAILED`.
- **Errors:** no access to the WO's site `404`; not allowed `403 FORBIDDEN` (`details.action` = the transition's permission); missing hold reason or reason text `400 VALIDATION_FAILED` (`hold_reason` / `reason`); status does not allow it `409 WO_INVALID_TRANSITION` (`details.status`, `details.transition`); `409 WO_NO_ASSIGNEE`, `409 WO_VERIFIER_IS_COMPLETER`, `409 WO_VERIFICATION_DISABLED`.
- **Completer** for `wo.verify_not_self` is the user of the latest `wo_events` change to `completed`.
- **Not yet:** the completion rules of B-04 on `complete` (M5), and the WO settings in `settings` (until an admin screen stores them, the defaults of B-02 and B-39 apply, as for the matrix settings).

### B-42 Checklist steps and notes — Accepted (2026-11-15)

Settles WO-04's checklist and notes in the API (`src/server/modules/workorders/checklist.ts`, `events.ts`).

- **Checklist steps are planning.** Admins and Managers of the site add (`POST /work-orders/:id/checklist`, `op_id`), rename or mark required (`PATCH …/checklist/:item_id`) and reorder (`POST …/checklist/order` with every item id once) the steps. Recording a step's result (ok / not ok / n.a. / value) is execution and comes in M5 ("checklist" in the PRD §13 execute row). Staff of the site read them (`GET …/checklist`, in order).
- **Steps are never deleted** in release 1 (B-02 history; the task lists add, reorder and required only). A wrong step can be renamed or left optional.
- **Notes are execution:** `POST /work-orders/:id/notes` (`op_id`, 1–4,000 characters) needs `work_orders.execute` on the WO — its assignee (any technician of the site with `wo.technician_execute_any`), Managers and Admins. A note is a `wo_events` row of type `note` and is never edited. `GET /work-orders/:id/events` returns the timeline (status changes and notes, oldest first, with the author's name) to staff of the site.
- **Closed work orders:** checklist changes and new notes are refused on verified and cancelled WOs (`409 WO_CLOSED`, like edits, B-40). Completed WOs still take notes (e.g. after a verifier's question) and checklist changes.
- **Audit:** `work_order.checklist_add`, `work_order.checklist_update` (changed fields), `work_order.checklist_reorder` (old and new order), `work_order.note` (the event id, not the text). Changes that change nothing (same flags, same order, `op_id` retry) write nothing. Checklist and note changes do not bump the WO's `version`.

### B-43 In-app work requests and their review — Proposed (2026-11-15)

Settles how WO-06, B-02 and B-30 work in the app for signed-in users (`src/server/modules/requests`, `/requests` screens). The public portal and routing are separate tasks.

- **Submitting** (`POST /work-requests`, `op_id`): any signed-in user of the site — Requesters, Technicians, Managers, Admins. Fields: site, optional asset (an active asset of the site), category, description (1–2,000 characters). The category is required while at least one active work category exists and must be an active one; with none configured it is hidden and may be empty (B-30). The photo of B-05 comes with the file store (M5).
- **Preselection:** `GET /work-requests/defaults?asset_id=` returns the active default category of the asset's type, which the form preselects until the user picks one. Requesters see assets by code and name only, so the server answers this instead of exposing the type.
- **Reading:** Requesters see their own requests; Technicians, Managers and Admins see every request of their sites (PRD §13 `requests.view`). Lists are newest first and filter by status, site and category. Requests the user may not see are not found (`404`).
- **Review** (Managers and Admins of the site, B-02), only while the request is `new`; afterwards `409 REQUEST_DECIDED`:
  - *recategorize* (`PATCH /work-requests/:id`, `version`): a new active category (or none, if no categories exist);
  - *convert* (`POST …/convert`, `op_id`, optional `title`, `priority` default `medium`): creates a **corrective** WO that inherits site, asset, category and description, even if the asset or category was archived since. The title defaults to the first line of the description, at most 80 characters (B-38). The WO starts unassigned; assignment and planning are done on the WO. A retry with the same `op_id` returns the same request and WO;
  - *reject* (`POST …/reject`, `reason`): rejecting an already rejected request changes nothing.
- **What the requester sees:** status labels *New*, *Accepted* (converted) and *Rejected*, the WO number once accepted, and the rejection reason. The reason is written for the reporter (the reject dialog says so); internal WO notes are never shown to requesters.
- **Screens:** `/requests` opens on *New* for reviewers (the review queue of all their sites) and on *All* for others; *Routed to me* comes with request routing. `/requests/new` (also `?asset=<id>` from the asset page's *Report a problem*, B-29), `/requests/:id` with the review actions. A Requester scanning a label gets the same form with the asset preselected (B-29).
- **Audit:** `work_request.create`, `work_request.recategorize`, `work_request.convert` (with the WO id and number) plus `work_order.create`, `work_request.reject` (with the reason). Notifications are wired in M8 (B-70).

### B-44 Request routing in practice — Proposed (2026-11-15)

Implements B-30's routing (`src/shared/domain/requests.ts`, `src/server/modules/requests/routing.ts`, `/admin/routing`).

- **The rule** is `routeRequest()`: the routed users of the request's site and category who can still be routed — an enabled Admin, or an enabled Manager of that site (`canBeRouted()`) — else every enabled Manager of the site (fallback). Admins are reached only through explicit routes, never by the fallback (they have no sites, A-11/B-19). A routed user who is disabled, loses the site or the Manager role is skipped, without the route being deleted.
- **Permission:** a new matrix action `requests.routing` for the PRD §13 row "Request routing (users per site and category)": Admins, and Managers of the site.
- **API:** `GET /sites/:id/request-routes` returns the routed users per category and the candidates (enabled Admins and Managers of the site, plus routed users who can no longer be routed, flagged `routable: false` so the screen can show and remove them). `PUT /sites/:id/request-routes/:category_id` with `user_ids` replaces the routed users of one category; an empty list removes the routing. The category must be a work category; an archived one can only be cleared. Each change is one `request_route.update` audit event (entity: the site) with the old and new user lists; saving the same list writes nothing. Routes carry no `version`: two people saving the same category at once — the last save wins, and both are audited.
- **Screen:** *Admin → Request routing* (`/admin/routing`) rather than a site settings screen, because Managers cannot open the Admin-only sites screen. One site at a time (a picker when the user may route several), one box per active work category with a checkbox per candidate, saved per category.
- **Review queue:** `GET /work-requests?routed=me` lists the requests whose site and category `routeRequest()` sends to the signed-in user. The server evaluates the rule in TypeScript for every site the user reviews and every work category (plus "no category") and lets SQL filter by the resulting pairs. `/requests` opens on *Routed to me* for Managers and Admins, with a switch to *All requests of my sites*; routing never hides requests from a Manager of the site.
- Notifications to the routed users are wired in M8 with the same function (B-70).

### B-45 The request portal in practice — Accepted (2026-11-15; points marked *proposed* are defaults to confirm)

Implements B-05, B-27, B-28 and B-29 for people without an account (`src/server/modules/portal`, `src/web/features/portal`).

- **Per-site settings** (decided): three columns on `sites` (migration `0007_site_portal`): `is_portal_enabled` (B-05 `requests.public_enabled`), `is_portal_without_qr` (B-28 `requests.public_without_qr`) and `portal_pin_hash` (B-05 `requests.public_pin`), all off by default. Admins edit them on *Admin → Sites* (the PIN field appears when editing a site). The PIN is 4–8 digits *(proposed)*, stored as a scrypt hash like passwords, never returned (the API says only `has_portal_pin`) and audited as set / not set, never its value.
- **API** under `/api/v1/public/` (the one prefix a proxy publishes, B-27): `GET form` (sites that take reports without a label, by name and whether they need a PIN; active work categories), `GET labels/:code?k=` (`form` with site and asset for a valid label of an active asset of an open site; `unsigned` for a missing, wrong or unknown label — the same answer, so codes cannot be probed; `closed` for a valid label of a site that takes no portal reports), `POST assets/search` (code and name only, at most 10, after the site and its PIN — decided), `POST requests`, `GET requests/:token`.
- **Accepting a report:** with a valid scanned label: that asset's site, if `is_portal_enabled`, no PIN. Without one: a site with `is_portal_enabled` and `is_portal_without_qr`, and its PIN when set (`403 PORTAL_PIN_WRONG`). Other sites are `404`. Name (≤100) and description (≤2,000) are required, contact optional (≤200); the category follows B-30. Reports are `source = 'portal'`, audited as a system action with `via: label | form`.
- **Abuse controls:** a honeypot field `website` hidden from people and screen readers — when filled, the answer looks like a success and nothing is stored *(proposed)*; 5 reports per hour per client address (B-05); search 60 and lookups 120 per hour per address *(proposed)*. Behind a proxy `MANQI_TRUST_PROXY` (addresses or CIDR ranges) makes the address the reporter's.
- **Reference and status link:** the answer is the reference number (`RQ-000123`) and `MANQI_PORTAL_URL/r/<token>`, shown once. The token is 22 characters of base64url HMAC-SHA256(`qr.secret`, `request-status:` + `op_id`) *(proposed)*: a retry with the same `op_id` gets the same link, and only the token's SHA-256 is stored. Changing `qr.secret` (reprinting labels, B-28) therefore also ends old status links.
- **Status page** (`/r/<token>`): reference, site, date, and the status in plain words — *new*, *rejected*, *accepted* while the work order is open, *done* once it is completed, verified or cancelled (decided: a cancelled WO shows as done). Never the description, notes or rejection reason.
- **Pages:** `/request` and `/r/:token` are public pages outside the app shell. `/a/:code` shows the app to signed-in users (B-29) and the public form to everyone else; a signed-in user without access to the asset's site gets the public form when the label is valid and its site is open, otherwise "no access" (B-29). The *Staff: open in ManQI* link goes to `MANQI_PUBLIC_URL/login?next=/a/<CODE>` rather than `/a/<CODE>` *(proposed)*: the sign-in page continues to the asset when the user is already signed in, and a signed-out staff member is not sent back to the public form.
- **CSRF:** the `MANQI_PORTAL_URL` origin is accepted for `/api/v1/public/*` only. The photo of B-05 comes with the file store (M5).

### B-46 Work-order views — Proposed (2026-11-15)

Implements the views of B-03 and PM-05 (`src/server/modules/workorders/list.ts`, `src/web/features/workorders`).

- **One list API** (`GET /work-orders`) serves the backlog, "my work" and the week calendar: filters `site_id`, `status` (one or more, comma-separated), `priority`, `kind`, `assignee_id` (a user, `me` or `none`), `category_id` (B-30), `asset_id`, `planned_from`/`planned_to`, `due_before`, `q` (title, asset code or name); paging; CSV/JSON export of the filtered list (B-10) with codes and names instead of ids. Staff see the work of their sites (Requesters none, PRD §13).
- **Order:** priority (critical first, WO-02), then due date (none last), then number — the default; also by due date, planned start or number.
- **Backlog** (`/work-orders`) opens on work that is not finished (`open`, `in_progress`, `on_hold`, the B-18 open backlog); *New work order* for everyone who may create one (B-40 decides which fields).
- **Week calendar** (`/work-orders?view=calendar`): one site, Monday to Sunday, work by `planned_start_on` (unplanned work is not shown), "today" in the site's time zone, previous/next/this week.
- **My work** (`/my-work`): the user's unfinished work orders, most urgent first. Online now; the offline technician module (M10) builds on it. The section is shown to roles that execute work. (Since M10 each opens the execute screen `/my-work/:id`, B-77.)
- **Detail** (`/work-orders/:id`, which now also returns the asset and assignee names): the status actions the user may take now (`availableTransitions()`, B-39; hold asks for its reason, reopen and cancel for a reason text), *Edit* for planners (only changed fields are sent), the checklist (add, reorder, required; B-42), and the timeline with a note form for those who execute the work.
- **Assigning:** `GET /work-orders/assignees?site_id=` lists the enabled technicians of a site for Admins and Managers of it (Managers cannot list users, B-21).

### B-47 File uploads — Proposed (2026-11-16)

Implements the file store of A-08 and ARCHITECTURE §9, §10 (`src/server/files/store.ts`, `src/server/modules/files`, `src/shared/files.ts`). Photos on work orders and attaching files to records come with the next M5 task.

- **Upload:** `PUT /api/v1/files/:id`, where `id` is a UUID chosen by the client (offline photos are uploaded before the command that attaches them, §10). The body is the raw file with its own `Content-Type` (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`); no multipart, so `@fastify/multipart` stays unused. That parser exists only for this route; every other route still takes JSON only. At most 10 MB (`413 PAYLOAD_TOO_LARGE`); an empty body is `400 VALIDATION_FAILED`.
- **Magic bytes decide:** the content must be one of the four types by its first bytes, and the declared `Content-Type` must name the same type; otherwise `415 UNSUPPORTED_MEDIA_TYPE`. `detectFileType()` is shared, so the browser can check a file before queuing it.
- **Who uploads:** every signed-in role (new matrix action `files.upload`, global), because Requesters attach photos to in-app requests (B-43). An unattached file is useless until a record that the user may change attaches it; that record's permission is the real check. The session is checked before the body is read.
- **Storage:** the file is written to `MANQI_DATA_DIR/files/YYYY/MM/<uuid generated by the server>` (UTC month of the upload) through a temporary file and a rename, then its `files` row and a `file.upload` audit event (type, size, SHA-256) are written in one transaction. The client's id never appears in a disk path.
- **Idempotency:** a retry by the same user with the same content (SHA-256) answers `200` with the stored file and writes nothing (`201` the first time). The same id with other content or from another user is `409 FILE_ID_TAKEN`. Two uploads of the same id at once: the row's primary key decides, and the loser's copy on disk is removed.
- **Download:** `GET /api/v1/files/:id` (matrix action `files.view`, every role) streams the file with its stored type, `Content-Disposition` (`inline` for images, `attachment` for PDFs, named `<id>.<ext>`), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: private, max-age=3600`. Readable by the uploader while the file is not attached; once attached (`owner_type`, `owner_id`, `site_id`), by whoever may view the owner on that site (`work_order` → `work_orders.view`; owner types are added with their features). Everyone else, archived files and unknown ids get `404`.
- **Not yet:** the portal photo of B-05/B-45 needs an upload without a session under `/api/v1/public/*` and comes with its own task; the cleanup of files that are never attached is B-48.

### B-48 Files that are never attached — Accepted (2026-11-18: option c)

An upload that is never attached (a photo the user abandoned, or uploaded by a client that then failed) stays in `files` and on disk. Should a job remove unattached files after some days (e.g. 30, longer than the offline outbox's 24-hour warning), and is that a hard delete of row and file, or archiving? Until decided, nothing is removed. The product owner decides before offline sync (M11).

**Decided 2026-11-18: nothing is removed in release 1** (put to the developer with the M11 "Needs attention" task, B-85, where discarding a refused photo that was already uploaded leaves such a file). Options considered: (a) a daily job deleting unattached files older than 30 days, row and file; (b) the same job archiving them; (c) nothing. The volume is small (a few resized photos), and a deleting job would need its own review. Revisit if pilot installations show unattached files piling up.

### B-49 Photos on work orders — Proposed (2026-11-16)

Implements the photos of WO-04 and WO-05 on top of the file store (B-47): `attachPhoto()` in `src/server/modules/workorders/events.ts`, `src/web/features/workorders/PhotoGallery.tsx`, `src/web/lib/image.ts`.

- **A photo is a timeline entry.** Migration `0008_wo_photos` adds `wo_events.file_id` (unique: a file is attached once) and the event type `photo` (with a file, without status or text). The timeline (`GET /work-orders/:id/events`) returns `file_id`; the gallery and the timeline line "Added a photo" come from it. The image is read through `GET /files/:id`, whose rule (B-47: `work_order` → `work_orders.view`) shows it to staff of the WO's site.
- **Attaching:** `POST /work-orders/:id/photos` with `{ op_id, file_id }` is execution (`work_orders.execute`, PRD §13 "photos"): the assignee (any technician of the site with `wo.technician_execute_any`), Managers and Admins of the site. The file must be the user's own unattached, not archived upload (`400 VALIDATION_FAILED` on `file_id`: "must be a file you uploaded", "is already attached") and an image — JPEG, PNG or WebP; PDFs stay documents ("must be a JPEG, PNG or WebP image"). In one transaction the file's `owner_type`/`owner_id`/`site_id` become the WO, a `photo` event is written and a `work_order.photo` audit event (event id, file id). A retry with the same `op_id` returns the same event; the same `op_id` with another file or WO is `400` on `op_id`. This is the online form of the offline `attach_photo` command (§10).
- **Statuses:** like notes (B-42), photos are taken in every status but verified and cancelled (`409 WO_CLOSED`); a completed WO still takes them. Attaching does not bump the WO's `version`.
- **Never removed** in release 1, like notes: a wrong photo stays in the timeline. No captions; a note can explain a photo.
- **In the browser:** *Add photos* (several at once; `accept="image/*"`, which offers the camera on phones) for those who execute the work. Each photo is decoded with `createImageBitmap` (camera rotation applied), drawn on a white canvas at most 1600 px on its longest side (`fitWithin`) and saved as JPEG at quality 0.85 — which also drops EXIF metadata such as GPS position — then uploaded under a new id and attached. Images the browser cannot decode (e.g. HEIC outside Safari) get a message asking for a JPEG or PNG. The gallery is a grid of thumbnails, each opening the full image in a new tab. No CSP change: the images come from ManQI's own origin.
- **Not yet:** photos on in-app and portal requests (B-43, B-45), and queuing photos offline (M11). (M10 adds the camera button, upload progress and per-photo retry: B-79.)

### B-50 Labor entries and checklist results — Proposed (2026-11-16)

Implements WO-09 and the result half of WO-04's checklist per B-04 (`logLabor()` in `src/server/modules/workorders/events.ts`, `setChecklistResult()` in `checklist.ts`, `src/web/features/workorders/LaborSection.tsx`).

- **Both are append-only timeline entries** (migration `0009_labor_checklist_results`, ARCHITECTURE §10 "always merge"). `labor` events carry `minutes` and an optional `labor_category_id`; `checklist_result` events carry `checklist_item_id` (a step of the same WO, by a composite key), `result` (`ok`, `not_ok`, `n_a`, `value`) and `value` (`double precision`, exactly for `value`). A check constraint gives each event type exactly its own columns.
- **Who:** both are execution (`work_orders.execute`, PRD §13): the assignee (any technician of the site with `wo.technician_execute_any`), Managers and Admins of the site. Like notes and photos, they are accepted in every status but verified and cancelled (`409 WO_CLOSED`); a completed WO still takes them. Neither bumps the WO's `version`.
- **Labor:** `POST /work-orders/:id/labor` with `{ op_id, minutes, labor_category_id? }` answers `201` with the timeline event. Whole minutes from 1 to 1,440 (one day) per entry; the category must be an active `labor_category` lookup. The entry is the signed-in user's own work: nobody logs time for someone else (the workload report of B-18 counts it for its author). Audit `work_order.labor` (event id, minutes, category).
- **Checklist results:** `POST /work-orders/:id/checklist/:item_id/result` with `{ op_id, result, value? }` answers `200` with the step and its latest result. A new result never overwrites an old one: the step's current result is its newest event (`occurred_at`, then id), and the timeline keeps the history. `GET …/checklist` returns `result`, `value`, `result_by_name`, `result_at` per step. No comment on a result: a note explains a "Not OK". Audit `work_order.checklist_result` (event id, step, result, value).
- **Retries:** an `op_id` already used returns the entry (labor) or the step (result) and records nothing; an `op_id` used for another kind of change, step or WO is `400 VALIDATION_FAILED` on `op_id`.
- **Screen:** each step has *OK*, *Not OK*, *N/A* buttons (pressed state shows the current result) and a value field for those who execute the work; everyone sees the current result with who and when, and "Required steps done: n of m". A *Labor* section lists the entries with their total and offers minutes, an optional labor category and *Log time*. The timeline shows "Logged 45 min · Mechanical" and "Check the seal: Not OK". Quick-pick minutes come with the technician screens (M10, B-77).
- **Not yet:** using these in the completion check (next task), and correcting a wrong labor entry (B-51).

### B-51 Correcting a wrong labor entry — Accepted (2026-11-17: option c)

Labor entries are append-only (B-50), so a mistaken entry (e.g. 600 minutes instead of 60) stays and distorts the technician workload report (B-18, M9). Options: (a) a correction entry with negative minutes, limited so a WO's total per user never goes below zero; (b) Managers and the entry's author may void an entry while the WO is not closed, recorded as its own timeline event and audited; (c) no correction in release 1. Until decided, entries cannot be corrected. The product owner decides before the reports milestone (M9).

**Decided 2026-11-17: (c), no correction in release 1.** The workload report sums the entries as recorded and states this caveat (B-71). Revisit if pilot data shows wrong entries.

### B-52 Completion rules and failure codes — Proposed (2026-11-16)

Implements B-04 and WO-08 (`src/shared/domain/completion.ts`, `checkCompletable()` in `src/server/modules/workorders/service.ts`, `src/web/features/workorders/CompleteDialog.tsx`).

- **One pure rule:** `checkCompletion()` returns what is missing, in a fixed order: `checklist` (with the required steps that have no result; any result counts, `n_a` included), `labor` (`wo.require_labor`), `photo` (`wo.require_photo`), `failure_problem`, `failure_cause`, `failure_remedy` (`wo.require_failure_codes`, corrective work only). The B-04 defaults apply (codes and labor on, photo off) until an admin screen stores settings. The server and the browser call the same function.
- **Failure codes** are three columns on `work_orders` (migration `0010_failure_codes`), each a lookup of its category; a check constraint keeps them empty on preventive work, which shows the fixed code **PM** (a label, not a lookup row). The list export adds them as codes.
- **Codes travel with `complete`:** `POST /work-orders/:id/transition` with `transition: complete` takes optional `failure_problem_id`, `failure_cause_id`, `failure_remedy_id` — the same shape as the offline `complete` command (§10). Codes sent replace the stored ones; codes left out keep them, so completing again after a reopen needs no retyping. Each must be an active lookup of its category (`400 VALIDATION_FAILED` on the field: "must be an active failure_problem code"); on preventive work they are refused ("is not used for preventive work"); on other transitions the schema refuses them ("is only allowed when completing"). There is no separate endpoint to edit codes; correcting them after completion means reopening.
- **Order of checks** (B-39): permission, status, reasons and conditions of the state machine, then the codes sent, then the completion rule. Anything missing is `409 WO_COMPLETION_INCOMPLETE` with `details.missing` and `details.checklist_item_ids`; nothing is written, not even the codes. The completion note is the optional text the transition already records (B-39). The `work_order.transition` audit event of a completion includes the three codes.
- **Screen:** *Complete* opens a dialog: for corrective work three pickers (active codes, plus the stored code even if archived since), preselected with the stored codes; for preventive work the PM line; an optional completion note; "Before completing:" with what is missing ("Record a result for: Check the seal", "Log the time worked.", "Choose a problem code."). *Complete* stays disabled while anything is missing; if the server still refuses, its list is shown the same way. The detail page shows Problem, Cause and Remedy, or "Failure code: PM".
- **Behaviour change:** completing a WO now needs at least one labor entry and, for corrective work, the three codes (with the B-04 defaults). The M4 flow of starting and completing in one click no longer completes.

### B-53 Verification, reopening and follow-up work — Proposed (2026-11-16)

Completes the B-02 close-out on top of the transitions (B-41) and the completion rules (B-52): `allowsFollowUp()` in `src/shared/domain/workorder.ts`, `checkParent()` in `src/server/modules/workorders/service.ts`, the detail page.

- **Follow-ups** (B-02: "further work = new WO with `parent_wo_id`"): `POST /work-orders` takes an optional `parent_wo_id` (migration `0011_parent_wo`; a composite key keeps the follow-up in its parent's site). Everything of B-40 applies unchanged (who creates, technicians' corrective unplanned work, `op_id`). The parent must be a WO the user can see (`400 VALIDATION_FAILED` on `parent_wo_id`, "must be a work order you can see"), of the same site ("must be a work order of the same site"), and closed: verified or cancelled, or completed while `wo.require_verification` is off. While verification is on, more work on a completed WO means reopening it ("must be verified or cancelled (reopen a completed work order instead)"). A WO can have several follow-ups; `GET /work-orders?parent_wo_id=` lists them; the detail and lists return `parent_number`; the export has a `parent` column; `work_order.create` audits `parent_wo_id`.
- **Who completed and verified, and when,** come from the timeline: the latest `wo_events` change to `completed` (the completer B-41 already uses for `wo.verify_not_self`) and to `verified`. No `completed_at`/`verified_at` columns: they would duplicate the timeline, and the B-18 MTTR needs the in-progress and on-hold times from it anyway (M9).
- **Screens:** the detail page shows "Completed by Tom Tech, 16 Nov 2026, 09:00 · Verified by Mia Manager, …" (after a reopen, only the latest completion). *Verify* asks first in a dialog naming the completer ("Verifying closes the work order for good") with an optional note, because it is final. A closed WO offers *Create follow-up* to those who may create corrective work in its site: the work-order form, fixed to the parent's site, with its asset and category and the title "Follow-up: <title>" (at most 80 characters) prefilled, all editable; the new WO opens after saving. A follow-up shows "Follow-up of WO-000007" as a link; the parent lists its follow-ups under *Follow-up work*.
- Reopen (Managers and Admins, reason required) and verify (verifier ≠ completer) are unchanged from B-39/B-41; completing again after a reopen runs the completion rules again with the stored failure codes (B-52).

### B-54 Asset maintenance history — Proposed (2026-11-16)

Implements AST-05 and the history panel promised by B-34 and B-35 (`src/server/modules/assets/history.ts`, `src/web/features/assets/AssetHistory.tsx`).

- **API:** `GET /assets/:id/history?limit=50&offset=0` (limit 1–200) answers `{ items, total }`, newest first (`occurred_at desc, id desc`). For Admins, Managers and Technicians of the asset's site (`assets.view`; PRD §13 "view assets and history"); Requesters `403`; another site's asset `404`. Archived assets keep their history.
- **Entries**, read with one parameterized `UNION ALL` over existing records (no new table):
  - `work_order_created` — every work order of this asset, corrective and preventive (the PRD's "PM activity"), with number, title, kind, current status and creator;
  - `work_order_status` — the milestones of those work orders: changes to completed, verified, cancelled, and reopening (completed → in progress), with the user and the reason or completion note. Starting, holding, resuming, notes, labor and photos stay on the work order's own timeline;
  - `asset_status` — the `asset.status` audit events (from, to, note), including imports and the seed, shown as "System";
  - `asset_lifecycle` — `asset.create`, `asset.archive`, `asset.restore`.
  Field edits (`asset.update`) stay in the audit log for Managers (B-24); only `from`, `to` and `note` are read from audit details.
- **Only this asset:** a location's history does not include its equipment's work orders; a roll-up over the subtree can come with the asset-history report (M9), which also brings CSV/JSON/PDF export (B-10, B-16) on top of the same query.
- **Index:** migration `0012_wo_asset_idx` adds `work_orders(asset_id)` — the composite foreign key does not index it, and at the reference workload (200,000 work orders) the history would otherwise scan the table.
- **Screen:** *Maintenance history* on the asset page (staff only): date in the site's time zone, who ("System" for system actions), "WO-000007 Replace seal: completed" (the number links to the work order), "Status Operational → Down", "Asset archived", and the note underneath; 50 entries at a time with *Show more*; "No history yet." when empty.


### B-55 PM templates and schedules records — Proposed (2026-11-16)

Settles the records of PM-01–03 that ARCHITECTURE §7 leaves open (migration `0013_pm`).

- **Templates are global**, like asset types and lookups (A-24): one task library for all sites, edited by Admins and Managers and viewed by Technicians (PRD §13 "PM templates and schedules"). A template's `name` is unique (archived templates included) and becomes the title of generated work; its `description` is copied to the WO's description.
- **Checklist as JSON:** a template's steps are one `jsonb` array of `{ label, is_required }`, validated by the shared zod schema and copied into `wo_checklist_items` when work is generated. Editing the steps edits the template (`version`); already generated work keeps its own copy. There is no child table for template steps.
- **Schedules** belong to one asset and its site. Calendar recurrence is `interval_count` × `interval_unit` (days/weeks/months) from `anchor_on` (the first occurrence): `fixed` occurrences are anchor + n × interval, `floating` ones count from the completion of the previous work. `next_due_on` is the next occurrence; work is generated `lead_days` before it. `priority` and `assignee_id` go to generated work. The exact rules (month-end, DST, missed runs) are the next-due task of M6.
- **Meter triggers came in M13:** `trigger_type` allowed only `calendar` until `0022_meter_pm` added `meter` and its columns (B-99).
- **Traceability (PM-02):** generated work stores `pm_schedule_id`, `pm_template_id` (the template it was made from, even if the schedule's template changes later) and `due_key` (the occurrence; the due date `YYYY-MM-DD` for calendar PM). All three are set together, only on preventive work; manual preventive work has none. The unique `(pm_schedule_id, due_key)` makes generation idempotent (ARCHITECTURE §12).
- **Not in the schema:** "at most one open WO per schedule" is a rule of `shared/domain/pm.ts`, not an index, until that task settles which statuses count as open.

### B-56 PM templates in practice — Proposed (2026-11-16)

Implements PM-03 on top of B-55 (`src/server/modules/pm`, `src/web/features/pm`).

- **API:** `GET /pm-templates` (search by name, `include_archived`, ordered by name; CSV/JSON export with `name, description, estimated_minutes, checklist` (JSON), `archived`), `GET /pm-templates/:id`, `POST /pm-templates` (`op_id`; a retry returns the template it created), `PATCH /pm-templates/:id` (`version`), `POST /pm-templates/:id/archive` and `/restore` (repeating changes nothing).
- **Permissions:** two global matrix actions, because templates have no site: `pm_templates.manage` (Admins and Managers of any site) and `pm_templates.view` (Admins, Managers, Technicians). Requesters have neither (PRD §13 "PM templates and schedules": ✓ ✓ view –). Schedules keep the site-scoped `pm.manage` / `pm.view`.
- **Limits (technical guards, not product rules):** name 1–200 characters, description up to 4,000, at most 100 checklist steps of 1–500 characters each (the work-order step limit), estimated minutes 0–60,000 (the work-order limit) or empty.
- **Editing:** sending `checklist` replaces every step; steps can be removed, unlike work-order steps (B-42), because generated work keeps its own copy (B-55). A name used by another template, archived ones included, is `409 NAME_TAKEN`.
- **Archiving** a template that an active (not archived) schedule uses is refused with `409 TEMPLATE_IN_USE` (`details.schedule_count`): the schedule would keep generating work from it. Archive the schedules or give them another template first.
- **Audit:** `pm_template.create` (all fields), `pm_template.update` (changed fields only; an edit that changes nothing writes nothing), `pm_template.archive`, `pm_template.restore`.
- **Screen:** *Preventive maintenance › PM templates* (`/pm/templates`, linked from the `/pm` start page until the schedule list of the next tasks replaces it): list with step count, estimated minutes and status; *Show archived*; export; a dialog with name, description, estimated minutes and the checklist editor (add, move up/down, remove, "Required to complete"). Technicians open the same dialog read-only. The PM navigation entry is shown to staff only.

### B-57 Calendar PM recurrence and generation rules — Proposed (2026-11-16)

Settles the rules B-55 left to the next-due task (`src/shared/domain/pm.ts`, `pmGeneration()`); the `pm.generate` job applies them.

- **Dates, not instants:** due dates are calendar days (`YYYY-MM-DD`) computed with integer day numbers, so daylight-saving changes cannot move them. The site's time zone only decides what "today" is (`siteToday(now, site.time_zone)`).
- **Intervals:** days; weeks of 7 days; months keep the day of the month, or the month's last day when it is shorter (Jan 31 → Feb 28/29 → Mar 31). **Fixed** schedules count every occurrence from `anchor_on` (occurrence n = anchor + n × interval), so month ends never drift. **Floating** schedules are due `interval` after the site day on which the previous work order was **completed or cancelled**; before the first one, at `next_due_on`.
- **Lead days:** work for an occurrence is generated from local midnight at the site on `due − lead_days`. The work order is due on the occurrence. Lead days must be shorter than the shortest interval the schedule can have, a month counting as 28 days (`maxLeadDays()`), so generation windows never overlap and a floating schedule's next due date always follows the previous one; the schedule API enforces it.
- **One open WO per schedule:** a WO in `open`, `in_progress` or `on_hold` blocks the schedule's next WO. A completed WO waiting for verification, and verified or cancelled ones, do not.
- **Missed occurrences are not stacked:** when several occurrences of a fixed schedule are already due — the job did not run, or the previous WO stayed open past the next occurrence — only the latest occurrence due by today is generated; the older ones are reported as `skipped` (the job records them in the generation's audit event). They have no work order, so the PM compliance KPI (B-18) does not count them; the audit log keeps them traceable. A floating schedule has one occurrence at a time and generates it late when overdue.
- **Inactive assets:** decommissioned or archived assets get no new PM work (closes the M6 question of B-34). Their schedules stay and resume when the asset is back in service; occurrences passed meanwhile are skipped by the rule above.
- **`next_due_on`:** for fixed schedules, the next occurrence not yet generated (after a generation, the occurrence after the generated one); for floating schedules, the occurrence last generated until its WO is closed.

### B-58 Generated PM work orders — Proposed (2026-11-16)

Settles what the `pm.generate` job (ARCHITECTURE §12) writes when B-57 says an occurrence is due (`src/server/jobs/pm-generate.ts`).

- **The work order:** preventive, the schedule's site and asset, no creator (system) and no work category (B-30). Title, description and estimated minutes come from the template; priority and assignee from the schedule. `due_on` **and `planned_start_on`** are the occurrence, so PM work shows on the week calendar (B-03) and the planner can move it. It carries `pm_schedule_id`, `pm_template_id` and `due_key` (B-55). The template's checklist is copied into `wo_checklist_items` in order, with its required flags.
- **Assignee no longer valid:** when the schedule's assignee is no longer an enabled technician of the site (disabled, role changed, site removed), the WO is generated unassigned and the audit event says `assignee_dropped: true`.
- **Audit:** one `work_order.create` event per generated WO with actor `system`: the usual WO fields plus `pm_schedule_id`, `pm_template_id`, `due_key`, `skipped` (B-57) and `checklist_steps`.
- **`next_due_on` is system bookkeeping:** the job updates it (after a generation, and for a floating schedule once its WO is closed: closing day + interval) without bumping the schedule's `version` and without an audit event, so it never conflicts with a manager's edit. The schedule edit API (next M6 task) must not overwrite it with a stale value.
- **Not generated:** archived schedules, schedules of archived sites, and those of inactive assets (B-57).
- **Failures:** each schedule runs in its own transaction. One that fails is rolled back, logged with its id only, and does not stop the others; the run then ends `failed` in `job_state` and is retried on the next run.
- **The M1 demo job `system.heartbeat` is removed** (ARCHITECTURE §12); `pm.generate` is the scheduler's first real job.

### B-59 PM schedules and forecast in practice — Proposed (2026-11-16)

Implements the schedule part of PM-01/PM-02 and the PM view of PM-05 (`src/server/modules/pm/schedules.ts`, `forecast.ts`; `src/web/features/pm`).

- **API:** `GET /pm-schedules` (filters `site_id`, `asset_id`, `template_id`, `q` on asset code/name and template name, `include_archived`; soonest due first; CSV/JSON export), `GET /pm-schedules/:id`, `POST /pm-schedules` (`op_id`), `PATCH /pm-schedules/:id` (`version`), `POST …/archive` and `…/restore`; `GET /pm-forecast?site_id=&asset_id=&days=` (1–180, default 90). Rows carry the asset code and name, whether the asset is active, the template and assignee names and the open WO (id and number).
- **Permissions:** reading is `pm.view` (Admins, and Managers and Technicians of the site); changes are `pm.manage` (Admins and Managers of the site). Schedules of other sites are not found (`404`); an asset of another site is refused like a missing one (`400` on `asset_id`).
- **Creating:** the site follows from the asset, which must be active; the template must be active; the assignee an enabled technician of the site; lead days at most `maxLeadDays()` (B-57). `next_due_on` starts at the first due date. Clients never send `next_due_on`.
- **Editing:** template, recurrence (fixed/floating, interval, first due date), lead days, priority and assignee; the asset (and so the site) is fixed. Changes apply to work generated afterwards. A changed recurrence recomputes `next_due_on` (`nextDueAfterEdit()`): fixed — the first occurrence of the new rule after the latest generated occurrence, or the first due date when none was generated; floating — unchanged once work exists (the job counts from the closing day), else the first due date. Other edits leave `next_due_on` to the job (B-58). Lead days are checked against the merged rule. The audit event lists the changes, `next_due_on` included when it moved.
- **Archiving** keeps open work orders. **Restoring** a schedule whose template is archived is refused with `409 TEMPLATE_ARCHIVED`. Audit: `pm_schedule.create`, `.update`, `.archive`, `.restore`.
- **Forecast** (`pmForecast()`): for each active schedule of an active site and asset, from the site's today for `days` days: the open PM work order (with its number) when due by then; a fixed schedule's grid from `next_due_on`, with only the latest overdue occurrence (the one the job will generate, B-57) marked overdue; a floating schedule's `next_due_on` when it has no open WO, then occurrences projected one interval after the previous due date (or after today when that is later), marked *estimated*. Decommissioned and archived assets are left out. At most 2,000 rows (`truncated` says when there were more).
- **Screens:** *Preventive maintenance* (`/pm`): the schedule list (search, site, *Show archived*, export; Edit and Archive/Restore for managers of the site) and a *Forecast* view grouped by week (Monday first, overdue on top) with the number of tasks and estimated hours per group; links to PM templates. The schedule dialog: asset search (site chosen first when the user manages several), template, fixed or floating with an explanation, every N days/weeks/months, first due date, lead days with the maximum shown, priority, assignee. The asset page has a *Preventive maintenance* panel with the asset's schedules and *Add schedule* (asset preselected) for managers; not offered for inactive assets.

### B-60 PM compliance view — Proposed (2026-11-16)

Implements PM-04 with the B-18 definition (`src/shared/domain/kpi.ts`, `src/server/modules/pm/compliance.ts`, `src/web/features/pm/PmCompliance.tsx`). M9's reports reuse the same rule.

- **Which work orders:** every preventive WO with a `due_on` in the period (from and to included) in the user's sites — generated by a schedule or created by hand. Skipped occurrences have no WO and are not counted (B-57).
- **Completion:** the site day of the WO's **first** change to `completed`; a later reopening does not undo it, and verified work counts. A completed or verified WO without such a timeline event counts at its last update.
- **Populations** (`pmComplianceStatus()`), with deadline = `due_on + pm.grace_days`:
  - *on time* — first completed on or before the deadline;
  - *late* — first completed after it, or not completed and the deadline has passed (site's today);
  - *open* — not completed, deadline not passed yet;
  - *cancelled* — current status cancelled, shown apart.
- **Rate** = on time ÷ due, where due = on time + late + open (B-18: cancelled excluded; open work stays in the denominator, and the screen shows it next to the rate). No rate when nothing was due.
- **Grace days:** `pm.grace_days` uses its default of 3 until an admin settings screen stores it, like the other settings; responses state the value used.
- **Who:** `reports.view` — Admins, and Managers of the site (PRD §13: technicians get the site dashboard and their own workload, not reports).
- **API:** `GET /pm-compliance?from=&to=&site_id=` (period at most 366 days) answers the period, grace days, totals and the same counts per site; `GET /pm-compliance/work-orders` (same filters, `compliance` = one population, paging, CSV/JSON export) lists the work orders behind the numbers with due date, deadline, completion day and population.
- **Screen:** *Preventive maintenance › Compliance* (`/pm?view=compliance`): from/to (default the previous calendar month), the site filter of the page, the rate with a one-line explanation, the five counts (each one filters the list), a table per site when there are several, and the work-order list (first 200, export for all).

### B-61 Inventory records — Proposed (2026-11-16)

Settles the records of INV-01–04 and B-15 that ARCHITECTURE §7 leaves open (migration `0014_inventory`). Some points became clear only once the inventory, work-order and lookup pieces were put together, and they clarify earlier text.

- **The catalog is global, stock is per site.** `parts` has no `site_id`, like asset types (A-24); `part_stock` holds one row per part and site (B-15). A part's `code` follows the asset-code format and is unique in the installation, archived parts included, because CSV imports and links match parts by code.
- **Units come from the `unit` lookup** (clarifies B-15's "free-text unit"). A-24 already makes units one shared vocabulary "to keep reports comparable across sites", and the `unit` lookup list existed with no user. A part's `unit_id` is required; the service checks that it is a `unit` lookup, as it does for criticality.
- **The ledger is the truth.** `stock_movements` is append-only; `quantity` is the signed change of `on_hand` (receive and return > 0, consume < 0, adjust ≠ 0). An adjustment needs a non-blank `reason`, the other types have none; consume and return name a work order of the same site, the others none. Each movement writes its row and applies `on_hand = on_hand + quantity` in one transaction, so `on_hand` always equals the sum of the ledger (the M7 "Done when" test). The unique `op_id` makes retried and offline commands write once. `occurred_at` is when it happened (offline consumption syncs later), `created_at` when it was stored.
- **Negative stock is a setting, not a constraint.** `on_hand` has no lower bound in the schema; the service refuses consumption below zero unless `inventory.allow_negative` is on (B-15).
- **Reorder point:** null means no threshold (the part is never low); otherwise ≥ 0. `low_since` is set only where a reorder point exists; the `inventory.low_stock` job uses it for once-per-crossing notifications (§12).
- **Part use is not copied into `wo_events`** (clarifies ARCHITECTURE §7, which planned "part event types" there). The ledger rows with `wo_id` already are the work order's part history; a second copy would be a second source of truth. The WO timeline and asset history read them from `stock_movements`.
- **Required parts are not stored** (clarifies B-03). `asset_parts` links the parts that fit an asset; a WO shows its asset's links as the informational required-parts list. There is no reservation (B-15) and no per-WO list in release 1. The comment in migration `0006_work` that announced "required parts (M7)" columns is superseded; released migrations are not edited.
- **Asset links are plain rows**, like `request_routes`: unlinking deletes the row (it is a relation, not a business record; the audit event keeps the history).

### B-62 Parts catalog, stock per site and asset links in practice — Proposed (2026-11-17)

Implements INV-01 and the stock and reorder-point part of INV-02 on top of B-61 (`src/server/modules/inventory`, `src/web/features/parts`).

- **Permissions** (PRD §13 "Parts catalog, receive, adjust stock"): the catalog is global like PM templates, so the matrix gains `parts_catalog.manage` (Admin, Manager) and `parts_catalog.view` (Admin, Manager, Technician). Stock and asset links belong to a site: `parts.view` (staff of the site) and `parts.manage` (its Admins and Managers). Requesters see no parts.
- **Catalog API:** `GET /parts` (search `q` over code and name, `include_archived`, paging; `site_id` = only parts stocked in that site), `GET /parts/:id`, `POST /parts` (`op_id`), `PATCH /parts/:id` (`version`; name and unit), `POST /parts/:id/archive|restore`. Each part carries `stock`: its rows in the sites the user may see (all sites for Admins), with `is_low` (`isLowStock()` in `shared/domain/inventory.ts`: at or below the reorder point). The detail adds the linked assets of those sites.
- **The code never changes** (like asset types, B-23): imports and links match parts by code. Codes are unique in the installation, archived parts included (`409 CODE_TAKEN`).
- **The unit is fixed once the part has stock movements** (`409 UNIT_IN_USE`): their quantities are in that unit. Before that it can be corrected. A new or changed unit must be an active `unit` lookup.
- **Stock per site:** `PUT /parts/:id/stock/:site_id` with `{ reorder_point, version? }`. Without a stock row it stocks the part in the site (`on_hand` 0; `version` must be absent); afterwards it changes the reorder point (`version` must match, else `409 VERSION_CONFLICT` with the current row). `reorder_point: null` = no threshold and clears `low_since`. `on_hand` is never set here: only stock movements change it (next task). A site the user cannot manage, or that does not exist, answers 404.
- **Asset links:** `GET /assets/:id/parts` (the asset's parts with their stock in the asset's site, or `null` when not stocked there) and `PUT /assets/:id/parts/:part_id` with `{ linked: true|false }`; repeating either changes nothing and writes no audit. The answer is the asset's updated list. A foreign or unknown asset or part answers 404.
- **Archived parts** keep their stock rows and links, are hidden from lists unless asked, and take no new stock rows, reorder points or links (`409 PART_ARCHIVED`); they can still be unlinked. Archiving is never refused: stock still on hand stays visible on the part's page. (The movements task decides whether archived parts can still be consumed or received.)
- **Audit:** `part.create`, `part.update` (changed fields), `part.archive`, `part.restore` (no site); `part_stock.create`, `part_stock.update` (the stock row, with its site); `asset.part_link`, `asset.part_unlink` (the asset, with its site; details name the part).
- **Screens:** *Parts* (`/parts`): search, a "Stocked at" site filter, show archived, and per part the on-hand quantity of each of the user's sites with "Low" in words; Admins and Managers add parts. *Part page* (`/parts/:id`): code, unit, edit, archive/restore; a stock table of the user's sites (on hand, reorder point, Low / OK / Not stocked) where Admins and Managers of a site stock the part and set its reorder point; the assets it fits. The asset page gets a *Spare parts* panel: linked parts with on-hand at the asset's site; Admins and Managers of the site link (search the catalog) and unlink.

### B-63 Stock movements in practice — Proposed (2026-11-18)

Implements receive, adjust, consume and return (INV-02, INV-03) on the ledger of B-61 (`src/server/modules/inventory/movements.ts`, `shared/domain/inventory.ts`). Settles the point B-62 left open (archived parts) and clarifies how the WO page shows part use.

- **API.** `POST /parts/:id/movements` with `{ op_id, site_id, movement_type: 'receive', quantity }` or `{ op_id, site_id, movement_type: 'adjust', quantity, reason }` (`parts.manage`, Admins and Managers of the site; an unknown or foreign site answers 404). `POST /work-orders/:id/parts` with `{ op_id, part_id, movement_type: 'consume' | 'return', quantity }` in the WO's site. Both answer `201 { movement, stock }`. `GET /parts/:id/movements` (`parts.view`: the ledger of the user's sites, newest first, `site_id`, paging) and `GET /work-orders/:id/parts` (`work_orders.view`: the WO's movements, oldest first).
- **Quantities** have at most 3 decimals. Receive, consume and return take a positive quantity; the ledger stores consumption as negative. An adjustment is a signed, non-zero change (not a counted level) with a reason of 1–500 characters, so two corrections in a row never overwrite each other.
- **Consume and return are execution**, like notes and labor (B-42, B-50): `work_orders.execute` on the WO, in every status but verified and cancelled (`409 WO_CLOSED`). A return may not exceed what the WO used of that part (consumed minus returned; `409 RETURN_EXCEEDS_USE` with `details.used`).
- **Negative stock** (B-15): a movement that takes stock away may not leave `on_hand` below zero unless `inventory.allow_negative` is on (`409 INSUFFICIENT_STOCK` with `details.on_hand`); a movement that adds stock is always accepted. This applies to adjustments too. The setting is not stored yet: like the WO settings of B-04, its default (off) applies until the admin settings screen exists. `checkMovement()` is the rule.
- **Archived parts** (open in B-62): they are not received and not stocked in a new site (`409 PART_ARCHIVED`), but stock already on hand can still be consumed, returned and adjusted, so it can be used up or written off.
- **The first movement of a part in a site stocks it there** (a `part_stock` row with no reorder point, audited as `part_stock.create`), so receiving does not need the "Stock here" step first. A consumption in a site without stock fails with `INSUFFICIENT_STOCK` and creates nothing.
- **Concurrency and retries.** One transaction per command: the WO (for consume/return) and the stock row are locked `FOR UPDATE`, the part `FOR SHARE`; then a movement with the same `op_id` is looked up and returned unchanged if it is the same command (another command with that `op_id` is `400` on `op_id`); then the ledger row is inserted and `on_hand` changed with `on_hand = on_hand + quantity`. Two first attempts with the same `op_id` that race are resolved by the unique key and one re-run. Movements do not bump the stock row's `version` (which guards the reorder point only). The integration tests run parallel consumption and parallel retries and check `on_hand` = sum of the ledger.
- **`low_since` is kept by every change of stock or reorder point** (`nextLowSince()`): it is set to the change's time when stock becomes low, kept while it stays low and cleared when it is not. The `inventory.low_stock` job (next task) therefore only reads it: a crossing is a new `low_since`.
- **Audit:** `stock.receive`, `stock.adjust`, `stock.consume`, `stock.return` (entity `stock_movement`, the site; details part, signed quantity, reason or WO).
- **Part use on the WO page** (clarifies B-61 "the WO timeline reads them"): a *Parts* panel next to Labor shows the net quantity per part (used minus returned) and each entry; the timeline itself stays `wo_events` only. Asset history (B-54) does not list part use in release 1.
- **Screens.** Part page: per site *Receive* (not for archived parts) and *Adjust* (add or remove, with a reason) for Admins and Managers of the site, and a *Stock movements* table (when, site, kind, signed quantity, WO link or reason, who). WO page *Parts* panel: *Use part* offers the asset's linked parts first (B-03) with the on-hand quantity of the WO's site, or a catalog search; *Return* per part. Each dialog keeps its `op_id` until the command succeeds, so pressing Save again after an error is a retry. The offline `consume_part` command (§10) will post to the same route.

### B-64 Low stock: the job and the list — Proposed (2026-11-19)

Implements the low-stock part of INV-02 and INV-04 on top of `low_since` (B-63): the `inventory.low_stock` job (`src/server/jobs/low-stock.ts`) and the low-stock list (`src/server/modules/inventory/low-stock.ts`). Notifications themselves need the `notifications` table of M8, as for request routing (B-44).

- **A crossing is a `low_since` value.** Migration `0015_low_stock` adds `part_stock.notified_low_since`: the `low_since` the job last handled. A crossing is new exactly when `low_since` is set and differs from it. Storing the handled crossing (not a run time) means a movement that commits while the job runs is never missed, and an old value left behind after the stock recovers is harmless: the next crossing has a different `low_since`. A partial index on `part_stock (site_id) where low_since is not null` serves the job and the list.
- **The job** runs every 15 minutes (ARCHITECTURE §12). One `UPDATE … SET notified_low_since = low_since … RETURNING` marks and returns every new crossing, so each is handled exactly once even after a crash. Stock that recovers before a run is not reported; stock that stays low is not reported again, also when its reorder point changes while low. Archived parts and sites are skipped and handled if they become active again while still low. Until M8 the job logs how many crossings it handled; M8 inserts one notification per crossing for the site's managers (B-11) in the same transaction (done, B-70).
- **The list:** `GET /parts/low-stock` (`parts.view`, staff of the site): the stock rows with a current crossing in the user's sites (`site_id` narrows to one), archived parts and sites left out, ordered by site code then part code, paged (default 100, at most 500). Each item is the part (id, code, name, unit code) with its `PartStock` of that site.
- **Screen:** *Low stock* (`/parts/low-stock`, linked from the Parts page for staff): site, part code (to the part page), name, on hand, reorder point, low since in the site's time zone; a site filter when the user has more than one site. The M9 dashboard can reuse the endpoint.

### B-65 Parts and stock CSV import and export — Proposed (2026-11-20)

Implements B-10 and B-26 for parts and stock (`src/server/modules/inventory/csv.ts`, `stock-list.ts`). As for assets (B-37), exports have exactly the import columns, so an export can be edited and imported again.

- **Two files, because they have different natural keys and permissions.** Parts (`code, name, unit`; key `code`; `unit` is a `unit` lookup code) is the global catalog: `POST /parts/import` for Admins and Managers (`parts_catalog.manage`). Stock (`site, part, reorder_point, on_hand`; key site + part, both codes) belongs to a site: `POST /parts/stock/import` for Admins (any site) and Managers (rows of their own sites; others are row errors, as in B-37).
- **Parts rules** are the API's (B-62): the code never changes (it is the key); a new or changed unit must be an active `unit` lookup; a part with stock movements keeps its unit (row error). Archived parts are updated and stay archived (B-26).
- **Stock: left-out column vs empty cell** (as B-37). A left-out `reorder_point` or `on_hand` keeps the stored value. An empty `reorder_point` clears it (no threshold). An empty `on_hand` keeps the stock: clearing a quantity has no meaning, and a blank cell must never zero a store by accident.
- **`on_hand` is a counted quantity (≥ 0), never written directly.** A different count is recorded as one `adjust` movement for the difference with the reason "CSV import" (B-15, B-61), so `on_hand` stays the sum of the ledger and the import shows in the part's movements. This is how an installation loads its opening stock and how a stock-take is imported. The import locks `part_stock`, so no movement interleaves with it.
- **Archived parts** (B-62, B-63): their existing stock can still be counted, but they are not stocked in a new site and get no new reorder point (row error). A row that stocks a part in a site creates its stock row, as the first movement does (B-63).
- **`low_since`** follows the imported reorder point and count (B-63), written together with the reorder point so a cleared threshold never leaves a crossing behind.
- **Audit** with `via: 'import'`: `part.create`/`part.update`; `part_stock.create`/`part_stock.update` (reorder point); `stock.adjust` (count). Imported movements have no `op_id`; a repeated import is unchanged by its counts instead.
- **Exports** (B-10): `GET /parts?format=csv|json` (the catalog with the list's filters; JSON carries the stock of the user's sites), `GET /parts/stock` (every stock row of the user's sites by site and part code, `site_id`, `include_archived`, paging, and `?format=csv|json`) and `GET /parts/low-stock?format=csv|json` (columns `site, part, name, unit, on_hand, reorder_point, low_since`). Staff read them (`parts_catalog.view`, `parts.view`); Requesters cannot export. A part's movement table is not exported in release 1.
- **Screens:** the Parts page has *Catalog* and *Stock* rows with *Import CSV* (Admins and Managers) and *Export CSV/JSON* (staff), following the page's search and "Stocked at" filters; the *Low stock* page exports its list. The import dialog is the shared one (check, then import all or nothing).
- `headerColumns()` (which columns a file has, for "left-out keeps") moved from the assets routes into the import framework, now that two importers need it.

### B-66 Real-time invalidation: events from the audit trail — Proposed (2026-11-16)

Implements the SSE half of A-10 and ARCHITECTURE §13 (`GET /api/v1/events`, `src/server/http/live-events.ts`, `src/server/modules/events/routes.ts`, `src/web/lib/live-events.ts`). Replaces "services publish real-time events" (ARCHITECTURE §5) with one mechanism that cannot be forgotten.

- **Events come from `audit()`.** Every business mutation already writes one `audit_events` row in its transaction (CLAUDE.md rule 4). The same `INSERT` returns `pg_notify('manqi_changes', {entity, id, site_id})`. PostgreSQL delivers a notification only when its transaction commits, in commit order, and identical payloads within one transaction once: a rolled-back change sends nothing, and no browser refetches before the change is visible. Jobs (`pm.generate`), imports and later modules send events without any extra code; the access net already checks that every mutating route audits. The payload never carries audit details. Core PostgreSQL only, no extension.
- **The hub** listens on its own `pg.Client` (`application_name` `manqi-events`, not from the pool), started when the app is ready. If that connection fails it reconnects with backoff (1 s doubling to 30 s) and then sends `{ "type": "resync" }` to every stream, because notifications are not queued for a listener that is gone.
- **Event:** `{ type: "<entity>.changed" | "resync", id, site_id }` (`src/shared/schemas/events.ts`). Sent entity types and who receives them (the view permission of the record, PRD §13): `work_order` (`work_orders.view`), `work_request` (`requests.view`), `asset` (`assets.view_basic`), `asset_type`, `lookup` (every role), `site` (`sites.view`), `pm_schedule` (`pm.view`), `pm_template` (`pm_templates.view`), `part` (`parts_catalog.view`), `part_stock` and `stock_movement` (`parts.view`), `user` and `api_key` (Admins). Site records go only to users of their site; global records by role. Other entity types (settings, files, test events) are not sent.
- **Requesters get no `work_request` events.** They may only see their own requests, and an event does not say whose request it is; sending them would reveal when colleagues report problems. Their screens refetch when opened.
- **Route:** `GET /api/v1/events`, `authorize('events.subscribe')` — a new action every role has, like `sites.view`, so the route follows the "every route calls authorize()" rule. `Content-Type: text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, the usual security headers, `retry: 5000`, a comment line every 25 s.
- **Session re-check.** Every 60 s the stream re-reads its session with `currentSessionUser()`, which does not move the sliding expiry (the stream cannot send a refreshed cookie, and an open tab alone must not keep a session alive). It ends the stream after logout, expiry, a disabled account or a temporary password, and otherwise adopts the user's current role and sites. A browser whose stream ended reconnects and gets `401`, after which `EventSource` stops.
- **Shutdown:** open streams are ended in Fastify's `preClose` hook, or the server would wait for them forever.
- **Browser:** `useLiveEvents()` runs once per signed-in tab (inside `RequireSession`). It maps each event type to query-key prefixes (`INVALIDATES`, e.g. a work order also refreshes asset history and PM compliance) and invalidates them after collecting events for 300 ms, so an import of thousands of rows causes one refetch. After `resync` or a reconnect following an error it invalidates every query. Only queries on screen refetch.
- **Known limit:** over HTTP/1.1 a browser allows six connections per site and each open tab holds one stream; behind an HTTP/2 reverse proxy this does not apply (OPERATIONS.md). A cross-tab shared connection is not built in release 1.
- **Cost:** a transaction that sends a NOTIFY takes a brief global lock at commit, serializing such commits. Business mutations are few (reference workload, ARCHITECTURE §14); IoT readings are not audited and send nothing. If M12/M13 ever audit at ingest rates, revisit this.

### B-67 In-app notifications: table, list and read state — Proposed (2026-11-16)

Implements the in-app channel of B-11 (`notifications` table, bell, list, mark read). Creating notifications for the B-11 events is the next M8 task; it calls `notify()` from the services.

- **A row per recipient** (migration `0016_notifications`): `user_id`, `site_id` (of the record; null if none), `kind` (one per B-11 event: `wo_assigned`, `wo_critical`, `alert_fired`, `request_submitted`, `request_recategorized`, `low_stock`, `sync_rejected`), `entity_type` + `entity_id` (the record it opens: `work_order`, `work_request`, `part`, `alert`; no foreign key, several tables), `params` (jsonb object), `created_at`, `read_at`.
- **Text is rendered in the browser** from `kind` and `params` (`notification.<kind>` in en.json), so messages stay translatable (A-18). The values are taken when the notification is created and are not updated later. Params per kind, which the next task must fill: `wo_assigned`, `wo_critical` → `number` (`WO-000123`), `title`; `request_submitted` → `number` (`RQ-000123`), `summary` (start of the description); `request_recategorized` → `number`, `category`, `summary`; `low_stock` → `part` (code), `site` (name), `on_hand`, `reorder_point`; `alert_fired` → `asset`, `rule` (M13); `sync_rejected` → `number`, `reason` (M11).
- **`notify(trx, now, …)` runs in the caller's transaction**, so a rolled-back change notifies nobody; duplicate recipients are notified once.
- **Own notifications, current sites.** `notifications.view_own` (every role). A user lists and marks only their own, and, like every list, only those of sites they still have (Admins: all; a notification of no site is always shown). Another user's or a hidden one is `404`.
- **Reading is not a business change:** `POST /notifications/:id/read` and `POST /notifications/read-all` write no audit event (they would flood the audit log), and need no `op_id` because repeating them changes nothing. Read-all marks only notifications created up to the request, so one arriving meanwhile stays unread. The access net lists both in `AUDITED_ELSEWHERE` with this reason.
- **Live bell:** inserting and reading notifications send a NOTIFY naming the recipient (`entity` `notification`); the hub (B-66) sends `notification.changed` only to that user's streams and never passes the user id on.
- **No retention in release 1:** rows are kept, like other records. A cleanup of old read notifications would need its own decision.
- **Screens:** a bell with the unread count next to the logo (sidebar on desktop, header on phones) opens `/notifications`: *Unread* (default) / *All*, *Mark all as read*, newest first, the time in the site's time zone (the browser's for notifications of no site). Opening an entry marks it read and goes to its record (an alert opens the alert log, B-98; alerts have no page of their own).

### B-68 Web Push: keys, subscriptions, mutes and sending — Proposed (2026-11-16)

Implements the push channel of B-11 and PRD MOB-06 (`src/server/push/`, `src/server/modules/push`, `src/web/sw.ts`, `src/web/push/`, `src/web/features/notifications/PushSettings.tsx`). Push adds nothing the in-app list (B-67) does not show; when it cannot be delivered, the list is the fallback.

- **Library:** `web-push` 4 (in the dependency budget, ARCHITECTURE §3.1) is **MPL-2.0**, allowed because it is used unmodified (B-17); its dependencies are MIT, ISC, BSD-3-Clause and Apache-2.0. Its types are declared in `src/server/types/web-push.d.ts`.
- **VAPID keys** are generated at first start (`main.ts`, after migrations, like the QR secret B-28) and kept in `settings` as `push.vapid` (audited `setting.create` without the keys). The private key is never logged or returned. Replacing the pair ends every browser's subscription.
- **Contact:** `MANQI_PUSH_CONTACT` (a `mailto:` address or an `https` URL, which push services require in the VAPID signature); default `MANQI_PUBLIC_URL` when it is https. Without either, push is off (start-up log line; `GET /push` reports `enabled: false`; notifications are still marked handled so nothing piles up).
- **Subscriptions belong to the session** that registered them (migration `0017_push`: `push_subscriptions` with `session_id` → `sessions` `ON DELETE CASCADE`; `endpoint` unique). Logout, password reset, disabling the user and the session clean-up remove them, so a shared phone never shows the next user's notifications to the previous one. A browser has one endpoint: when another user subscribes on it, the row moves to them. At sign-out the browser also unsubscribes; after a new sign-in it links its subscription again only if the same user turned push on there (`localStorage` `manqi.push.owner`), never asking for permission by itself.
- **Only real push services.** The server sends requests to subscription endpoints, so `PUT /push/subscription` accepts only `https` endpoints on the default port, without credentials, whose host is (a subdomain of) `fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com` or `notify.windows.com` (`isPushEndpoint()`); the sender checks again before each request. Anything else is `400` (server-side request forgery).
- **Mutes are per user and event type** (`push_mutes`, B-11 "mute push per event type"); the in-app list still shows muted kinds.
- **Routes** (`notifications.view_own`, every role, own data): `GET /push` (`enabled`, `public_key`, `muted_kinds`), `PUT /push/subscription` (`PushSubscription.toJSON()`; `204`), `POST /push/unsubscribe` (`{ endpoint }`, own only; `204`), `PUT /push/mutes` (`{ muted_kinds }`, the full list). Personal preferences like read state (B-67): no audit events, no `op_id` (repeating them changes nothing).
- **Sending at most once.** `notifications.pushed_at` (existing rows marked handled by the migration). A run claims up to 100 unhandled notifications with one `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING`, then sends to the recipient's subscriptions of live sessions of enabled users. Not pushed (but handled): read, older than one hour, or a muted kind. Runs start when the real-time hub (B-66) sees a notification commit, and from the `notifications.push` job every 30 s for anything missed; overlapping runs never send twice. A crash after the claim loses that push rather than repeating it.
- **Message:** `{ tag, title, body, url }`, the text rendered on the server with the same shared `notificationText()`/`notificationPath()` as the list (English, A-18); `TTL` one hour; urgency `high` for Critical work and alerts. A push service answering `404`/`410` deletes the subscription; other failures are logged with status and host only (the endpoint path identifies the browser) and not retried.
- **Service worker** `src/web/sw.ts`, served at `/sw.js` (`no-cache`, scope `/`): shows each push (`tag` replaces an older one of the same notification) and on click focuses an open ManQI window and navigates it to the notification's page (a same-site path only, `safeNext()`), or opens one. Built by a second Vite build (`vite.sw.config.ts`, classic IIFE) because `vite-plugin-pwa` is on hold (B-69); the dev server serves it as an ES module. No app icon until M10 makes them (done: B-76).
- **Screen:** *Push on this device* on `/notifications`: the browser's state (not supported, blocked, off, on), *Turn on push* (asks permission on the click) / *Turn off push*, one checkbox per event type, and the note that iPhone and iPad need ManQI on the home screen (iOS 16.4+; possible once M10 adds the manifest).

### B-69 vite-plugin-pwa brings a CC-BY-4.0 package — Accepted: option (b) (decided 2026-11-17)

ARCHITECTURE §3.3 lists `vite-plugin-pwa` (MIT) in `injectManifest` mode for M10 (app shell cache, manifest, icons). It depends on `workbox-build`, which depends on `@babel/preset-env` → `browserslist` → **`caniuse-lite`, licensed CC-BY-4.0**: browser-support data used at build time, not shipped in the app. CC-BY-4.0 is not on the allowed list (B-17, A-21). Options: (a) allow CC-BY-4.0 for build-time data packages, as A-21 allowed BlueOak-1.0.0 (attribution in `THIRD_PARTY_NOTICES`); (b) keep the hand-built service worker of B-68 and add the precache manifest and icons in M10 with a few lines of build code instead of the plugin. Until decided, M8 uses (b) and nothing is installed. The developer decides before M10.

**Decision (2026-11-17): (b).** `vite-plugin-pwa` is not used and no license exception is made. The hand-built worker gets its cache list from `vite.sw.config.ts`, and the icons are made once by `npm run icons` and committed (B-76).

### B-70 Who is notified of what — Proposed (2026-11-16)

Wires the B-11 events that exist before M11/M13 to `notify()` (B-67), in the transaction of the change that causes them, so a rolled-back change notifies nobody and an `op_id` retry notifies nobody twice. The rules are pure (`src/shared/domain/notifications.ts`, 100% tested); `src/server/modules/workorders/notify.ts` and `src/server/modules/requests/notify.ts` load the people and write the rows.

- **Nobody is notified of their own action** (`recipients()` drops the actor): a Manager who makes their site's WO Critical, or submits a request routed to themselves, is not told. System actions (PM generation, the portal, the low-stock job) have no actor.
- **"Site managers" are the enabled Managers of the site** (`siteManagerIds()`), never Admins: Admins have no sites (A-11, B-19) and are reached through explicit request routes only, as in the routing fallback (B-44).
- **Work assigned to you** (`wo_assigned`, params `number`, `title`): whenever a WO's assignee changes to someone — created with an assignee, assigned or reassigned on edit, or generated by PM with the schedule's assignee. Unassigning tells nobody.
- **Work set to Critical** (`wo_critical`, `number`, `title`): when a WO becomes Critical — created, edited, converted from a request or generated by PM at Critical — to its assignee and the site's managers. A WO that stays Critical tells nobody again. A WO assigned and made Critical at once gives the assignee both notifications (two B-11 events).
- **Request submitted** (`request_submitted`, `number`, `summary` = the first line of the description, at most 80 characters): to `routeRequest()`'s users (routed, else the site's managers, B-30, B-44), from the in-app form and the public portal.
- **Request recategorized** (`request_recategorized`, `number`, `summary`, `category` label): to the people newly responsible — those the new category routes to who were not reached under the old one (`recategorizedRecipients()`), so when both fall back to the site's managers nobody is told twice. Clearing the category (possible only when no categories exist) shows `—`.
- **Low stock** (`low_stock`, `part` code, `site` name, `on_hand`, `reorder_point`; opens the part): one notification per crossing to the site's managers, in the job's transaction that marks the crossing handled (B-64).
- Alerts (M13) and offline changes rejected during sync (M11) are wired with their milestones.

### B-71 KPI rules in practice — Proposed (2026-11-17)

Settles the points of B-18 it leaves open, for RPT-01–04 and RPT-06 (`src/shared/domain/kpi.ts`, 100% tested against hand-calculated fixtures). The rules are pure; the report and dashboard services turn `wo_events`, audit events and work orders into their inputs.

- **Periods** are instants, `from` included and `to` excluded (`inPeriod()`); the server sets them to the start of the site's days.
- **MTTR** (`repairTime()`, `mttrSummary()`): corrective WOs only, all of them (no exclusion of emergency work). A WO counts once, at its **latest** change to `completed`, if it is completed or verified now; reopened and not completed again, it does not count. Repair time is the time spent in `in_progress` up to that completion: time on hold **and time spent completed before a reopen** are left out. A completion without a start counts as 0 minutes. Shown as count, mean and median in minutes. *Source:* `wo_events` status changes. *Caveat:* times are when the transitions were recorded, not when work physically began or ended.
- **Open backlog** (`backlogSummary()`): WOs in `open`, `in_progress`, `on_hold`, by priority and age band. Age = site days from `created_on` to the site's today; bands **0–7, 8–30, 31–90, over 90** days (`BACKLOG_AGE_BANDS`).
- **Technician workload** (`workloadSummary()`), one row per technician in scope; other users' entries are ignored:
  - *assigned* — distinct WOs that became assigned to the technician in the period (created with them, assigned on edit, or self-assigned on start; the source is the audit trail);
  - *completed* — distinct WOs the technician changed to `completed` in the period (a re-completion after a reopen counts once);
  - *labor minutes* — the technician's own labor entries in the period (B-50). *Caveat:* wrong entries cannot be corrected (B-51 c) and are summed as recorded;
  - *overdue open* — WOs assigned to them now, in the backlog, with `due_on` before the site's today.
- **Planned work share** (`wasPlannedBeforeStart()`, `plannedShareSummary()`): WOs first started in the period; planned when `planned_start_on` was set strictly before the first start and stayed set until then. No rate when nothing started. *Caveat:* only as good as planners' habit of setting the planned start.
- **PM compliance** is unchanged (B-60).

### B-72 Operations dashboard — Proposed (2026-11-17)

Implements RPT-01 and the B-18 asset health overview with the B-71 rules (`src/server/modules/dashboard`, `src/web/features/dashboard/DashboardPage.tsx`).

- **API:** `GET /api/v1/dashboard?site_id=` (`dashboard.view`: Admins, and Managers and Technicians of their sites — PRD §13 gives technicians the site dashboard). Every number is limited to the user's sites; a `site_id` the user does not have answers empty, as the other lists do. Read-only: no audit, no `op_id`.
- **Open work:** `backlogSummary()` of the work orders in `open`, `in_progress`, `on_hold`, by priority and age band, each work order aged in its site's time zone (`created_at` → site day, against the site's today).
- **Overdue PM:** preventive work still open with `due_on` **before the site's today** (`isOverdueOpen()`); no grace days — those only decide *late* in PM compliance (B-60). The total, and the 10 most overdue (due date, then number) with their asset.
- **Asset health** (B-18): non-archived assets counted by status, and the assets with open Critical or High work (counts of each), Critical first, then High, then code; the total and the first 10. Not a prediction.
- **Alerts:** counts of unacknowledged and active alerts and the 10 newest unacknowledged ones, with a link to the alert log (B-98; `null` until M13).
- **Screen** at `/`: a site filter when the user has more than one active site (kept in the URL as `site_id`), and four cards: the priority × age table (each priority links to the backlog filtered by it and the site), overdue PM (each to its work order; *View all* to the PM forecast, which lists overdue work first), asset health (each at-risk asset to its page) and alerts. Work-order and asset events refresh it (B-66).
- **Requesters** have no dashboard: the Dashboard menu item needs `dashboard.view`, and `/` sends them to `/requests`.
- Low stock (B-64) is not on the dashboard in release 1; its own list stays under *Parts*.

### B-73 Report pages — Proposed (2026-11-17)

Implements RPT-02–04 and the asset-history report promised by B-54, with the B-18 and B-71 rules (`src/server/modules/reports`, `src/web/features/reports`). Exports (CSV/JSON, PDF) are the next M9 tasks.

- **Who:** `reports.view` (Admins, and Managers of the site) for every report. The workload report is `workload.view`: a Technician gets only their own row (PRD §13 "own workload"). Requesters have no reports; the *Reports* menu item needs one of the two. Every number is limited to the user's sites; a `site_id` the user does not have answers empty, and another site's asset is `404`. Read-only: no audit, no `op_id`.
- **Periods** are site days `from`–`to` (both included, at most 366 days). Each site's events count by its own days: `sitePeriod()` turns the days into instants in the site's time zone (`siteDayStart()`, first instant of the day, also when DST skips midnight).
- **PM compliance trend** (`GET /reports/pm-compliance-trend?from&to&site_id`): the B-60 populations per calendar month of `due_on`, every month of the period listed (empty ones with no rate), and totals equal to `/pm-compliance` for the same filters (the same query). Default: the last 12 full months.
- **MTTR** (`GET /reports/mttr?from&to&site_id&group=asset|location`): B-71's repair time of each corrective work order whose latest completion falls in the period, count/mean/median per group and in total. *By location* = the nearest ancestor of the work order's asset (or the asset itself) whose kind is `location`; work without an asset, or with no location above it, is one "No location" row (by asset: "No asset"). Rows by count, then code; that row last. Default: the previous calendar month.
- **Technician workload** (`GET /reports/workload?from&to&site_id`): one row per technician of the report's sites, by name (disabled technicians only when they have numbers). *Assigned* is read from the audit trail: `work_order.create` (`assignee_id`, also PM generation and request conversion), `work_order.update` (`changes.assignee_id.to`) and `work_order.transition` (`assign_to`, self-assignment on start). Only work of the report's sites counts. Default: the previous calendar month.
- **Backlog aging** (`GET /reports/backlog?site_id&limit&offset`): now, no period. Priority × age band in total and per site, and the open work orders oldest first (number, site, priority, status, assignee, created day, band), 50 at a time up to 200 on screen; all rows come with the export.
- **Asset history** (`GET /reports/asset-history?asset_id&include_children&from&to&limit&offset`): the B-54 entries of the asset, or with `include_children` of the asset and every descendant (archived included), each naming its asset, newest first; `from`/`to` are optional site days of the asset's site. The asset page uses the same query (`historyEntries()`).
- **Screen** `/reports`: one button per report the user may see (Technicians: none, just their workload), From/To (each report's default), the site filter when the user has more than one site, each report's definition in one line; the PM trend shows the rate as a bar; MTTR switches *By asset* / *By location*; the asset history finds an asset by code or name and offers *Include everything below this asset*. Filters live in the URL. Work-order and asset events refresh it (B-66).
- **Not in release 1's report pages:** planned work share (B-18; the rule is in `kpi.ts`), downtime and other RPT-07 measures.

### B-74 Exports with context — Proposed (2026-11-17)

Completes B-10 "CSV and JSON export of every list view" for M9 and RPT-05's "files include reporting period and generation context" (`sendExport()` and `exportMeta()` in `src/server/http/export.ts`).

- **Every export says what it holds.** JSON is `{ meta, items }`: `meta` = `title`, `period` (`{ from, to }` or null), `filters` (the query's filters; `site_id` shown as `site` with the site's code), `generated_at` (UTC) and `generated_by` (the user's name). Reports add `summary` (totals, per-site tables, grace days). Paging (`limit`, `offset`) never limits an export.
- **Report CSVs** (`/reports/*`, `/pm-compliance`) start with `# Report: …`, `# Period: … to …` (when there is one), `# Filters: k=v; …` (or `none`), `# Generated: <UTC> by <name>`, an empty row, then the header and rows. Reports with totals end with a `total` row. Rates are 0–1 with four decimals, minutes with one. Spreadsheets show the `#` rows as text.
- **List CSVs stay import-compatible:** no context rows, header on line 1, so an exported Sites, Users, Assets or Parts file imports again unchanged (B-26, B-37, B-65). Their context is in the JSON `meta` and the file name (`<list>-<UTC time>.csv`).
- **New exports:** the five reports (B-73), the PM compliance summary (one row per site and the total), work requests (staff of the site), the PM forecast and API keys (Admins; name, prefix, sites, creator and dates — never the key).
- **Who:** the same permission and site limits as the screen. Requesters export nothing (PRD §13 "Dashboards, reports, exports"): their own request list refuses `?format=` with `403`. A Technician's workload export has only their own row.
- **Not exported:** notifications (personal), a work order's timeline, checklist and parts (the work-order PDF comes with B-16), request routing (configuration), stock movements (B-65) and the dashboard (not a list).
- **Screens:** *Export CSV* / *Export JSON* on each report, the PM compliance summary, the requests list (staff), the PM forecast and the API keys page, with the screen's filters.

### B-75 PDF reports — Proposed (2026-11-17)

Implements B-16 and the PDF half of RPT-05 with pdfmake (already in ARCHITECTURE §3.1 for labels): `src/server/pdf/` (`engine.ts` sets pdfmake up once, `layout.ts` the shared page, `reports.ts` and `work-order.ts` the documents).

- **Which:** `?format=pdf` on `GET /work-orders` (list, landscape), `/pm-compliance` (rate, counts per site and the work orders with their population), `/reports/mttr`, `/reports/workload` and `/reports/asset-history` (portrait); `GET /work-orders/:id/report.pdf` for one work order. The PM trend, backlog aging and the other lists keep CSV/JSON only and refuse `format=pdf` (`400`).
- **Who:** exactly as the screen and the CSV: `work_orders.view` and the site for work orders (another site's is `404`), `reports.view` for reports, a Technician's own row for workload; Requesters get none.
- **Page:** A4, Roboto. On every page a header — `MANQI_INSTALLATION_NAME` (new setting, default "ManQI") and the title, the period and filters (site by code, as in B-74), "Generated <UTC> by <name>" — and "Page x of y" at the foot. English text from the same `en.json` labels as the screens; tables repeat their header row on each page; each KPI report states its definition (RPT-06).
- **2,000 rows at most:** longer lists print the first 2,000 and the header says "Showing 2,000 of N rows. Narrow the filters or use CSV for all rows." A 2,000-row work-order list renders in about 0.6 s (106 pages), far under the 10 s of M9.
- **Work-order detail:** number and title; site, status, kind, priority, asset, category, assignee, estimate, planned start, due; who completed and verified it and when (latest, B-53); failure codes (or PM); follow-up of; description; checklist with results; labor with total; parts movements; the timeline; photo thumbnails, three per row, at most 12. Photos are read from the file store and embedded as data (pdfmake reads no URL and no file but its fonts). WebP photos and those past 12 are counted ("n more photos in ManQI"). If an image is damaged (uploads are checked by their first bytes only, B-47) the report is rendered again without photos, counted as not shown, and a warning is logged.
- **Times:** the header's generation time is UTC; instants in tables are in the site's time zone; dates are site days.
- **Screens:** *Export PDF* next to CSV/JSON on the work-order list, PM compliance, MTTR, workload and asset history; *Print report (PDF)* on the work-order page.

### B-76 Installable PWA: manifest, icons, app-shell cache, install guidance — Proposed (2026-11-17)

Implements PRD MOB-01 for M10 without `vite-plugin-pwa` (B-69 option b).

- **Manifest** `public/manifest.webmanifest` (copied by Vite to `/manifest.webmanifest`, served `application/manifest+json`, `no-cache`): name and short name "ManQI", `id`/`start_url`/`scope` `/`, `display: standalone`, white background and `theme_color` (the app's light background), English (A-18). `index.html` links it, the Apple touch icon, `theme-color` and the Apple web-app title.
- **Icons** `public/icons/`: `icon-192.png`, `icon-512.png` (purpose `any`, logo at 84 %), `icon-maskable-512.png` (logo at 60 %, inside the maskable safe zone), `apple-touch-icon.png` (180 px). The logo is black line art, so every icon has a white background. `scripts/icons.ts` (`npm run icons`) draws them from `src/web/assets/brand/manqi.svg` with Playwright's Chromium (already a dev dependency); they are committed, so a build never needs a browser. Rerun it when the logo changes. Push notifications use `icon-192.png` (B-68).
- **App-shell cache** (`src/web/sw-cache.ts`, wired in `src/web/sw.ts`): `vite.sw.config.ts` lists the built `index.html`, `manifest.webmanifest`, `icons/*` and `assets/*` (no source maps, not `sw.js`) and a version = the first 16 hex digits of a SHA-256 over their names and contents; both are compiled into `sw.js`, so each release changes the worker. Install stores the list in the cache `manqi-shell-<version>`, then the worker takes over at once (`skipWaiting`, `clients.claim`) and deletes other `manqi-shell-*` caches (never other caches). Fetches: only same-origin `GET`; `/api` and `/health` are never touched (no data is cached here; offline data is M11's IndexedDB store); page loads go to the network first and fall back to the cached `index.html` only when the network fails (a server error page is shown as it is); listed files come from the cache, else the network; everything else goes to the network untouched. In development the list is empty and the worker caches nothing. A page still open on an older version loads files it lacks from the network.
- **Registration:** `main.tsx` registers `/sw.js` at every start (before, only when push was turned on); a failure is ignored (the app works online).
- **Install guidance** (`src/web/install/`), in the account area of the app shell (sidebar on desktop, *More* sheet on phones), below *Change password*: where the browser fires `beforeinstallprompt` (Chrome/Edge on Android and desktop) an *Install app* button shows the browser's own prompt (the browser's mini-infobar is suppressed; the event works once, then the button goes); on iPhone/iPad (also iPadOS reporting a Mac with touch) the line "To install ManQI, tap Share, then Add to Home Screen."; nothing once opened as an installed app (`display-mode: standalone` or `navigator.standalone`), after `appinstalled`, or in other browsers (Firefox, Safari on macOS: their own menus still work). No banner or reminders.
- **HTTPS** is required for the worker and installation, except on `localhost` (ARCHITECTURE §14).

### B-77 Technician mode: My work and the execute screen — Proposed (2026-11-17)

Implements PRD MOB-05 for M10 on the existing APIs (B-42, B-49, B-50, B-52, B-63); no server change. `src/web/features/technician/`.

- **Two screens.** *My work* (`/my-work`, B-46) lists the user's unfinished work as large cards (number, title, asset, status, priority, due date; "Overdue" in red text when the due day is before today in the site's time zone) and opens each on the **execute screen** `/my-work/:id`. The full page `/work-orders/:id` is unchanged for planners and desktop use; the execute screen links to it (*Full details*). Who may not execute the work order (B-02 matrix: not its assignee without `wo.technician_execute_any`, or not of its site) or a verified or cancelled one is sent to the full page. In M11 these two screens read from the offline store (ARCHITECTURE §10).
- **Layout:** one column; number, title, status, priority, due (or *Overdue*), the asset as a link, the description cut to 3 lines with *Show more*; then checklist, note, labor, parts, photos. Touch targets are at least 44 px, main buttons 48 px.
- **Action bar** fixed at the bottom (above the phone navigation): the next step forward as the big button (*Start*, *Resume* or *Complete*) and *Put on hold* beside it, from `availableTransitions()` (B-39). Hold asks for its reason and complete runs the completion check with failure codes in the existing dialogs (B-52). Verify, reopen and cancel stay on the full page. After completing, the screen shows who completed it and the way back to *My work*.
- **Checklist:** each step has full-width *OK*, *Not OK*, *N/A* buttons (pressed state = current result) and a number-pad value field. After *Not OK* the note box gets "<step>: Not OK – " and the focus, so only the finding is typed (no comment on a result, B-50).
- **Quick notes:** chips *Done as planned.*, *Waiting for parts.*, *Needs follow-up work.*, *No access to the asset.*, *Cleaned and inspected.* add their phrase on a new line of the note box; the text can be edited before *Add note*. Fixed English texts (A-18), not configurable in release 1.
- **Labor quick-picks:** one tap logs 15, 30, 45 min, 1 h, 1 h 30 min or 2 h at once, without a confirmation (the entry is in the total and the timeline right away; B-51: no correction in release 1). While the work is in progress, *Since start: n min* logs the minutes since this user last started or resumed it, rounded up to 5 (5–1,440). *Other…* opens a minutes field. The labor category last chosen on this device is the default (`localStorage` `manqi.tech.labor_category`; ignored once archived) and is changed on the screen.
- **Parts picker:** the parts used with *Return*; *Use part* lists the asset's linked parts as large rows (with stock in the site), a search finds any other; after choosing, a − / + stepper (default 1, in the part's unit, typing allowed) and *Use*. The negative-stock rule and its messages are those of B-63.
- **No double entries:** every status step, result, note, labor entry and part use keeps its `op_id` until it is saved; a failed one shows the error and is sent again with the same `op_id` (*Retry*, or the same button), so the server records it once.
- **Photos:** the existing gallery and upload (B-49) until the M10 photo-capture task.

### B-78 In-app QR scanner, WebAssembly in the CSP — Proposed (2026-11-17; CSP change approved by the developer)

Implements PRD MOB-04 (QR part) for M10 (`src/web/features/scan/`, page `/scan`, the *Scan QR* entry of the phone bar).

- **Detector:** the browser's own `BarcodeDetector` when it reads `qr_code` (Chrome on Android, Safari on macOS); otherwise the `barcode-detector` ponyfill (in the budget, ARCHITECTURE §3.2), which decodes with ZXing compiled to WebAssembly: iPhone, iPad, desktop Chrome on Windows and Linux, Firefox. The ponyfill and its `.wasm` (≈ 950 kB, 410 kB compressed) are separate files loaded only when needed, so browsers with a native detector never download them. The `.wasm` is ManQI's own copy under `/assets/` (`prepareZXingModule` `locateFile`), never the library's default CDN, so scanning works on closed networks and, cached by the service worker (B-76), offline.
- **Dependency:** `barcode-detector` **3.2.3** (exact; 3.2.4 was two days old when added), bringing `zxing-wasm` 3.1.6, `type-fest` 5.10.0, `tagged-tag` 1.0.0 and `@types/emscripten` 1.41.6: all MIT (`type-fest` "MIT OR CC0-1.0"). ZXing-C++ inside the `.wasm` is Apache-2.0. `THIRD_PARTY_NOTICES` (M16) lists them.
- **Content-Security-Policy:** `script-src 'self' 'wasm-unsafe-eval'` is added (decided by the developer, 2026-11-17). Browsers refuse to compile WebAssembly under `'self'` alone. `'wasm-unsafe-eval'` allows WebAssembly compilation only — no `eval()`, `new Function` or inline script — and scripts still come only from ManQI itself, so it adds no way in for an attacker who cannot already run script in the page. Without it iPhones could not scan in the app, and the Camera-app route fails for an installed iOS app (labels open in Safari, which has another session than the home-screen app).
- **Scanning:** the rear camera (`facingMode: environment`, no audio) starts when the page opens, in a square viewfinder with an aiming frame, and is read every 200 ms. The first value that is a ManQI label goes to `/a/<CODE>`, whose resolver decides what the user may see (B-29, B-36; unknown codes and foreign sites get the same answer). Accepted values: any http(s) URL whose path ends in `/a/<CODE>`, whatever the host and query (B-27), or a bare asset code (B-31 format, upper-cased). Anything else shows "This is not a ManQI asset label…" and scanning goes on. Leaving the page stops the camera and the reading.
- **When the camera cannot be used** the page says why, and typing the code stays available below: *not supported* (no secure context or no camera API: HTTPS needed), *not allowed* (how to allow it in the browser settings, *Try again*), *no camera*, *in use by another app* (*Try again*), *could not start* (e.g. the decoder failed to load; *Try again*). The camera is released on every failure.
- **Typing the code:** *Asset code* (upper-cased as typed) and *Open*; a pasted label URL works too; anything else says "Enter the asset code as printed on the label, e.g. PUMP-101."
- **Not in this task:** scanning while offline resolves through the server (M11 reads the local store), and a torch switch.

### B-79 Photo capture: camera button, upload progress, failures per photo — Proposed (2026-11-18)

Implements the photo part of PRD MOB-04 for M10, on top of B-47 and B-49 (no server change): `src/web/features/workorders/PhotoGallery.tsx`, `photoUploads.ts`, `uploadFile()` in `src/web/lib/api.ts`. Used by the execute screen (B-77) and the full work-order page.

- **Two buttons** for those who execute the work: *Take photo* (`accept="image/*" capture="environment"`: the rear camera opens directly, one photo) and *Choose photos* (`accept="image/*" multiple`: the gallery, several at once). On computers both open the file picker.
- **One row per new photo** with a preview and its state: *Waiting…*, *Preparing…* (resized as in B-49: ≤ 1600 px JPEG, EXIF dropped), *Uploading… 45 %* with a progress bar, *Saving…* (attached), then the row goes and the photo is in the gallery. One photo at a time, to keep memory low on phones. More photos can be added while others upload, and the rest of the screen (checklist, note, labor, parts) stays usable.
- **Failures stop only that photo**; the others go on (before, a failure dropped the rest of the batch). The row says why: no connection (*Retry when you are back online*), the photo is too large or cannot be read (JPEG or PNG wanted), the work order is closed, or the server's message. *Retry* (not offered when it cannot help: unreadable, too large, closed) reuses the resized photo, the file id and the `op_id`, so the server stores the file once (same id and content → `200`, B-47) and attaches it once (same `op_id`, B-49). *Discard* drops it. An upload that succeeded but whose attach failed and is then discarded stays an unattached file (B-48).
- **Upload progress:** `uploadFile()` uses `XMLHttpRequest` instead of `fetch`, because only it reports upload progress; same request, errors (`NETWORK` when no answer arrives) and idempotency.
- **Preview from memory:** the CSP gains `img-src 'self' blob:` (planned in ARCHITECTURE §9). A `blob:` URL can only point to data the page itself made, so no outside image is allowed. Previews are released when the photo is saved or discarded and when the page is left.
- **MOB-07 timing:** taking a photo costs one tap plus the camera, and the technician goes on with the next step while it uploads. The completion check counts saved photos only, so where a photo is required (`wo.require_photo`, B-04, default off) *Complete* waits for the upload. A resized photo is typically 150–400 kB, a few seconds on a mobile network; the usability test (MOB-07) records the network state.
- **Not in this task:** photos survive neither a page reload nor going offline before they are saved; the outbox of M11 queues them (ARCHITECTURE §10).

### B-80 Accessibility and phone-size checks of the technician screens; the MOB-07 timed run — Proposed (2026-11-18)

Closes M10 (`tests/e2e/mobile.spec.ts`, `tests/e2e/a11y.ts`, the shared set-up `tests/e2e/fieldwork.ts`); implements the automated half of B-13 for the technician screens and the "timed run" of MOB-07.

- **Axe** (`@axe-core/playwright` 4.14.0, in ARCHITECTURE §3.3, with `axe-core` pinned at 4.14.0 because 4.14.1 was two days old; both MPL-2.0, used unmodified and only in tests, B-17) checks WCAG 2.0, 2.1 and 2.2 at levels A and AA, with no rule switched off. Any finding fails the test with the rule, the elements and the help link, and is fixed in the app. Checked in every project (desktop, Pixel 7, iPhone 15): *My work*, the execute screen (top; *Other…* minutes and the parts picker open; the quantity stepper; a photo whose upload failed), the hold and completion dialogs, the scan page (camera refused, wrong code typed) and, on phones, the *More* sheet. A dialog is checked on its own: the page behind it is dimmed on purpose and was checked before it opened.
- **Phone size** (Pixel 7 and iPhone 15 only): no sideways scrolling on *My work*, the execute screen and the scan page; every visible button, link, field and photo button in their main area is at least **44 × 44 px** (B-77; WCAG 2.2 AA itself asks for 24 px), and the check fails if it measured fewer targets than expected; the action bar is fully on screen, in the lower third, above the phone navigation, and stays there while the page scrolls. The on-screen keyboard is not simulated by Playwright, so whether it hides *Add note* is left to the manual pass (M15).
- **MOB-07 timed run** (phone projects): the representative completion — open the work from *My work*, *Start*, one checklist result, *Take photo*, *Since start* labor, a quick note, *Complete* with the three failure codes (corrective work; labor required by default, B-04) — measured from opening *My work* to "Completed by…". The result (project, device, network, seconds, taps, typed characters) is attached to the Playwright report as `mob-07-timing` and printed in the log. It measures the system's share only (screen loads, upload, saves), with no human reading, aiming the camera or choosing codes; it fails above 60 s as a sanity limit. First results: Pixel 7 (Chromium) **1.1 s** locally and **1 s** in CI; iPhone 15 (WebKit, CI) **3 s**; both 16 taps and 0 typed characters, no network throttling. The human usability session (M10 checkpoint) measures the real task against 60 s.

### B-81 Offline sync on the server: pull, push and rejected ops — Proposed (2026-11-18; points 1–4 approved by the developer)

Implements the server half of ARCHITECTURE §10 for M11 (migration `0018_sync_ops`, `src/server/modules/sync`, `src/shared/schemas/sync.ts`, `src/shared/domain/sync.ts`). The four points below were put to the developer before coding and approved as written.

1. **Push reuses the online services** (closes the M11 task "command handlers reuse the same service functions"): each op type calls the service of the online route that does the same thing, with the payload parsed by that route's schema (`op_id` from the op itself). The push adds no business rule; permission, site, status and completion checks are the services' own, against the server state at push time.
2. **When offline work happened:** timeline entries and stock movements written by a push get `occurred_at` = the device's `created_at`, but never later than the server's time (a fast clock) and never earlier than the work order's latest timeline entry (a slow clock, or work recorded meanwhile) — `offlineOccurredAt()`. MTTR, workload periods and the B-61 "when it happened" therefore follow the field work, while the timeline keeps its synced order and "the latest completion" (B-41, B-53) stays the one synced last. Records' `created_at`, audit events and WO `updated_at` keep the server time. Work requests have no `occurred_at` and keep the server time.
3. **Rejected ops:** ops are processed one by one in order and a rejection does not stop the ones after it (each is checked on its own; e.g. labor after a rejected `complete` is still applied). A rejection — any 4xx error of the service, or an invalid payload — is stored in `sync_ops` with its error. Pushed again, the op gets the same rejection without being re-run, so a lost answer never turns a rejected op into a silently applied one or a second notification; the technician copies or discards it on the device (§10). The user gets one in-app `sync_rejected` notification per rejected op (B-11, B-67 params `number`, `reason` = the error message), about the work order when they can still see it; a rejected `create_request` or an op on a work order they can no longer see notifies nobody (the device lists it). An `op_id` already stored for another user is rejected and not stored. Any other failure (5xx, database) stops the push: the answer lists the results up to there and the rest stays in the outbox.
4. **B-48 stays Open** until the M11 "Needs attention" task, where discarding a queued photo first leaves an unattached upload; nothing is removed until it is decided.

- **Permission:** a new matrix action `sync.use` (Admins, Managers, Technicians: those who execute work; not a PRD §13 row) for both routes. Requesters get `403`; their in-app requests stay online.
- **Pull** (`GET /sync/pull`, `Cache-Control: no-store`): the user, their active sites, the default settings of the shared rules (`work_orders`, `completion`, `inventory`), the work orders assigned to the user in `open`, `in_progress`, `on_hold` (at most 500, the list route's largest page), their checklists with current results, full timelines and part movements, their assets with the parent path and the last 5 work orders on each, each asset's linked parts with stock in its site, the active parts catalog with stock in the user's sites, and active lookups. Built from the online read functions, so it never shows more than the online screens (another site's work never travels, even if assigned to the user).
- **Push** (`POST /sync/push`): `{ ops: [{ op_id, type, wo_id, payload, created_at }] }`, 1–100 ops, each `op_id` once, `wo_id` null exactly for `create_request`; a malformed envelope is `400` and nothing is processed. Payloads: the online bodies without `op_id`; transitions without `transition`; `set_checklist_result` adds `item_id`; `consume_part` has no `movement_type` (always consume). Answer `{ results: [{ op_id, result }] }`, rejected ones with `error` (`{ code, message, details }`) and `work_order` (the server's current WO, or null).
- **Audit:** the push writes no audit event of its own; each applied op writes its service's event in the service's transaction. `sync_ops` is server bookkeeping, not a business record.

### B-82 The offline store on the device — Proposed (2026-11-18; points 1–3 approved by the developer)

Implements the store half of ARCHITECTURE §10 for M11 (`src/web/offline/`): the IndexedDB snapshot, outbox and photo stores, and the technician screens reading only from them. The three points below were put to the developer before coding and approved as written.

1. **Split with the sync engine:** this task builds the store and moves the technician screens' *reads* onto it. Saving still calls the online routes as in M10; after any save (done or refused) the screens pull the package again. So do photo attachments (not a mutation) and, so that work assigned meanwhile still appears live (B-66), every `work_order.changed` event. The outbox and photo stores are built and tested here; the sync-engine task switches saving to the outbox with optimistic local apply, push, retry and the other pull triggers (start, reconnect, 5 minutes, SSE).
2. **Dependencies:** `idb` **8.0.4** (ISC, no dependencies; already in ARCHITECTURE §3.2) and, for tests only, `fake-indexeddb` **6.2.7** (Apache-2.0, no dependencies; 6.2.8 was ten days old), which gives Vitest's Node and jsdom environments an IndexedDB. Nothing of it reaches the browser build.
3. **When the store has nothing to show:** with no package stored for the signed-in user (first start offline), *My work* and the execute screen say "Your work isn't on this device yet. Connect to download it." A work order not in the package (not the user's, or no longer open) opens the full page `/work-orders/:id`, which decides as before. A package stored for another user counts as none (the wipe at logout and user switch is its own M11 task).

- **Layout:** one store per snapshot table plus `meta`, `outbox` and `photos` (ARCHITECTURE §10). The package is replaced in one transaction, so a reader never sees half of two packages; the outbox and photos are never touched by a pull. A queued photo is stored as its bytes (`ArrayBuffer`) and MIME type, not as a `Blob`, because WebKit (Safari and every iPhone browser) cannot store a `Blob` in IndexedDB; it is rebuilt as a `Blob` when read (found by the WebKit e2e run in CI, 2026-11-18). Rows come back in the server's order (work orders as pulled, most urgent first).
- **Reading:** `useWorkPackage()` first tries a pull, then reads the store; a failed pull (no network, or the server refusing) leaves the stored package in use. Pulls run one at a time, so an older answer is never stored after a newer one. The queries run with `networkMode: 'always'`, because TanStack Query would otherwise pause them while the browser reports itself offline.
- **What the screens read from the store:** the work order, its checklist with results, timeline, part movements, the asset's linked parts, the parts catalog (searched on the device: code or name contains the text, at most 20, as online), labor categories and failure codes (active ones; the package carries active lookups only), and the sites' time zones. Photo thumbnails still load from `/files/:id`, and the asset link opens the online asset page.
- **After completing:** finished work is not in the package (§10), so the execute screen keeps showing the completed work order with "Completed by <me>, <time>" (the server's answer) and the way back to *My work* (B-77), instead of leaving for the full page.
- **The outbox:** queue order (`seq`), one entry per `op_id`, an op and its photo stored and removed together, and the size and age figures behind the 200 MB / 24 h warnings of §10 (`outbox-rules.ts`, 100% covered).

### B-83 The sync engine, optimistic apply and photos offline — Proposed (2026-11-18; points 1–6 approved by the developer)

Implements the push, pull triggers, photo-first ordering and optimistic local apply of ARCHITECTURE §10 for M11 (`src/web/offline/engine.ts`, `overlay.ts`, `queue.ts`, `useQueueOp.ts`). Supersedes B-82 point 1 for saving: the execute screen now saves through the outbox. The six points below were put to the developer before coding and approved as written.

1. **Optimistic apply is a replay, not a write.** The stored snapshot stays exactly what the server sent. Every read replays the ops still pending in the outbox over it, in queue order (`overlay()`, pure, 100% covered). A pull may therefore replace the snapshot at any time without losing an unsynced change, and a pushed op simply stops being replayed. Local entries take the op id as their id and the op's time; their ids are listed in `pending_ids`.
2. **Checked on the device first.** Before an op is queued, `applyOp()` runs the server's shared rules on the local state — the state machine (`checkTransition()`), the completion rules (`checkCompletion()` with the package's settings), the negative-stock rule (`checkMovement()`), the execution permission and closed work — and the online route's payload schema. A refused change throws the server's error code and is not queued, as online; the server still decides at push time. While replaying, an op the local state refuses (e.g. a pull showed the work cancelled) is not shown; the push lets the server decide.
3. **Photos on the execute screen go through the outbox.** A photo is resized as before (B-49), then stored with its `attach_photo` op in one transaction and shown from the device with "Waiting to sync". At push time it is uploaded first (`PUT /files/:id`, safe to repeat, B-47); if that cannot be done now, only the ops before it are pushed, keeping the order. A photo refused for good (too large, wrong type, id taken, or missing on the device) marks its op rejected. The full work-order page keeps the online upload with progress (B-79).
4. **Rejected ops stay on the device.** A rejected op keeps its data and photo in the outbox, marked with the server's error and its current work order. It is neither pushed nor replayed again; the "Needs attention" task shows it for copy or discard.
5. **When and how it syncs.** One cycle at a time: push, then pull, so a pull never hides an op just pushed. Triggers: start (a user with `sync.use` signs in), a queued op, the browser coming back online, every 5 minutes, `work_order.changed` and `resync` events (B-66), and every settled mutation (e.g. returning a part online). A failed cycle — no network, a 5xx, a push the server stopped part-way — retries after 5 s, doubling to 5 minutes; success or coming back online resets the wait. `401` stops the engine until the next sign-in. A request made during a cycle runs one more cycle after it, also for a session started meanwhile.
6. **Still online:** returning parts (not an offline command in B-06), the full work-order page, and creating work requests (B-84). Reloading the app without a connection (the `/auth/me` check) is part of the logout and user-switch task, which touches authentication.

- **Saves do not wait for the network:** the execute screen's mutations, and the shared hold and completion dialogs when they send through the outbox, use TanStack Query `networkMode: 'always'`; otherwise they would pause while the browser is offline.
- **After completing** the execute screen shows "Completed by <me>, <time>" with the device's time (the server's time arrives with the next pull, on the full page).
- **Loading:** with nothing stored, *My work* and the execute screen wait for the engine's first cycle before saying that the work is not on this device yet.

### B-84 Creating work requests offline — Accepted: (c) (decided by the developer 2026-12-20)

B-06 lists "create work request" among the offline actions, and the server accepts `create_request` ops (B-81). The request form, however, needs the user's sites, the assets of a site and the active work categories (B-30, B-43), while the work package carries only the assets of the user's work orders (ARCHITECTURE §10). Options: (a) a technician can report offline only against the assets in their work package (or no asset), with the categories already in the package's lookups; (b) the package also carries every active asset of the user's sites (code and name only), which can be large; (c) requests stay online in release 1 and B-06 is amended. Until decided, requests are created online only. The product owner decides before M11 is accepted.

**Decided 2026-12-20: (c).** In release 1 a problem is reported online only (the in-app form, or the request portal); B-06 is amended. The server keeps accepting `create_request` ops (B-81), so a later version can add (a) without a server change; the app does not queue them. Listed in `docs/KNOWN_LIMITATIONS.md`; the technician quick start already says reporting needs a connection.

### B-85 Sync status, "Needs attention" and the outbox warnings — Proposed (2026-11-18; points 1–5 approved by the developer)

Implements the M11 UI task of ARCHITECTURE §10 (`src/web/features/sync/`, `src/web/offline/indicator.ts`, `op-summary.ts`, `useOutbox.ts`). The five points below were put to the developer before coding and approved as written.

1. **One indicator, one page.** A sync indicator next to the notification bell (sidebar on desktop, header on phones), only for users who may work offline (`sync.use`): "changes need attention" with their count, "offline" (with the waiting count), "saving", "changes waiting" with their count, or "everything saved", each as the link's accessible name. It opens `/sync`, which shows online or offline, how many changes wait, the next retry, the last successful sync in this session, *Sync now*, the warnings and *Needs attention*. Others are sent from `/sync` to `/`.
2. **A "Needs attention" entry** shows the work order (number and title), the change in words (`opSummary()`: "Note: …", "Labor: 30 min · Mechanical", "Status: Complete (…)", "Part used: 2 PCS SEAL-20", "Check the seal: Not OK", the photo itself), when it was made (the site's time zone), why it was refused (`rejectionReason()`: closed or cancelled, status no longer allows it, no longer allowed, no longer available, not enough stock, completion incomplete, not valid, photo too large or unreadable; otherwise the server's message), the work order's status on the server now, and a link to its full page. *Copy* puts the work order, the change and its time on the clipboard as text (a hint to select the text when the browser refuses); a photo has *Save photo* (a download from the device) instead.
3. **Warnings** (§10: more than 200 MB, or an op waiting more than 24 hours; and changes needing attention) are a banner on the Sync page and at the top of *My work* (with the way to the Sync page); the indicator takes the warning style.
4. **Unattached files** (B-48): decided (c), nothing is removed in release 1.
5. **Discard is local only.** After a confirmation, the op and its photo are removed from the device (`discardOp()`); the server is not told — it already refused the change and keeps its record of that (`sync_ops`, B-81). Discarding cannot be undone, as the confirmation says.

### B-86 Device hygiene: the wipe, a user switch and opening without a connection — Proposed (2026-11-18; points 1–4 approved by the developer)

Implements the device hygiene of ARCHITECTURE §10 and the offline start of §9 for M11 (`src/web/session.tsx`, `src/web/offline/device.ts`, `device-rules.ts`, `src/web/lib/pending-logout.ts`, `src/web/features/sync/DeviceDialogs.tsx`). The four points below were put to the developer before coding and approved as written.

**Found while planning:** with changes left unsent, a colleague signing in on the same device would have had the sync engine push the first technician's changes with the colleague's session, recording them under the wrong name. Closed three ways: the device check below runs before the engine starts; the engine sends the outbox only when the stored package belongs to the session's user (`mayPushFor()`); and every push names its user (`user_id`, an addition to B-81's push body), which the server compares with the session — another user's session gets `403 FORBIDDEN` (`details.reason = user_changed`), nothing is recorded, and the engine stops. The last one also covers a colleague signing in from another tab while the first technician's page is still open.

1. **Signing out with unsent changes** opens a confirmation: how many changes wait and how many need attention, that signing out removes them from the device for good, *Sync now* (when online; the counts follow), *Cancel* and *Remove and sign out*. With nothing unsent, signing out works as before, plus the wipe.
2. **The wipe** deletes the whole IndexedDB database `manqi`: work package, outbox and photos. Other tabs close their connection when asked, so they do not block it. The remembered labor category (`localStorage`) stays: a device preference, not personal data. Push is dropped at sign-out as before (B-68).
3. **Another user on the device.** When a session starts, before the engine: the store's own user, or an empty store → kept; another user's package with nothing unsent → wiped silently; another user's unsent changes → a blocking screen naming their owner and count, with *Remove them and continue* or *Sign out* (which keeps them, so their owner can sign in and send them). Unsent changes of an unknown owner are treated the same.
4. **Opening without a connection.** When `/auth/me` gets no answer (a network error, not an HTTP error answer such as a proxy's), and the device holds a work package of a user who may work offline, pulled within the last 14 days (the longest session, ARCHITECTURE §9), the app opens as that user in offline mode: *My work*, the execute screen and the Sync page work from the store; online screens show their load errors; no live events. When the browser comes back online, `/auth/me` is asked again: the same user continues online (the device check runs), a `401` leads to the sign-in page with the device's data kept for that user, another user goes through point 3. After an explicit sign-out nothing is stored, so the app cannot open offline.

- **Sign-out without a connection:** the device is wiped at once; the server session (an `HttpOnly` cookie the page cannot remove) is ended at the next start or right before the next sign-in on this browser, remembered in `localStorage` (`manqi.logout_pending`). A successful sign-in clears it.
- **Pure rules** (`device-rules.ts`, 100% covered): `deviceDecision()`, `mayPushFor()`, `offlineStartAllowed()`.

### B-87 IoT ingestion contract details — Proposed (2026-11-20; points 1–12 approved by the developer)

Settles what B-07 and ARCHITECTURE §11 left open, for the M12 contract [contracts/iot.md](contracts/iot.md), which is normative. The points below were put to the developer before writing and approved as written.

1. **Partial acceptance (REST).** Valid readings are stored and invalid ones reported one by one: `200 { accepted, duplicates, rejected: [{ index, asset, sensor, at, code, message }] }`, also when nothing was accepted. Only a malformed request is refused as a whole: `400 VALIDATION_FAILED` (wrong shape, unknown fields, more than 500 readings), `413` (> 256 KB), `415`, `401 UNAUTHENTICATED`, `429 RATE_LIMITED` with `Retry-After`.
2. **Reading rejection codes** (not API error codes): `ASSET_UNKNOWN`, `SENSOR_UNKNOWN`, `VALUE_INVALID`, `AT_INVALID`, `AT_IN_FUTURE`, `AT_TOO_OLD`, and for MQTT `TOPIC_INVALID`, `PAYLOAD_INVALID`, `RATE_LIMITED`. An archived asset, or one outside the key's sites, is `ASSET_UNKNOWN`, so a key cannot probe other sites.
3. **Identifiers.** Asset codes are upper-cased (B-31); sensor keys are lower-cased, `[a-z0-9][a-z0-9_-]{0,31}`, safe as MQTT topic levels.
4. **Values** are finite JSON numbers only (no numeric strings, booleans or `null`); gauges and counters are validated alike. Counter-specific rules belong to M13.
5. **Duplicates:** the first value stored for a sensor at an instant wins, within one request too. Instants are kept to the millisecond; readings without `at` in one request or message share the receipt time. `at` needs an offset or `Z`.
6. **Settings:** "too old" = older than `iot.raw_retention_days` (default 90); the per-key rate is `iot.ingest_rate_per_s` (default 10), REST and MQTT together.
7. **Error report per API key:** in memory, the last 50 rejections and counters since start, shown to admins with the key; one more report for the external broker. No payloads or values. Lost at restart (A-02).
8. **MQTT connection:** MQTT 3.1.1, QoS 0 or 1; username = key prefix, password = whole key; a wrong pair is refused at `CONNECT` (return code 5); packets up to 256 KB.
9. **MQTT permissions (embedded broker):** publish only, no subscribe; the retain flag is ignored. A publish outside `<prefix>/` disconnects the client; a publish under the prefix for an unknown or foreign asset is dropped and reported, without disconnecting (no reconnect storms).
10. **MQTT rate:** messages count against the key's rate with its REST requests; excess messages are dropped and reported.
11. **External broker:** there is no API key, so no site scope: anything on `<prefix>/#` is accepted for any configured asset. The broker's own authentication and ACLs are the only control (operator's responsibility, IOT-03); the contract says so.
12. **No audit:** readings write no `audit_events` and send no real-time events (B-66).

Smaller details written into the contract: on the `<prefix>/<ASSET-CODE>` topic the JSON object may omit `asset`, and if present it must name the topic's asset; plain MQTT payloads are decimal numbers in text.

### B-88 Telemetry tables — Proposed (2026-11-20; points 1–2 decided by the developer)

Migration `0019_telemetry` (ARCHITECTURE §7, §11). Points 1 and 2 were put to the developer; the rest follows ARCHITECTURE §6 and the contract (B-87).

1. **Unit is free text** (`sensors.unit`, 1–16 characters, no surrounding spaces, e.g. `bar`, `°C`, `mm/s`), not a `unit` lookup: lookup codes cannot hold `°C`, and sensor units would otherwise appear in the parts' unit picker.
2. **No sensor name.** A sensor is shown by its key; a name can be added later with a migration.
3. **Sensors carry `site_id`** with a composite foreign key `(asset_id, site_id)` → assets, like other site-owned tables, so lists and ingest filter by site directly. An asset's site is fixed (B-33).
4. **A sensor key is unique per asset, archived sensors included.** Readings keep their meaning; an archived sensor is restored rather than created again. Sensors are archived, never deleted.
5. **Readings are three columns** (`sensor_id`, `at`, `value`), primary key `(sensor_id, at)`, no id: it is the largest table. Values must be finite (a `CHECK`, since `double precision` accepts NaN and infinities). Time is kept to the millisecond by the application (B-87).
6. **One BRIN index on `readings.at`** serves the rollup job (recent hours, all sensors) and the retention job (old rows, all sensors). BRIN is built into PostgreSQL (not an extension) and costs almost nothing on insert; readings arrive roughly in time order. Reads per sensor use the primary key.
7. **Rollups** have `period` = `hour`/`day` and `bucket_at` = the instant the bucket starts; primary key `(sensor_id, period, bucket_at)`, recomputed with `ON CONFLICT DO UPDATE`. Whether daily buckets follow UTC days or the site's days is decided with the `telemetry.rollup` job; the columns hold either.

### B-89 Sensor configuration and CSV import — Proposed (2026-11-20; points 1–10 approved by the developer)

Implements the M12 sensor configuration task (`src/server/modules/sensors`, `src/web/features/sensors`) on the tables of B-88. The ten points below were put to the developer before coding and approved as written.

1. **The key never changes.** Devices and MQTT topics name it. To rename, archive the sensor and add a new one; the key stays reserved on the asset (B-88).
2. **Unit and kind are fixed once the sensor has readings or rollups** (`409 SENSOR_HAS_READINGS`): the stored history is in them. Before the first reading they can be corrected. The change locks the sensor row (`FOR UPDATE`), which makes a concurrent reading insert wait for it.
3. **An archived asset takes no new sensors** (`409 ASSET_ARCHIVED`). Its existing sensors stay; ingestion refuses its readings (`ASSET_UNKNOWN`, B-87).
4. **Archiving a sensor** makes ingestion refuse it (`SENSOR_UNKNOWN`); readings and rollups are kept, and restoring accepts readings again. Archiving is never refused; it resets the sensor's rules (B-97).
5. **Formats:** keys are lower-cased and units trimmed by the API (B-87, B-88). A key used on the asset, archived sensors included, is `409 CODE_TAKEN`.
6. **CSV** `asset, sensor_key, unit, kind` (`POST /sensors/import`), keyed by asset code + sensor key. Admins import for any site, Managers only for assets of their own sites (others are row errors, as B-37 and B-65). An unknown or archived asset, and a unit or kind change on a sensor with readings, are row errors. Archived sensors are updated and stay archived (B-26). Audit `sensor.create`/`sensor.update` with `via: 'import'`.
7. **The panel shows the latest value** (`last_value`, `last_at`) now; the charts are the later sensor panel task.
8. **Lists** are ordered by asset code, then key. `GET /sensors` leaves out archived sensors and the sensors of archived assets unless `include_archived`.
9. **Who:** `sensors.view` (staff of the site: the panel and the export) and `sensors.manage` (its Admins and Managers: add, change, archive, restore, import). Requesters see no sensors. Another site's sensor or asset is `404`.
10. **No sensor page.** Sensors are managed on their asset's page (*Sensors* panel); the Assets page has a *Sensors* row with *Import CSV* and *Export CSV/JSON*.

- **API:** `GET /assets/:id/sensors` (`include_archived`), `POST /assets/:id/sensors` (`op_id`, `sensor_key`, `unit`, `kind`; `201`), `PATCH /sensors/:id` (`version`, `unit`, `kind`), `POST /sensors/:id/archive|restore` (repeatable, audited once), `GET /sensors` (`q` over asset code and key, `site_id`, `include_archived`, paging, `?format=csv|json`). Each sensor carries `asset_code` and `has_readings`.
- **Audit and live events:** `sensor.create`, `sensor.update` (changed fields), `sensor.archive`, `sensor.restore`, with the site; the new live entity `sensor` (`sensor.changed`, visible with `sensors.view`) refreshes sensor screens.

### B-90 REST ingestion in practice — Proposed (2026-11-20; points 1–10 approved by the developer)

Implements the M12 REST ingest task on the contract of B-87 ([contracts/iot.md](contracts/iot.md)): `src/shared/domain/ingest.ts` (pure rules), `src/server/ingest/` (the shared `ingest()` and the in-memory runtime), `src/server/modules/ingest/routes.ts`, the report route and dialog on the API keys page. The ten points below were put to the developer before coding and approved as written.

1. **Out of order** = at or before the sensor's latest stored reading. Such readings are stored but do not move `last_value`/`last_at`; within one request the newest reading per sensor becomes the latest (`latestInOrder()`). M13 rules see only in-order readings.
2. **Own rate limiter, not `@fastify/rate-limit`**, because MQTT shares the budget per key: one-second windows per key in memory (A-02), no dependency. Only requests with a valid key count — refused ones (400, 413, 415) included. Over the limit: `429 RATE_LIMITED`, `Retry-After: 1`.
3. **No limit on unauthenticated attempts:** key secrets are 256-bit, and a request without a valid key is refused before its body is read.
4. **Settings** `iot.raw_retention_days` (90) and `iot.ingest_rate_per_s` (10) are `DEFAULT_IOT_SETTINGS` until settings are read from `settings` (as the other settings today).
5. **A session cookie is refused with `403`** (contract §2.1), even with an allowed Origin and a valid key: a browser never ingests.
6. **Order of checks:** session cookie (403) → key (401) → rate (429) → body (415, 413, 400 `BAD_REQUEST`) → shape (400 `VALIDATION_FAILED`) → readings.
7. **Error report** (`GET /api/v1/api-keys/:id/ingest-report`, Admins, revoked keys too; unknown key `404`): `since` (first counted event since start, null before), `accepted`, `duplicates`, `rejected` by code, `rate_limited`, and the last 50 rejections newest first (time, channel, code, asset, sensor, `at`, topic). Never values. The *Ingest report* dialog on the API keys page shows it with *Refresh*.
8. **One statement per request:** `INSERT … SELECT FROM unnest(…) ON CONFLICT DO NOTHING RETURNING`, then one guarded update of the latest value per sensor (`WHERE last_at IS NULL OR last_at < $at`), in one transaction. Rows are sorted by sensor and time so concurrent calls lock in the same order.
9. **Logging:** one `info` line per request with the key's prefix and the three counts; the `Authorization` header is redacted.
10. **No audit and no live events** for readings (B-66). The sensor panel shows a new latest value on its next load.

- **Asset scope:** an archived asset, or one outside the key's sites, is `ASSET_UNKNOWN`; an archived or unconfigured sensor is `SENSOR_UNKNOWN`. A set with a bad asset or instant is reported once (`sensor: null`) and its readings are not listed one by one.
- **Access test:** `POST /ingest` is a route for no role: signed out without a key it answers 401, and any session gets 403.

### B-91 MQTT ingestion in practice — Proposed (2026-11-20; points 1–10 approved by the developer)

Implements the M12 MQTT task on the contract of B-87 (§3): `src/shared/domain/mqtt.ts` (pure topic and payload parsing), `src/server/mqtt/` (`messages.ts` → the shared `ingest()`, `broker.ts` = embedded Aedes, `external.ts` = client of an external broker, `packet-size.ts`), started by `main.ts`. Adds `aedes` 1.2.0 and `mqtt` 5.16.1 (both in ARCHITECTURE §3.1); all 52 packages of their dependency trees are MIT, ISC, BSD-3-Clause or 0BSD (checked 2026-11-20). The ten points below were put to the developer before coding and approved as written.

1. **TLS only when certificates are set.** With `MANQI_TLS_CERT_FILE`/`MANQI_TLS_KEY_FILE`, the embedded broker listens with TLS on `MANQI_MQTTS_PORT` (new, default 8883) and the plain port is not opened: API keys are MQTT passwords. Without certificates it listens in plain on `MANQI_MQTT_PORT` (1883).
2. **Stored before acknowledged.** Each message goes through `ingest()` before its `PUBACK` (Aedes `authorizePublish`; mqtt.js `handleMessage`). A database error disconnects the client (embedded) or drops the connection (external), so the message is delivered again.
3. **Dropping keeps the connection:** unknown or foreign assets, bad topics or payloads and messages over the rate are dropped and written to the error report (channel `mqtt`, with the topic). Only a topic outside `<prefix>/` disconnects (embedded), as does a key that is no longer valid: **the key is re-checked for every message**, so revoking a key or archiving its sites stops a connected device at once.
4. **QoS 2** is processed like QoS 1; devices are asked to use QoS 0 or 1 (contract).
5. **External session:** client id `manqi`, `clean: false`, QoS 1 subscription to `<prefix>/#`, automatic reconnect every 5 s; the broker keeps QoS 1 messages while ManQI restarts.
6. **External mode** has no rate limit and no site scope (contract §3.3); its report is kept under `external`. A message on `<prefix>` itself is `TOPIC_INVALID`.
7. **Readiness:** `/health/ready` gains `mqtt`: ok while the embedded broker listens or the external client is connected, error otherwise (also before MQTT has started); always ok when `MANQI_MQTT_MODE=off`. No details are shown publicly.
8. **Logging:** sign-ins (key prefix and client id), refused sign-ins (client id and user name, which is only the prefix), disconnects and storage errors. Never payloads, passwords or the external broker's credentials (the URL is logged without them).
9. **No MQTT over WebSocket** on the embedded broker in release 1. External brokers can be reached over `ws://`/`wss://`.
10. **The admin page's MQTT status** stays with M14.

- **Subscriptions** are refused (SUBACK 0x80) and nothing is forwarded: the embedded broker is for ingestion only. The retain flag is cleared; will messages of departed clients are refused.
- **Packet limit:** Aedes has no packet-size option, so `createPacketSizeGuard()` reads the MQTT fixed headers of the bytes Aedes reads and closes the connection as soon as a packet announces more than 256 KB (+ 1 KB for topic and ids), before its body is buffered.
- **Docker Compose** now runs the embedded broker by default and publishes port 1883 (`MANQI_MQTT_HOST_PORT`).

### B-92 Telemetry rollups and retention — Proposed (2026-11-20; points 1–5 approved by the developer)

Implements the M12 jobs task (`src/server/jobs/telemetry.ts`, migration `0020_rollup_pending`, a change to `ingest()`), settling the daily-bucket question B-88 left open. The five points below were put to the developer before coding and approved as written.

1. **Pending rollups per sensor.** Recomputing only the current and previous hour and day (as ARCHITECTURE §12 first said) would never roll up a backlog that a gateway sends late. Instead `sensors.rollup_from` marks the earliest instant whose rollups are stale: `ingest()` lowers it to the earliest reading it stored (`least(coalesce(rollup_from, $at), $at)`, in the update it already makes for the latest value), and `telemetry.rollup` (every 5 minutes) recomputes each marked sensor from there to now in one transaction with the sensor row locked, then clears the mark. The lock makes a concurrent `ingest()` for that sensor wait, so nothing it stores is missed. A failing sensor is logged, stays marked and does not stop the others; the run then ends `failed`.
2. **UTC hours and UTC days; days are built from the 24 hourly rows.** Hours are UTC either way (zones such as +05:30 have no whole local hours); rollups serve trend charts, where a day boundary a few hours off changes nothing visible, and building days from hours reads at most 24 rows per day instead of up to 1,440 readings. Charts still label times in the site's zone. Site-local days would be a later change if daily figures must match local calendar days.
3. **Retention keeps a 2-day margin** (`RETENTION_MARGIN_DAYS`, `retentionCutoff()`): raw readings older than `iot.raw_retention_days` + 2 days are deleted, while ingestion refuses anything older than `iot.raw_retention_days`. A late reading near the edge therefore finds its whole hour and day stored, and recomputing a bucket never shrinks it. Readings that a still-pending rollup needs (`rollup_from <= at`) are not deleted.
4. **No new settings:** 10,000 rows per delete statement (each its own short statement through the BRIN index on `at`, until one deletes fewer), rollup every 5 minutes, retention daily.
5. **No audit and no live events** for rollups or deletions: derived and expired measurements, not business changes. The jobs log counts only.

### B-93 Sensor history on the asset page — Proposed (2026-11-20; points 1–8 approved by the developer)

Implements the M12 sensor panel task (`GET /api/v1/sensors/:id/readings`, `src/shared/domain/telemetry.ts`, `src/web/features/sensors/SeriesChart.tsx`). The eight points below were put to the developer before coding and approved as written.

1. **`recharts` 3.11.0** (ARCHITECTURE §3.2) draws the charts. Its tree (44 packages with peers, incl. Redux Toolkit, Immer and `victory-vendor`, "MIT AND ISC AND BSD-3-Clause") is all on the allowed list (checked 2026-11-20). The chart is loaded lazily (`React.lazy`): its chunk (about 120 KB gzipped) is fetched only when a sensor with history is shown, so the PWA's first load is unchanged (B-12). The service worker still caches it with the other built files after the first load (B-76).
2. **One point shape for every range:** `{ at, min, max, avg, count }`. 24 h groups the raw readings per minute (`date_bin`), so at the advised one reading per minute it is the raw data and faster senders are capped at 1,440 points.
3. **7 d and 90 d read the rollups** (B-92) and so trail the rollup job by up to 5 minutes; the 24 h view is always current.
4. **Windows** (`seriesWindow()`): 24 h = the last 24 hours; 7 d = the last 168 UTC hours including the current one; 90 d = the last 90 UTC days including today. The chart's time axis always spans the whole window (also where there is no data), with 7 evenly spaced labels in the site's time zone.
5. **Refresh:** the sensor list (latest values) and the charts refetch every 60 seconds while the asset page is open; readings send no live events (B-90).
6. **Archived sensors** show their history too (with *Show archived*).
7. **No export of readings** in this task (B-10 covers list views).
8. **Empty periods** say "No readings in this period." instead of drawing an empty chart.

- **Screen:** one *Period* switch (24 hours / 7 days / 90 days, `aria-pressed`) for all charts of the panel. Per sensor, the average as a line and the min–max range as a band; the chart is decorative for screen readers (`aria-hidden`), and the caption under it says the same in words: "Last 7 days: min 50.5 °C, average 60.08 °C, max 69.5 °C (1,005 readings)." (B-13; the average weighted by counts, 4 significant digits).
- **Access:** `sensors.view` with the sensor's site (others `404`); requesters `403`.
- Checked in a browser against a throwaway database with a week of readings (2026-11-20): all three ranges render; the axis labels and the average's rounding were corrected after that look.

### B-94 Rules and alerts tables — Proposed (2026-12-18; points 1–4 decided by the developer)

Migration `0021_rules` (ARCHITECTURE §7, §11; PRD IOT-04–06, PM-01; B-08). Points 1–4 were put to the developer before coding and approved as recommended; the rest follows ARCHITECTURE §6 and §11.

1. **A rule has a required `name`** (1–200 characters, no surrounding spaces), shown in the alert log, notifications and as the title of rule-generated work.
2. **Provenance in the same migration:** `work_orders.alert_id` (unique, same site — composite foreign key) is the alert that created the WO; the rule and the triggering reading come from that alert. `alerts.wo_id` (same site) is the WO the alert created, or the open WO of the same rule it added an event to (B-08).
3. **No new work-order kind** (closes the B-38 question): a rule without a PM template creates `corrective` work, a rule with one creates `preventive` work (condition-based PM, PM-01). Rule-generated work has `created_by` null and never a PM schedule (`work_orders_alert_check`); it does not set `pm_template_id`, which stays a PM-schedule column (B-55): the template's content is copied into the WO.
4. **A rule's sensor is fixed at creation**, like a sensor's asset, so alerts need no copy of the sensor. Threshold, operator, duration, hysteresis, action and the active flag stay editable.
5. **Condition:** `operator` ∈ `>`, `>=`, `<`, `<=`; `threshold` and `hysteresis` finite, `hysteresis` ≥ 0 (default 0); `duration_s` 0–604,800 (7 days, a technical limit; default 0 = immediate).
6. **Action:** `alert` or `alert_wo`; `wo_priority` exactly for `alert_wo`; `pm_template_id` optional and only with `alert_wo`.
7. **Evaluation state on the rule:** `state` = normal/pending/firing (default normal), `pending_since` set exactly when pending, `evaluated_at` = the instant of the last reading the rule evaluated (set whenever the state is not normal). A reading at or before `evaluated_at` is out of order and does not drive the rule. The rule keeps its own mark instead of reusing `sensors.last_at`, so a rule created later, or a retried batch, evaluates correctly.
8. **Alerts:** one per firing episode, enforced by a partial unique index on `rule_id` where `cleared_at` is null. `fired_at` and `value` copy the reading that entered `firing` (raw readings are deleted by retention; alerts are kept). `cleared_at` is the instant of the reading that returned the rule to normal (≥ `fired_at`). `acknowledged_at` and `acknowledged_by` are both set or neither. Alerts are never deleted.
9. **Indexes:** live rules per sensor (`rules_sensor_idx`, for evaluation on ingest), the alert log per site (`site_id, fired_at, id`), unacknowledged alerts per site (partial, for the dashboard widget). `sensors` gains the unique `(id, site_id)` target for the rules' same-site key.

Not decided here: what editing or deactivating a rule does to its state and open alert (M13 rules task), and the rule-configuration API and screen (IOT-04).

### B-95 Rule evaluation in detail — Proposed (2026-12-18)

`src/shared/domain/rules.ts` (`stepRule()`, `evaluateRule()`, `conditionMet()`) implements ARCHITECTURE §11. These points settle what §11 leaves implicit; the table-driven tests in `rules.test.ts` hold one case each.

1. **Immediate rules** (`duration_s` = 0) go from `normal` to `firing` on the first reading meeting the condition (the pending stretch starts and ends on that reading).
2. **Duration** is measured between readings: the rule fires at the first reading still meeting the condition with `at − pending_since ≥ duration_s` (equal counts). A gap without readings does not end a pending stretch; only a reading not meeting the condition does. Stale-sensor alerts stay *Later* (B-08).
3. **Hysteresis applies only to clearing a firing rule**, never while pending. The clearing bound is the threshold moved back by the hysteresis, with the rule's own operator: `>` clears at or below threshold − hysteresis, `>=` below it, `<` at or above threshold + hysteresis, `<=` above it. With hysteresis 0 this is exactly "the condition no longer holds".
4. **Out of order:** a reading at or before the rule's `evaluated_at` is ignored and changes nothing (B-94). A batch is evaluated in time order, whatever order it arrives in; a second reading at the same instant is ignored.
5. **Transitions:** entering `firing` is one `fired` transition (one alert); returning to `normal` from `firing` is one `cleared` transition. A batch may hold several episodes (fired, cleared, fired), and the caller handles them in order.

### B-96 Rule evaluation on ingest — Proposed (2026-12-18; points 1–4 decided by the developer)

Implements the M13 evaluation task (`src/server/rules/evaluate.ts`, called by `ingest()`; `GET /api/v1/work-orders/:id/alerts` in `src/server/modules/workorders/alerts.ts`). Points 1–4 were put to the developer before coding and approved as recommended.

1. **A repeat firing while the rule's WO is open is recorded on the alert, not as a `wo_events` row.** The new alert's `wo_id` points to the open WO; `GET /work-orders/:id/alerts` lists every alert linked to a WO, oldest first, the one that created it marked `is_origin`. Timeline entries need a user (`wo_events.user_id`), and part movements set the precedent of a related table the WO page reads (B-61).
2. **Rule-generated work:** with a PM template, `preventive` work titled with the template's name, with its description, estimate and checklist (condition-based PM, PM-01); otherwise `corrective` work titled with the rule's name and an empty description. Priority from the rule; no assignee or category, and no dates except for template work, which is due and planned for the site's today (B-99); `created_by` null; `alert_id` = the alert that created it. The provenance text ("9.1 mm/s > 8.5 at …") is not written into the WO: the UI builds it from the linked alert in the reader's language.
3. **Decommissioned assets** still raise alerts but get no work order (as PM, B-57). Archived assets take no readings at all (contracts/iot.md).
4. **Rule configuration** (API and screen, IOT-04) is its own M13 task, which also settles what editing or deactivating a rule does to its state and open alert.

- **What drives rules:** the readings a call stores that are newer than the sensor's `last_at` before the call (in-order, contracts/iot.md §1.4). Duplicates are not stored, so a retried request changes nothing. Each rule further ignores readings at or before its `evaluated_at` (B-95), so a rule created after readings were stored starts with the next in-order reading.
- **Which rules:** active, unarchived rules of those sensors, locked `FOR UPDATE` in id order in the ingest transaction (after the sensor rows), so readings, rule state, alerts and work orders commit or roll back together and concurrent calls for a sensor are serialized. A database error fails the whole call (REST `500`, MQTT not acknowledged), as before.
- **Rule state** is bookkeeping: `state`, `pending_since`, `evaluated_at` are written without a `version` bump, `updated_at` change or audit event, so evaluation never conflicts with an edit.
- **"Open" WO of a rule** = a WO created by one of its alerts in status open, in progress or on hold (`PM_BLOCKING_STATUSES`, the same as PM). Completed, verified and cancelled work does not block a new WO.
- **Audit (actor: system):** `alert.fire` (rule, sensor, instant, value, `wo_id`, `wo_created`), `alert.clear` (rule, instant, value) and `work_order.create` (with `rule_id`, `alert_id`, `pm_template_id`, `checklist_steps`). A Critical rule WO sends the existing escalation notification to the site's managers (B-11, B-70); the "alert fired" notification and live events for alerts are in B-98.
- **`GET /api/v1/work-orders/:id/alerts`:** `work_orders.view` with the WO's site (others `404`). Each entry: alert id, rule id and name, sensor id, key and unit, the rule's current operator and threshold, `fired_at`, `value`, `cleared_at`, `acknowledged_at`, `is_origin`.

### B-97 Rule configuration — Proposed (2026-12-18; points 1–4 decided by the developer)

Implements the M13 rule-configuration task (PRD IOT-04; `src/server/modules/rules`, `src/server/rules/reset.ts`, `src/web/features/sensors/SensorRules.tsx`) on the tables of B-94. Points 1–4 were put to the developer before coding and approved as recommended.

1. **Edits and the rule's state.** A changed condition (operator, threshold, duration or hysteresis), deactivating or archiving puts the rule back to `normal` and clears its open alert at the time of the change (`resetRuleState()`, `resetClearedAt()`: never before the alert's `fired_at`, which may be up to 5 minutes ahead of the clock, B-07). The episode was judged by the old condition or is no longer watched. The rule keeps its `evaluated_at` mark, so only readings after it drive it again: readings received while it was inactive or archived never count. Name, action, priority and template changes keep the state. A rule that still matches after a reset fires a new alert with the next reading; its WO deduplication (B-96) links it to the rule's open WO.
2. **Archiving a sensor resets its rules** in the same way (reason `sensor_archived`) and leaves them active, so they work again after the sensor is restored. Otherwise an archived sensor's alert would stay open forever: its readings are refused. The rules are locked after the sensor, in id order, as ingestion locks them.
3. **Rules live on the asset page,** under each sensor in the *Sensors* panel; there is no rules page (as sensors, B-89). The alert log (next task) links to rules.
4. **No CSV import or export of rules** for now: B-10 covers list views, and there is no rules list.

- **Who:** PRD §13 groups "Sensors and rules": staff of the site read rules (`sensors.view`), its Admins and Managers change them (`sensors.manage`). Another site's rule, sensor or asset is `404`; requesters `403`.
- **API:** `GET /assets/:id/rules` (`include_archived`; by sensor key, name, id), `POST /sensors/:id/rules` (`op_id`; `201`; a retry returns the first rule), `PATCH /rules/:id` (`version`, any field but the sensor, which is fixed, B-94), `POST /rules/:id/archive|restore` (repeatable, audited once). Each rule carries its asset id, sensor key and unit, and its template's name.
- **Validation:** zod checks each field (name 1–200 characters, finite numbers, duration 0–604,800 s, hysteresis ≥ 0). The service checks the merged rule with `actionConfigIssue()` (a priority exactly for `alert_wo`, a template only with it) and a newly chosen template must be active (as PM schedules, B-56); a template archived later may stay on the rule. An archived sensor takes no new rules (`409 SENSOR_ARCHIVED`), nor a sensor of an archived asset (`409 ASSET_ARCHIVED`). Creating locks the sensor row `FOR SHARE`, so a concurrent sensor archive waits and then resets the new rule too.
- **Concurrency:** edits lock the rule row `FOR UPDATE`, the lock ingestion takes, so an edit and an evaluation never interleave; `version` guards against lost updates (`409 VERSION_CONFLICT`).
- **Audit and live events:** `rule.create`, `rule.update` (changed fields and `reset`), `rule.archive`, `rule.restore`; a reset writes `alert.clear` with `reason` (`rule_changed`, `rule_deactivated`, `rule_archived`, `sensor_archived`; evaluation's clears say `reading`). The new live entity `rule` (`rule.changed`, `sensors.view`) refreshes rule screens; `sensor.changed` refreshes them too, because archiving a sensor resets its rules.
- **Screen:** per sensor, *Rules on <key>*: each rule's name, condition ("> 8.5 mm/s for 300 s"), action ("Alert and High work order from Bearing service") and state badge (Normal / Pending / Firing; *Inactive* or *Archived* instead when so), refreshed every minute. Admins and Managers get *Add rule*, *Edit*, *Deactivate / Activate* and *Archive / Restore*; the edit dialog says that condition changes and deactivation reset the rule. Technicians see the rules without controls, and nothing for a sensor without rules. Duration is entered in seconds.

### B-98 Alert log, acknowledging and alert notifications — Proposed (2026-12-18; points 1–4 decided by the developer)

Implements the M13 alert-log task (PRD IOT-06; B-11, B-72; `src/server/modules/alerts`, `src/web/features/alerts`). Points 1–4 were put to the developer before coding and approved as recommended.

1. **Acknowledging is independent of clearing.** An alert can be acknowledged while still firing or after it cleared; it records who has seen it (`acknowledged_at`, `acknowledged_by`) and never changes the rule's state, the alert's clearing or its work order. There is no un-acknowledge and no bulk acknowledge in release 1.
2. **Who:** staff of the site read the alert log (`sensors.view`, the PRD §13 "Sensors and rules" row) and acknowledge (`alerts.acknowledge`, PRD §13); requesters have neither, and the *Alerts* menu item is hidden from them. Another site's alert is `404`.
3. **"Alert fired" notifications** (B-11): every firing (each episode) notifies the site's enabled Managers and, when the alert joins an open rule work order that has an assignee, that assignee (`alertFiredRecipients()` in `shared/domain/notifications.ts`); a newly created rule WO has no assignee yet. Clearing notifies nobody. Params `asset` (code) and `rule` (name), urgent push like Critical WOs (B-68); notifications open the alert log. A Critical rule WO still sends its own `wo_critical` notification (B-96).
4. **Acknowledge only in the alert log.** The dashboard card and the work order's *Alerts* section link to it but have no button: one place to act.

- **API:** `GET /api/v1/alerts?view=unacknowledged|active|all&site_id=&asset_id=` (default `unacknowledged`; `active` = not yet cleared), newest first (`fired_at`, then id), paged (`limit` ≤ 200), and `?format=csv|json` (B-10; CSV columns `site, asset, sensor, rule, value, unit, fired_at, cleared_at, acknowledged_at, acknowledged_by, work_order`, instants in UTC ISO 8601). Each row carries site code, asset code and name, rule name and current condition, sensor key and unit, value, the times, who acknowledged, and the linked WO's number.
- **`POST /api/v1/alerts/:id/acknowledge`:** locks the alert; the first acknowledgement wins and writes `alert.acknowledge` (actor: the user; details: `rule_id`); repeating it answers the alert unchanged and writes nothing, so it needs no `op_id`.
- **Live events:** the new live entity `alert` (`alert.changed`, `sensors.view`) is sent by every alert audit event (fire, clear, acknowledge); browsers refresh the alert log, the dashboard, rule state badges (a firing changes the rule's state without a rule event, B-96) and work-order pages.
- **Dashboard** (B-72): the alerts card shows *Not acknowledged* and *Still active* counts and the 10 newest unacknowledged alerts (asset, rule, value, time, *Active* when not cleared), limited to the user's sites or the chosen site.
- **Screens:** `/alerts`: *Not acknowledged* (default) / *Active* / *All*, a site filter when the user has more than one active site (both kept in the URL), CSV and JSON export, *Load more* by 50, times in each alert's site time zone, an *Acknowledge* button per unacknowledged row. The work-order page lists the WO's alerts (`GET /work-orders/:id/alerts`, B-96): the one that created it and later firings, with clearing and acknowledgement state.

### B-99 Meter-based and condition-based PM — Proposed (2026-12-18; points 1–5 decided by the developer)

Implements the last M13 task (PRD PM-01 meter and condition, PM-02; migration `0022_meter_pm`; `meterGeneration()` in `shared/domain/pm.ts`; `src/server/jobs/pm-generate.ts`; `POST /sensors/:id/readings`). Points 1–5 were put to the developer before coding and approved as recommended.

1. **Fixed or floating, as calendar PM.** *Fixed*: due at the first due reading plus whole intervals (1,500, 2,000, 2,500 h…). *Floating*: due one interval after the meter reading when the previous work order was completed or cancelled: the latest stored reading at or before the close, or the work's own due reading when there is none.
2. **No lead time for meter PM.** Work is generated once the sensor's latest reading reaches the due reading, due and planned for the site's today, so it shows on the calendar and counts in PM compliance (B-60). When the meter has passed several due readings, only the latest is generated; the others are recorded as `skipped` (at most 100 listed, `skipped_count` all), as calendar PM does (B-58). Planning ahead from a usage rate is a *Later* feature.
3. **Meter readings by hand.** Staff of the site, technicians included, enter the value a counter shows (new permission `meters.record`, `STAFF_SITE`); online only for now (not in the offline technician app). Counters only (`409 SENSOR_NOT_COUNTER`); a value lower than the meter's latest reading is refused as a likely typo (`409 METER_DECREASED`, details `latest`), while device readings are never policed this way. The reading goes through the same ingest path as device readings (B-86, B-96: latest value, rules), in the same transaction as its `sensor.reading` audit event (actor: the user; `sensor_key`, `value`, `at`). The client sends the instant it opened the dialog, so a retry hits the stored reading and changes nothing.
4. **A counter that goes down** (meter replaced or reset) changes nothing by itself: the schedule waits. A manager edits its next due reading; the dialog shows the meter's current value.
5. **Condition-based PM** is a rule with the `alert_wo` action and a PM template (B-94, B-96). Its work orders are now due and planned for the site's today, like meter PM, so they appear on the calendar and in PM compliance (this changes B-96, which gave them no dates). The asset's PM panel lists these rules read-only under *Condition-based PM*; they are managed in the Sensors panel.

- **Columns** (`0022_meter_pm`): `pm_schedules.trigger_type` allows `meter`, with `sensor_id`, `meter_interval` (> 0) and `next_due_value`, all `numeric(14,3)`. The calendar columns become nullable; `pm_schedules_trigger_columns_check` requires each trigger to have exactly its own columns, and meter schedules `lead_days = 0`. `pm_schedules_sensor_fkey (sensor_id, asset_id) → sensors (id, asset_id)` (new unique `sensors_id_asset_key`) keeps the sensor on the schedule's asset; `pm_schedules_sensor_idx` finds a sensor's schedules.
- **API:** `POST /pm-schedules` takes `trigger_type` (`calendar` by default, so older clients work) and, for `meter`, `sensor_id` (an active counter of the asset, else `400` on `sensor_id`), `meter_interval` and `next_due_value` instead of interval, unit, first due date and lead days. The trigger and sensor are fixed afterwards; `PATCH` takes `meter_interval` and `next_due_value` for meter schedules, and refuses the other trigger's fields (`400`). Each schedule carries `meter` (`sensor_id`, `sensor_key`, `unit`, `interval`, `next_due_value`, the meter's `value` and `value_at`) or `null`. A counter used by any schedule, archived ones included, cannot change kind (`409 SENSOR_IN_USE`). The schedule CSV gains `trigger`, `sensor`, `meter_interval` and `next_due_value`.
- **Generation:** the job's meter candidates are active meter schedules of active sites and assets whose sensor is active and has a reading, without blocking work (open, in progress, on hold). Values are compared in thousandths. `next_due_value` is the job's bookkeeping, like `next_due_on` (no `version` bump), and a manager's edit wins: floating recomputes only while the value still equals the last work's due reading. `due_key` = `m:<due reading>@<instant of generation>`: a replaced meter can reach the same reading again without colliding with earlier work; the schedule lock and the advanced `next_due_value` keep generation idempotent. Audit `work_order.create` details add `sensor_id`, `due_value`, `meter_value`, `skipped`, `skipped_count`.
- **Forecast:** `GET /pm-forecast` adds `meter`: meter schedules without open work, with the due reading and the meter's value, nearest to due first. Their open work appears among the dated items as for calendar PM. The CSV export still lists dated items only.
- **Screens:** the schedule dialog chooses *Calendar* or *Meter*; for a meter, a counter of the asset, *Every (unit)*, and *First / Next due reading*, with the meter's current value. Lists show "Every 500 h · fixed readings" and "at 1,500 h (now 1,320 h)". The forecast lists *Meter-based PM* apart from the weeks. Counters on the asset's Sensors panel get *Enter reading* for users with `meters.record`.

### B-100 Backup storage, disk safety and backup settings in the app — Proposed (2026-12-19; approach decided by the developer)

Settles how M14's backups (PLT-05, NFR-14, ARCHITECTURE §6.4, §12) avoid filling the disk, and lets an administrator who is not an expert manage them in the app. The developer chose the pre-flight check (point 3) and a configurable backup directory (point 4) over size caps or alerts alone, and asked for a few in-app settings. Points 2, 5 and 6 (settings stored in `settings`, *Back up now*, notifying admins) are the agent's proposal for that request; the developer confirms them at the M14 checkpoint.

1. **Four settings, nothing more.** The admin page's *Backups* section (`backups.manage`, Admins only) edits:
   - *Automatic daily backup*: on/off (`enabled`, default on). Off is meant for installations that back up PostgreSQL another way; the page says so.
   - *Time*: `HH:MM` in the server's time zone, shown next to the field (`time`, default `02:00`).
   - *Backups to keep*: 1–30 (`keep`, default 7, PLT-05).
   - *Always keep free*: whole GB, 1–1000 (`reserve_gb`, default 2). See point 3.

   They are one `settings` row (`setting_key = 'backup'`, a jsonb object), checked by a shared zod schema, with the defaults when the row is missing. Saving writes a `settings.update` audit event with the old and new values in the same transaction. Saving the same values again changes nothing, so it needs no `op_id`. These are ManQI's first admin-editable settings. Other settings keep their code defaults until a task brings them into the app.
2. **Nothing is deleted when you save.** Lowering *Backups to keep* removes the extra backups after the next successful backup, never at once, and the page says so. A backup is never deleted to make room for a new one. Old backups are removed only after a new one has succeeded.
3. **Pre-flight disk check.** Before each run (automatic, manual or `manqi backup`), ManQI estimates the size of the new backup: the size of the latest backup, or, when there is none, `pg_database_size()` (an overestimate, since the custom format compresses). If the backup directory's free space minus that estimate would drop below *Always keep free*, the run is **skipped**. Skipped is recorded as `failed` in `job_state` with a clear error ("not enough free space: needs X, has Y"), and `manqi backup` exits non-zero. `pg_dump` writes to a temporary file, renamed only on success, so a run that fails or fills the disk leaves no partial backup behind.
4. **Backup directory as an environment variable, not an app setting.** `MANQI_BACKUP_DIR` (default `MANQI_DATA_DIR/backups`) lets the operator put backups on another disk or volume. It is not editable in the app, for two reasons. A web form that picks server paths would let any admin session write wherever the service user can. And in Docker the volume has to be mounted outside the app anyway. The admin page shows the directory, its free space and the size of the backups in it, with a pointer to OPERATIONS.md for moving it. The free-space check (point 3) measures this directory.
5. ***Back up now*.** A button on the same page runs the same code as the job, for example before an upgrade. It answers `202` and runs in the background. While a backup is running, the button is disabled and a second request gets `409 BACKUP_RUNNING`, so a double click never starts two dumps. It writes a `backup.run` audit event (actor: the admin).
6. **Admins are told when a backup fails or is skipped.** A new notification kind `backup_failed` (in-app and push, B-11, B-67) goes to every active Admin, once per failed run. This adds one event to B-11's list.
7. **Status, not readiness.** The page shows the last backup (time, size, ok/failed/skipped with the reason), the next scheduled run and the list of kept backups (name, time, size; no download or restore in the app). Restore stays a documented `pg_restore` procedure in OPERATIONS.md. `/health/ready` gains a `backup` check: `error` when the last run failed or was skipped, when no successful backup is younger than 26 h while backups are on, or when `pg_dump` is missing or too old. Like free space, this check is **reported only**: a backup problem must not make Docker or a load balancer take a working instance out of service.

### B-101 Pre-migration backup, readiness with backups off, first backup — Proposed (2026-12-19; a–d confirmed by the developer)

B-100 and ARCHITECTURE §6.4 say migrations run "right after a pre-migration backup", but not what happens around it. The developer approved these answers before the task was built:

- **(a) When the pre-migration backup runs.** Only at start-up with `MANQI_AUTO_MIGRATE=true`, only when migrations are pending **and** the database already has applied migrations (a new, empty installation has nothing to back up). `manqi migrate` takes none: the operator runs it on purpose and can run `manqi backup` first. It is an ordinary backup (same directory, name, pre-flight check and retention).
- **(b) When it cannot be taken** (no usable `pg_dump`, not enough free space, `pg_dump` failed): start-up **stops** with a message saying why, and that the operator can fix it, or set `MANQI_AUTO_MIGRATE=false` and run `manqi migrate` deliberately. No notification (the database may not be migrated yet); the log and the exit code report it.
- **(c) With the daily backup turned off** (`enabled: false`, the operator backs up PostgreSQL another way): no pre-migration backup either (one log line), and the readiness `backup` check is always `ok` (`enabled: false`), even without `pg_dump`.
- **(d) The first automatic backup** of an installation runs at the first scheduler tick after start, not at the next `time`, so a new installation has a backup (and an `ok` readiness check) within minutes. Afterwards it runs once a day at `time`; a run missed while ManQI was stopped runs once at the next start.

Implementation details settled with the task (ARCHITECTURE §6.4, §12): the job, `manqi backup` and *Back up now* share the `backup.daily` row of `job_state`, and a run still marked `running` after 6 h counts as crashed; `manqi backup` also works with migrations pending; a failed run is not retried before the next day (the admins are told); the `backup_failed` notification's entity is the run (`entity_type` `backup`, a new id per run, opening the System page, B-102), so it needs no nullable columns (migration `0023_backup_notifications`); the readiness check answers `{ status, enabled }` and takes "the last successful backup" from the newest backup file, so manual and pre-migration backups count.

### B-102 The System page — Proposed (2026-12-19; points 1–3 decided by the developer)

Builds the admin page of M14 (PRD PLT-05; B-100 points 1, 4, 5, 7). The developer chose points 1–3 from the agent's options.

1. **Its own page.** *System* at `/admin/system`, a card on the `/admin` hub (`settings.manage`), with two sections: *Status* and *Database backups* (`backups.manage`). Both actions are Admin only. The `backup_failed` notification opens it.
2. **Times in the server's time zone,** named on the page: the backup *Time* is set in it (B-100 point 1), so the last run, the next run and the backup times read the same way.
3. **Data-directory usage** is the free and total space of its disk plus the count and size of the uploaded files, summed from the `files` table (no walk over the folder); the backups' size is in the backup section.
4. **A skipped run is shown as skipped.** B-100 records it as `failed` in `job_state`; the page tells it apart by the free-space message the pre-flight check writes (`backupOutcome()` in `shared/domain/backup.ts`), so no column is added.
5. **Back up now answers before the dump.** The claim of the `backup.daily` row and the `backup.run` audit event (entity: the run's id) commit together; the run continues after `202`, and the page checks every 3 seconds until it ends. A second request while a run is in progress gets `409 BACKUP_RUNNING` and writes nothing.
6. **Saving the settings** sends all four values; an equal save writes no audit event (B-100 point 1). The page repeats B-100's notes: *off* is for installations backed up another way, and a lower *Backups to keep* removes extra backups only after the next successful backup.

### B-103 OIDC single sign-on: product rules — Proposed (2026-12-19; points 1–14 accepted by the developer as recommended)

M15 (PRD IAM-05, A-12) adds optional sign-in through one OIDC provider. IAM-05 fixes only: one provider configured by an admin, users matched by email, no auto-provisioning unless enabled, local admin login always available. Everything below was not answered by the PRD or earlier decisions. The agent put each point to the developer with a recommendation (*Recommended*); the developer accepted all of them before coding started, so each recommendation is the rule.

1. **Email matching.** Case-insensitive (the claim is trimmed and lower-cased, as ManQI stores emails). Require `email_verified = true`? *Recommended:* yes by default, with a provider setting *Trust emails from this provider without `email_verified`*, off by default, because Microsoft Entra ID does not send `email_verified` (its `email` claim is optional and must be enabled; `preferred_username` is not guaranteed to be an email and is never used).
2. **Binding to `iss` + `sub`.** *Recommended:* yes. The first successful email match stores the provider's issuer and subject on the user (unique together). From then on the user is found by `iss` + `sub` only and the email claim is ignored, so an email change at the provider can neither take over another ManQI account nor lock the user out. ManQI does not copy a changed email or name from the provider.
3. **Duplicate or ambiguous matches.** ManQI emails are unique, so at most one user matches. *Recommended:* refuse, and never re-link automatically, when the matched user is already linked to a different subject (a second provider account with the same email); the page says "This email is linked to another sign-in account; ask an administrator".
4. **Disabled users.** ManQI disables users (`disabled_at`); it does not archive them. *Recommended:* a disabled user is refused through SSO exactly as through a password, an SSO sign-in never re-enables anyone, and a disabled user is never auto-provisioned again. The login page may say "Your ManQI account is disabled": unlike a password login, the provider has already proven who the user is, so this reveals nothing to a stranger.
5. **Auto-provisioning** (off by default). *Recommended:* when on, a new user gets the admin-chosen default role (Technician or Requester only; never Admin or Manager), **no sites** (an admin assigns them; until then the user sees the empty "no sites" state), the `name` claim (else the email) as name, and no password. The provider cannot send a role or sites (*Later*). Also recommended: when auto-provisioning is on, a required list of *Allowed email domains*, because with a public provider (Google) anyone with an account could otherwise create a user.
6. **Passwords and unlinking.** *Recommended:* a linked user keeps their password, if they have one, and may use either way in. Auto-provisioned users have none (`password_hash` becomes nullable; a password login fails as for a wrong password) until an admin sets a temporary one (B-21). An admin can unlink a user on the Users page (`user.sso_unlink`); the next SSO sign-in matches by email again. No "SSO only" enforcement in this release.
7. **Temporary password and SSO.** A user with `is_password_temporary` who signs in through SSO: *Recommended:* the password-change gate (B-21) applies only to password sessions (`sessions.auth_method`), so SSO users are not forced to invent a password they will not use; the flag stays for their next password login.
8. **Logout.** *Recommended:* local session only. RP-initiated logout is *Later*. Consequence on shared devices: after signing out of ManQI the browser may still be signed in at the provider, so *Sign in with …* can sign the same person in again without a prompt. Mitigation: send `prompt=login` (always ask for the provider password) as a provider setting, off by default.
9. **Provider unreachable.** *Recommended:* the login page always shows the password form; the SSO button is shown whenever SSO is enabled, without contacting the provider. If discovery or the token exchange fails, the browser returns to `/login` with "Single sign-on is not available right now. Sign in with your password or try again later." Discovery is cached for 1 hour; a failure is not cached. *Clarified 2026-12-19 after the manual Keycloak test (developer's choice):* ManQI shows its own message only when the **server** cannot reach the provider (discovery at the start, or the token exchange at the end). While discovery is cached, a provider that went down is not noticed at the start: the browser is sent there and shows the provider's or the browser's own error page; the user goes back and signs in with a password. ManQI does not re-check the provider before each redirect: the server cannot know what the browser can reach (proxies, VPN, split DNS), a working discovery document does not prove the login page works, and every sign-in would wait for an extra round trip.
10. **Where the client secret lives.** *Recommended:* in the `settings` table with the other provider settings (row `oidc`, jsonb), like `qr.secret` and the VAPID private key today: write-only through the API (the page shows "set" / "not set"; an empty field keeps it), never in audit details or logs, present in database backups (OPERATIONS.md says to protect them). Alternatives: an env variable `MANQI_OIDC_CLIENT_SECRET`, or encryption at rest with a new `MANQI_SECRET_KEY` (protects backups, but a lost key breaks SSO and adds an env variable).
11. **Plain-http issuers.** *Recommended:* the issuer must be `https`, except `localhost`, `127.0.0.1` and `[::1]` (local Keycloak and the test provider).
12. **Audit of failed SSO sign-ins.** B-24 keeps failed sign-ins out of the audit log because they could flood it. *Recommended:* a failure **after** a valid ID token (no account, disabled, not verified, linked elsewhere, domain not allowed) is audited as `auth.sso_failed` with the reason and the email (the provider vouched for that identity, so it cannot be flooded anonymously); failures before it (bad state, bad signature, provider error) only go to the server log, like failed password logins.
13. **Rate limit of the SSO routes.** The password login limit is per IP + email, which the callback does not have. *Recommended:* 30 starts and 30 callbacks per 15 minutes per IP, then `429` back to the login page.
14. **Dev-only Keycloak** for manual tests. *Recommended:* a separate `compose.keycloak.yaml` (never part of `compose.yaml`) running `quay.io/keycloak/keycloak` (Apache-2.0, not shipped with ManQI) in `start-dev` mode on `127.0.0.1:8080`, with `docs/dev/oidc-keycloak.md`. Alternative: a documented `docker run` command only.

Implementation details settled with the task (ARCHITECTURE §9): started sign-ins (state, nonce, PKCE verifier, return path) are kept in memory for 10 minutes under a random key in a `manqi_oidc` cookie, so a restart only fails the sign-ins in progress (A-02); the ID token signature is checked against the provider's JWKS (`enableNonRepudiationChecks`), not left to TLS alone; an empty client secret makes ManQI a public client (PKCE only); the provider settings are Admin-only through `settings.manage` and unlinking through `users.manage`, so no new permission row; a successful SSO sign-in ends the browser's previous session before opening a new one; the settings save needs no `op_id` (equal values change nothing) and unlinking is idempotent; migration `0024_oidc` adds `users.oidc_issuer`/`oidc_subject`, makes `users.password_hash` nullable and adds `sessions.auth_method`.

### B-104 Load test of the reference workload: what is measured and how — Proposed (2026-12-19; points 1–10 accepted by the developer as recommended)

The M16 task "Performance: load script on the reference workload; compare with B-12" needs answers that B-12, ARCHITECTURE §14 and the PRD do not give. The agent put each point to the developer with a recommendation (*Recommended*); the developer accepted all of them before coding started, so each recommendation is the rule.

1. **Load tool.** The plan names autocannon or k6; neither is in the dependency budget (ARCHITECTURE §3.3) and k6 is AGPL. *Recommended:* no new dependency: `scripts/load.ts` drives the API with Node's built-in `fetch` (undici, keep-alive) and MQTT with the `mqtt` client already in §3.1, records every latency and computes exact percentiles by sorting (a run records tens of thousands of samples, so no histogram is needed).
2. **Load model for 25 concurrent users.** *Recommended:* pass/fail is judged on a *reference* phase of 25 virtual users who act like people: each opens a page (its API calls sent in parallel, as the SPA does), waits 3–8 s (seeded random think time), opens the next; about 1 in 10 actions is a write (create, transition, note, labor). A separate *saturation* phase (25 users, no think time) is reported for headroom only, without pass/fail.
3. **Which endpoints the 300 ms target covers.** *Recommended:* p95 < 300 ms **per endpoint** (not over all requests, which would hide a slow one) for every interactive list and detail read used in the phases: work orders (backlog, my work, search, detail with events, checklist, parts, alerts), assets (list, search, detail, history, sensors, parts, rules), sensor readings (24 h, 7 d, 90 d), parts and stock, requests, PM schedules and forecast, alerts, notifications, audit log, `GET /sync/pull`. Report pages (`/reports/*`, `/pm-compliance`) are aggregates like the dashboard and are judged against 1 s. CSV/JSON/PDF exports and label sheets are downloads, measured and reported but not judged.
4. **"Dashboard < 1 s".** *Recommended:* p95 of the dashboard **page** < 1 s: the time until all API calls the dashboard page sends in parallel have answered (`/dashboard` and the shell's calls), measured by the load script, for an Admin (all sites) and for a single-site Manager. Browser rendering is not measured (it would need a browser per user; the PWA first-load target is not part of this task).
5. **"Sustained ingestion ≥ 50 readings/s".** *Recommended:* 50 readings/s for 10 minutes through 5 API keys (one gateway per site), half over REST (one request per key per second with that second's readings) and half over the embedded MQTT broker (one asset-topic message per asset per reading time, QoS 1), while the reference user phase runs. Pass: every reading is stored (counted in `readings` afterwards), no `429`/`5xx`/dropped message, REST and MQTT acknowledgement times do not grow over the run, and the user targets of points 3–4 still hold.
6. **"Bursts of 500".** The ingestion rate limit is fixed at 10 requests or messages per second per key (`DEFAULT_IOT_SETTINGS.ingest_rate_per_s`, B-90; not configurable today), so 500 single-reading MQTT messages in one second cannot be accepted. *Recommended:* a burst is 500 readings arriving within one second on top of the sustained 50/s, once a minute: over REST as one request of 500 readings (the contract maximum), over MQTT as 500 readings spread over the asset-topic messages of the 5 keys within the rate limit. Pass: all 500 stored and acknowledged within 2 s, nothing rejected. The 10 messages/s cap for single-reading topics is reported as a finding, not changed by this task.
7. **Approximating 2 vCPU / 4 GB.** The developer PC is not the reference host. *Recommended:* a separate `compose.load.yaml` (never part of `compose.yaml`) runs PostgreSQL 18 and ManQI (the image built from the `Dockerfile`) with Docker limits: ManQI 1 CPU / 1 GB, PostgreSQL 1 CPU / 3 GB, PostgreSQL with the image's default configuration (what `compose.yaml` ships; tuning advice only if a target is missed because of it). A fixed split is stricter than one host of 2 vCPU, where either side could use both. The load generator runs outside the limits, like real clients on other machines. The results state the remaining gaps: CPU model and disk differ, the Docker Desktop network path on Windows is not a real network, the disk is not limited to 40 GB.
8. **Load data.** *Recommended:* invented and generated by the script into its own database `manqi_load` in the load container (never the dev database), seeded so every run has the same data: 5 sites, 100 users (2 Admins, 10 Managers, 70 Technicians, 18 Requesters), 20,000 assets in a location → equipment → component tree, 200,000 work orders over 5 years with their timeline, checklists, labor, parts use, requests and audit events as the app writes them, PM templates and schedules, parts, stock and movements, 300 sensors with **90 days of readings at 1 per minute (≈ 39 million rows) and their rollups**, rules and an alert history. Readings are generated set-based in SQL, everything else in TypeScript with the app's own helpers and batched multi-row `INSERT`s. Shortcuts, stated in the report: ids are UUIDv7 of the generation time, not of `created_at`; audit rows send no NOTIFY; backups are switched off (`backup.enabled = false`) so the first-tick backup (B-101 d) does not run during the test.
9. **Diagnosing hot spots.** *Recommended:* PostgreSQL's `log_min_duration_statement` (100 ms) on the load container and `EXPLAIN (ANALYZE, BUFFERS)` of each slow query on `manqi_load`; no `pg_stat_statements` (an extension, even if only in the load container). Fixes: new index migrations and query changes without behavior change; caches, new services or denormalization only after asking.
10. **Command and report.** *Recommended:* `npm run test:load` (not part of `npm run check` or CI: it needs Docker and about an hour). Options: `--phase reference|saturation|ingest|burst|all` (default all), `--duration` (default 600 s per phase after a 120 s warm-up), `--keep` (reuse the generated database), `--seed`. It prints a Markdown table (target, measured p50/p95/p99, requests, errors, pass/fail) and writes it with the raw numbers as JSON under `data/load/` (git-ignored). The results of the release run are recorded in a new DECISIONS entry that closes the task.

Not part of this task (other M16 items or other checks): PWA first load on 4G, clean install < 10 minutes, backup RPO 24 h / RTO 4 h.

### B-105 Load test of the reference workload: results — Proposed (2026-12-19; M16 performance task, method B-104)

Run with `npm run test:load` (`scripts/load.ts`, `compose.load.yaml`), seed 1, on the developer PC (16 logical CPUs, 32 GB, Docker Desktop on Windows 11), 2026-12-19. Raw reports: `data/load/` (not committed).

**Data** (`scripts/load/generate.ts`, about 8 minutes, database 6.5 GB): 5 sites, 100 users, 20,000 assets, 200,000 work orders over 5 years (about 80,000 generated PM work from 2,156 fixed calendar schedules; about 1.23 million timeline events; 36,000 converted, 6,000 rejected and 150 new requests; 41,000 part uses), 3,000 parts in about 9,000 stock rows, 300 gauge sensors with 90 days of readings at 1 per minute (38.9 million rows) and their rollups, 142 rules, about 1,400 alerts, and an audit event for every change as the app writes it (about 1.6 million). Shortcuts besides those of B-104 point 8: PM work is created at UTC midnight of its generation day; no meter PM, no rule-generated work orders; the database is `VACUUM ANALYZE`d after loading, as autovacuum would have done over five years.

**Results** after the fix below: the worst p95 over the three judged phases (reference, ingest, burst), against the baseline run before it.

| Target (B-12) | Endpoint | Before p95 | After p50 / p95 / p99 | Result |
|---|---|--:|--:|---|
| Lists and details p95 < 300 ms | 33 list and detail reads (work orders, assets, sensors, parts, requests, PM, alerts, notifications, audit) | ≤ 245 ms, except below | worst `GET /audit-events` (latest): 248 / 297 / 297 ms; all others ≤ 194 ms | pass |
| | `GET /sync/pull` (technician, about 40 open work orders) | 451 ms | 96 / 152 / 319 ms | pass (was **fail**) |
| | `GET /work-orders?q=…` (search in all statuses) | 746 ms | 183 / 323 / 426 ms (after B-106 (b), reference phase) | **fail by 23 ms**, accepted in B-106 |
| Dashboard < 1 s | Dashboard page, all sites / one site | 55 / 42 ms | 45 / 76 / 204 and 24 / 35 / 124 ms | pass |
| Reports < 1 s (B-104 point 3) | `/reports/*`, `/pm-compliance` | ≤ 580 ms | worst pm-compliance-trend (1 year) 159 / 587 / 587 ms | pass |
| ≥ 50 readings/s sustained | 10 minutes, 5 keys, REST and MQTT, with the 25 users | — | 50.0/s; 36,000 accepted, 0 rejected, 0 rate-limited; REST p95 about 35 ms | pass |
| Bursts of 500 | REST: one request of 500 | — | 29–56 ms, all stored | pass |
| | MQTT: 500 readings as asset messages | — | about 6.1 s, all stored | **fail by the rate limit**, see below |
| No loss | every reading of the run | — | 84,250 sent, 84,250 stored | pass |

Writes (no target): create, transition, labor, note, request p95 25–40 ms. Exports (no target): open-backlog CSV p95 about 65 ms. Mid-phase use: ManQI 4–6 % CPU, about 140 MB; PostgreSQL 10–30 % of its CPU, about 250–300 MB.

**Fix (no behavior change):** the offline work package read every work order's checklist, timeline and part movements and every asset's detail, recent work and parts one by one: 563 queries for a technician with 39 open work orders. `GET /sync/pull` now reads each kind for all of them at once (`listChecklistsOf`, `listEventsOf`, `listWoPartMovementsOf`, `getAssetsOf`, `recentWorkOrdersOf`, `listAssetPartsOf`, next to each screen's own read and sharing its mapping and permission checks): 33 queries, the same 1.6 MB answer. `tests/integration/sync.test.ts` compares the package with the online routes' answers for each work order and asset. No missing index was found: in the judged phases only the search, the unfiltered audit count and the report aggregates appeared in PostgreSQL's log of statements over 100 ms; under saturation everything does, because its one CPU is busy.

**Saturation** (25 users without think time; not judged): PostgreSQL's one CPU is busy (97 %), list p95 rises to 0.5–0.9 s, the dashboard page p95 to 0.8 s, `GET /sync/pull` p95 from 44 s before the fix to 4 s after, and nothing fails. The reference workload has headroom of several times its normal request rate.

**Findings, not changed by this task:**

1. Work-order free-text search: improved from p95 721 to 323 ms in the reference phase, still above the target; accepted as a known limitation, B-106.
2. MQTT bursts: the rate limit of 10 messages per second per key (B-90, `DEFAULT_IOT_SETTINGS`, not configurable) lets 500 readings in asset-topic messages through in about 6 seconds, not within one; nothing is lost. OPERATIONS.md tells gateways to send backlogs over REST.
3. `GET /audit-events` without filters counts all 1.6 million audit rows (p95 297 ms, just under the target). It grows with the installation's history; watch it at the next measurement.
4. The offline package carries all 3,000 parts (1.3 MB of its 1.6 MB), as B-81 decided; on slow phone connections this may matter more than server time.
5. `docker compose up --build` failed on `main`: the `Dockerfile` did not copy `vite.sw.config.ts` and `public/` into the build stage (they were added with the service-worker build, B-76). Fixed here because the load test runs the image.

**Gaps to the reference host:** fixed limits of 1 CPU each (stricter than 2 shared vCPU); a faster CPU and NVMe disk than a typical VM; the database's working set fits in memory (6.5 GB on disk, about 300 MB resident during the run), so slow disks were not tested; traffic went through Docker Desktop's port forwarding, not a network. Not measured here (other M16 checks): PWA first load on 4G, clean install < 10 minutes, backup RPO/RTO.

### B-106 Work-order free-text search on the reference workload — Accepted: (b) and one scan, then (a) (decided by the developer 2026-12-19)

`GET /work-orders?q=…` matches `ILIKE '%term%'` against the title and the asset's code and name (B-46). With all statuses selected (the list's *All* filter), it compares every one of the 200,000 work orders, twice (the count and the page): p95 about 0.7 s on the reference workload (B-105), against 300 ms. Searching the backlog (the default filter, unfinished work) stays fast. `EXPLAIN (ANALYZE, BUFFERS)`: everything is in memory; the time is the `ILIKE` comparisons on one CPU. Options, measured on the load database (one query; the endpoint runs two):

- **(a) Keep it** for release 1 and list it under known limitations: search in all statuses takes up to about 1 s at 200,000 work orders.
- **(b) Same answer, cheaper query:** match the 20,000 assets once and filter work orders by `title ILIKE … or asset_id in (…)`. About 90–190 ms per query instead of 220–300; probably still above 300 ms for the endpoint. No schema change.
- **(c) Trigram indexes** (`pg_trgm`, GIN on `work_orders.title`, `assets.code`, `assets.name`) together with (b): about 100–175 ms per query for common terms. `pg_trgm` is an extension: it ships with PostgreSQL and a database owner may create it without superuser rights (trusted since PostgreSQL 13), and managed services offer it, but PRD PLT-01 and ARCHITECTURE §3.1/§6.2 say ManQI needs no extensions, so this changes a product rule. Index size about 10 MB; inserts and title edits pay a little.
- **(d) Change the behavior:** e.g. search all statuses only over the last N years, or without the total count. A product change.

The agent recommended (b) now, as it changes nothing visible, together with counting a search's matches in the same scan as its page (`count(*) over ()`; other lists keep their separate count, which lets the page stop early on an index), and (a) over (c) if that was not enough; the developer took the recommendation.

**Done (2026-12-19):** `listWorkOrders` (`src/server/modules/workorders/list.ts`) matches the assets once (`wo.asset_id in (select id from assets where code ilike … or name ilike …)`) and, with `q`, counts in the page's own scan; a page past the end counts apart. The same work orders, order and `total` as before (`tests/integration/work-order-lists.test.ts`, *search*). Re-measured (reference phase, `npm run test:load -- --keep --phase reference`): p50 / p95 / p99 183 / 323 / 426 ms, against 161 / 721 / 738 before. Still 23 ms over the target, so **(a)**: release 1 lists "search in all statuses takes up to about half a second at 200,000 work orders" under known limitations (M16 release notes). The backlog search (the default filter) is fast. (c) `pg_trgm` stays the way out if pilot users find search slow at UAT; it needs PLT-01 changed first.

### B-107 Security review before release 1 — Proposed (2026-12-20, closes the M16 security task)

**Scope.** The release gate of NFR-06: the code against ARCHITECTURE §9, the dependency audit, a scan of the Docker image, and by hand the abuse of sign-in, uploads, offline sync and ingestion. Not in scope: a formal threat model or an external penetration test (a pilot customer may ask for one), and the browser side beyond the headers it gets.

**Method.**
- *Code against §9:* every route either calls `authorize()` or is one of the public routes §9 lists (sign-in, setup, SSO, the portal: checked by listing every route of every `routes.ts`); no `sql.raw`, `sql.lit` or string-built SQL (only `sql.ref` of fixed column names); no `eval`, `new Function` or `dangerouslySetInnerHTML`; CSV export cells that a spreadsheet would run as a formula are prefixed with `'`; log redaction of cookies, authorization, passwords, secrets, tokens and API keys, and of the SSO callback's query.
- *Dependencies:* `npm audit` (all and production only).
- *Image:* Trivy (`aquasec/trivy`, run as a container, nothing added to the repository) on `manqi:local` built from `main`, HIGH and CRITICAL.
- *By hand:* a probe script against the load stack (`compose.load.yaml`, the reference data of B-104) with real HTTP and MQTT, 49 checks: session cookie flags; identical answers for a wrong password and an unknown email; the login rate limit; CSRF with a foreign or missing `Origin`; `text/plain` bodies; foreign-site work orders, notes, assets and list filters (404 or empty); Technician and Requester refused the users, audit, API-key and sync endpoints; forged sessions; CSP and headers; SSO `next=//evil`; error bodies and `/health/ready` without internals. Uploads: HTML as JPEG, SVG, `text/html`, 11 MB, a path in the id, another user's read and overwrite of an unattached file, download headers, no session. Sync: a push for another `user_id`, an op on a foreign-site work order (rejected, nothing written), 5,000 ops. REST ingest: no key, wrong secret, a session cookie, 300 KB body, 501 readings, a foreign-site asset, a future time, `1e400`, an SQL-looking sensor key, more than 10 requests per second, `text/plain`. MQTT: wrong password, anonymous, subscribe, a topic outside `manqi/`, a 300 KB packet, a foreign-site asset. The probe was a scratch script run once and not kept in the repository.

**Results.**

| Area | Finding | Severity | Done |
|---|---|---|---|
| Image | 154 HIGH (0 CRITICAL) in the base image: 96 with a Debian or npm fix not yet in `node:26-slim` (krb5, OpenSSL, glibc, zlib, zstd, shadow; and `tar`, `undici`, `brace-expansion` inside the bundled npm) | high | The runtime stage runs `apt-get upgrade` and removes npm, npx and corepack, which ManQI does not use at runtime. After: 58 HIGH, all Debian `affected` or `fix_deferred` (no fix published: util-linux, ncurses, SQLite, systemd, Perl, krb5, dpkg, acl), none reachable from ManQI's network surface; a rebuild picks up their fixes (OPERATIONS *Upgrading*). |
| Dependencies | `minimatch` 11.0.8 (via `@fastify/static` → `glob`): a cache-key weighting issue | low | `npm audit fix` (lockfile only, now 11.0.19, BlueOak-1.0.0). `npm audit` now finds 0. |
| Code | none | — | — |
| By hand | 49 of 49 checks as designed | — | — |
| Logs | The portal status link's token is in the request log's URL (`/api/v1/public/requests/<token>`, `/r/<token>`); it only shows one report's public status | low | Accepted; the log is the administrator's |

**Consequences.** No high or critical finding is open. Release 1 image users rebuild with `--pull` to get Debian's fixes (OPERATIONS). The CI job audits production dependencies at `high`; it does not scan the image. Adding an image scan to CI would need a third-party action or a Trivy download in the workflow, which is a decision of its own: not done here.

### B-108 Accessibility of all main screens and the keyboard pass — Proposed (2026-12-20, closes the M16 accessibility task)

Completes B-13 for release 1; B-80 already covers the technician screens at phone size.

**Axe** (`tests/e2e/accessibility.spec.ts`, desktop Chromium, as the admin, on records the test creates; the same WCAG 2.0–2.2 A/AA rules as B-80, none switched off):
- 30 screens: the dashboard, work orders (list and detail), requests (list, detail, new), assets (list and detail), PM and PM templates, parts (list, detail, low stock), alerts, reports, notifications, my work, scan, sync, the admin overview and its nine pages, and *not found*.
- 12 dialogs, each checked on its own: new work order, add asset, part, schedule, template, user, site, lookup entry, asset type, API key, and convert and reject on a request.
- 3 signed-out pages: sign-in, the request portal, an unknown status link.

**Keyboard** (`tests/e2e/keyboard.spec.ts`, desktop Chromium): sign in with Tab, typing and Enter. The first stop is a visible *Skip to content* link that leads into the page. Every one of the first 45 stops of the shell and the work-order list is visible and shows a focus indicator (outline or ring). A dialog keeps the focus inside over 25 presses of Tab, and Escape gives it back to the button that opened it. A work order is created without the mouse (site with the arrow keys, title, *Save*).

**Found and fixed:**
1. **Inactive tabs below AA contrast** (1.4.3): `--muted-foreground` on `--muted` was 4.34:1, now 4.8:1 (`oklch(0.556)` → `oklch(0.53)` in `src/web/styles.css`; 5.3:1 on white; dark mode unchanged, 5:1). This changes the grey of every secondary text slightly.
2. **Filter tabs pointed to panels that do not exist** (4.1.2, axe *critical*): the tab bars of work orders (list/calendar), requests (scope and status) and alerts only filter the list below them and had no `TabsContent`. They now name that list as their panel (`filterTabPanel()` in `src/web/components/ui/tabs.tsx`).
3. **Closing a dialog lost the focus** (2.4.3): Radix gives the focus back only to a `DialogTrigger`, and ManQI opens every dialog from an ordinary button, so after Escape, *Cancel* or saving, a keyboard user started again from the top of the page. `DialogContent` now gives the focus back to the element that had it when the dialog opened, if it is still on the page (`src/web/components/ui/dialog.test.tsx`).

**Not covered:** this keyboard pass is scripted, run by the coding agent, not a person. A screen reader (NVDA, VoiceOver, TalkBack), zoom to 400 %, and the phone's on-screen keyboard (B-80) were not tried. They belong in UAT with pilot users (M16).

### B-109 Clean-install timing — Proposed (2026-12-20, closes the M16 clean-install task)

**Target** (B-12, PRD NFR-08): a documented clean install reaches a working dashboard in under 10 minutes, under the stated prerequisites (OPERATIONS *Before you start*).

**Method:** `npm run test:install` (`scripts/install-check.ts`, no new dependency) follows OPERATIONS step by step from an empty folder and stops the clock when the dashboard is shown:
- **Docker Compose:** `git clone`, `.env`, the image built without build cache (`build --no-cache --pull`), `up -d --wait` (both containers healthy).
- **Native:** `git clone`, `npm ci` with an empty npm cache of its own, `npm run build:web`, `npm prune --omit=dev`, a new database, the settings file, ManQI started with `node`.
- **Both:** the setup token read from the log, then `/setup` completed in Chromium. The test uses its own ports and Compose project (`manqi-install`), so a development stack keeps running, and it removes its containers, volumes and database afterwards.

**Results** (2026-12-20, `606f07a`, a Windows 11 workstation, Docker Desktop 29.9, PostgreSQL 18.7 for Windows; the script's typing takes no time):

| Install | Clone | Install/build | Start to ready | Setup to dashboard | **Total** | Target |
|---|--:|--:|--:|--:|--:|---|
| Docker Compose | 0.8 s | 36 s (image) | 12 s | 0.5 s | **50 s** | pass |
| Windows native | 0.8 s | 16 s (npm ci 12 s, build 2 s, prune 1 s) | 2 s | 0.5 s | **19 s** | pass |

**What the numbers leave out, and what a person adds:**
- **Docker base images.** The two base images were already on the machine: `node:26-slim` 87 MB and `postgres:18` 169 MB compressed. On an empty machine that is about 45 s more at 50 Mbit/s, or 3.5 minutes at 10 Mbit/s. The build's own downloads (Debian packages, npm) are included above.
- **A person's reading and typing:** the `.env` or settings file, finding the token in the log, and the setup form. Estimated at 3–5 minutes on top. Even on a slow line the Docker install stays well under 10 minutes.
- **The Windows prerequisites** are not timed: the PostgreSQL, Node.js and Git installers, and on Windows Server the WinSW service (download, `install`, `start`), `icacls` and the firewall rule. These steps need an administrator, and they were not run on this workstation: the test started ManQI with `node` in the foreground against a PostgreSQL 18 cluster from the zip build. With the installers, a person following the guide needs about 10–15 minutes from an empty Windows Server, most of it the PostgreSQL installer. B-12 sets the 10-minute target for Docker Compose; the native install meets it once its prerequisites are installed, as NFR-08 allows ("under stated prerequisites").

**Found:** nothing in the guides had to change. The test itself first read the setup token wrongly from the JSON log line, which is a script bug and not a guide problem; a person copies the 24 characters after *setup token*.

**Still to do by a person:** the Windows Server service install, timed once on a clean VM before the release (M16 release checklist).

### B-110 The admin-changeable settings — Accepted: (c) (decided by the developer 2026-12-20; found while writing the admin guide)

PRD §13 marks two permissions as *(setting)*, changeable by an admin, and B-04, B-15 and B-18 name more settings with defaults. ManQI has no table row, page or API that stores any of them: every check uses the built-in default (`DEFAULT_PERMISSION_SETTINGS`, `DEFAULT_WORK_ORDER_SETTINGS`, `DEFAULT_INVENTORY_SETTINGS`, `DEFAULT_PM_GRACE_DAYS`; `src/server/modules/workorders/service.ts` says so).

| Setting | Default | Source |
|---|---|---|
| `wo.technician_create_corrective` | on | PRD §13, B-19 |
| `wo.technician_execute_any` | off | PRD §13, B-19 |
| `wo.self_assign` | on | B-02 |
| `wo.require_verification`, `wo.verify_not_self` | on, on | B-02 |
| `wo.require_failure_codes`, `wo.require_labor`, `wo.require_photo` | on, on, off | B-04 |
| `inventory.allow_negative` | off | B-15 |
| `pm.grace_days` | 3 | B-18 |

Options:
- **(a) Fixed in release 1.** PRD §13 and the decisions say "default, fixed in release 1"; the guides already describe the defaults. No code.
- **(b) A *Settings* card under *Admin*** storing them as one `settings` row (the table exists, like `oidc` and `backup`), audited as `settings.update`, read by the services and the offline package. It is a feature of its own, of the size of the backup settings (M14): a small migration-free change, but it touches authorization and offline sync, so it needs review.
- **(c) Only the two PRD §13 permissions** as in (b), the others fixed (a).

The agent recommends **(c)** before release: sites that do not assign work (any technician takes any job) cannot use ManQI without `wo.technician_execute_any`, and that is a pilot-blocking difference, while the other defaults are sound practice. The developer chose (c).

**Done (2026-12-20):**
- **Stored** as the `permissions` row of `settings` (no migration), read with the PRD defaults for a missing row or field (`src/server/modules/settings`). `GET`/`PUT /api/v1/settings/permissions`, Admin only (`settings.manage`). `PUT` takes both booleans (strict) and writes a `settings.update` audit event with before and after; equal values write nothing, so no `op_id` is needed.
- **Applied everywhere through the session:** `loadSessionUser` adds `permission_settings` to the signed-in user on every request, and `can()` uses the user's settings when none are passed. So `authorize()`, every service check, the transitions (`workOrderSettingsFor()`), `/auth/me`, the browser's buttons and the offline package (`user` and `settings.work_orders`) all follow the stored values. A change applies to every user's next request; a browser screen already open shows it after a reload, and a phone offline after its next pull, while the server enforces the new value at once. A missing field (a package stored before) means the defaults.
- **Page:** *Admin → Technician permissions* (`/admin/permissions`), two checkboxes with a line each on what they change.
- **Unchanged:** the work package still holds only the user's assigned work (B-82); with `technician_execute_any` a technician works on colleagues' work orders online.
- **The other settings** (`wo.self_assign`, `wo.require_verification`, `wo.verify_not_self`, `wo.require_failure_codes`, `wo.require_labor`, `wo.require_photo`, `inventory.allow_negative`, `pm.grace_days`) are **fixed at their defaults in release 1**; where B-02, B-04, B-15 and B-18 say "setting", read "fixed in release 1" until a later version adds them to this page.
- **Tests:** `tests/integration/permission-settings.test.ts` (defaults, save and audit, idempotent save, Admin only, validation, `/auth/me`, a colleague's note and start with `technician_execute_any` and the foreign site still refused, creation refused with `technician_create_corrective` off, the offline package), the domain tests of `can()` and `workOrderSettingsFor()`, `src/web/admin/PermissionsPage.test.tsx`, and the page in the axe check (B-108).

### B-111 License compliance of a release — Proposed (2026-12-20, closes the M16 license task)

Implements B-17 obligations 1–3 and checks point 5 for every release.

**What a release ships, and how it is found** (`scripts/licenses.ts`, `npm run licenses`, no new dependency):
- **Server** (the Docker image and native installs): every package `npm ci --omit=dev` installs, i.e. the `package-lock.json` entries that are not `dev` or `devOptional`. That is 328 packages, the browser libraries included, because they are production dependencies.
- **Web app** (`dist/web`): the packages Vite actually bundles into the SPA and the service worker, found by building both with `write: false` and reading the module ids of every chunk. That is 66 packages, all of them also in the server list; no development dependency is bundled.
- **Embedded components** without a license file of their own, listed by hand: the Roboto fonts inside `pdfmake` (Apache-2.0, used for PDFs) and ZXing-C++ compiled into `zxing-wasm` (Apache-2.0, the QR decoder). ManQI ships the reader build only, which does not contain zint.

**Check** against B-17 point 5 and A-21: MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, Apache-2.0, BlueOak-1.0.0, MPL-2.0. An SPDX `OR` passes when one alternative is allowed; an `AND` passes when all are.

| License | Packages |
|---|--:|
| MIT | 277 |
| ISC | 30 |
| BSD-3-Clause | 7 |
| BlueOak-1.0.0 | 7 |
| Apache-2.0 | 3 (`@swc/helpers`, `class-variance-authority`, `ecdsa-sig-formatter`) |
| 0BSD | 1 |
| MPL-2.0 | 1 (`web-push`, unmodified, B-17 point 2) |
| `(MIT OR CC0-1.0)` | 1 (`type-fest`, used under MIT) |
| `MIT AND ISC AND BSD-3-Clause` | 1 (`victory-vendor`) |

Result: **no package with a disallowed license**. One package, `png-js` 2.0.0 (via `pdfmake`), names no license in its `package.json`. Its `LICENSE` file is MIT, so the script records it as MIT by name (`DECLARED_BY_FILE`). Any other package without a declared license fails the check.

**`THIRD_PARTY_NOTICES`** (repository root, generated, about 500 KB):
- **Contents:** the list of packages with version, license and where they ship (server, web app or both), then each package's license files (`LICENSE*`, `LICENCE*`, `COPYING*`) and `NOTICE*` files, then the Apache-2.0 text for the embedded components.
- **Packages without a license file:** 9 packages ship none. For these the file gives the README's license section when there is one. For MIT packages without the MIT text, it also adds the standard MIT text, naming the `package.json` author as the copyright holder.
- **Where it ships:** in the image as `/app/THIRD_PARTY_NOTICES` next to `/app/LICENSE` (`Dockerfile`). In the web app as `/third-party-notices.txt` (a Vite plugin in `vite.config.ts`). The service worker does not cache it.
- **Not listed, per B-17 point 4:** Node.js and the Debian packages of the base image (including `pg_dump`). They keep their own notices under `/usr/share/doc`.

**Keeping it current:** CI runs `npm run licenses -- --check` after `npm run check`. It fails when a license is not allowed or when the committed file differs from a fresh run, so any dependency change needs `npm run licenses` and a commit of the file (CLAUDE.md *Commands*). The output is deterministic: sorted, with LF line endings. The secret scan (gitleaks) finds nothing in it.

### B-112 Community files and repository settings — Accepted (2026-12-20; points 1–3 decided by the developer 2026-12-21)

Implements the community files of B-17 (M16 task).

**Done:**
- **`README.md`**, final version: what ManQI does, a screenshot, a Docker Compose quick start, first start, the docs table, development, and links to the community files. Badges for the license and CI.
  - **Screenshot** (`docs/images/work-orders.png`): the work-order backlog of the invented demo plant (`manqi seed`), with invented users and work orders, made with a one-off script on its own database. Nothing comes from a real installation (B-17).
- **`CONTRIBUTING.md`**: ways to help, what to discuss first, the dependency and license budget, setup, the working rules, the DCO sign-off with how to fix a branch, and a pull-request checklist that mirrors the CLAUDE.md Definition of Done.
- **`SECURITY.md`**: only the latest release is supported; reports go through GitHub's private vulnerability reporting, never public issues; acknowledgment aimed within 14 days, fix in the next release with an advisory; scope.
- **`CODE_OF_CONDUCT.md`**: adopts the Contributor Covenant 2.1 by reference (link to its official text), with a short summary in ManQI's own words and how reports are handled.
- **DCO check** in CI (`.github/workflows/ci.yml`, job `dco`, pull requests only): every non-merge commit must end with `Signed-off-by:` naming its author. Plain git, no third-party action.

**Repository settings** are set when the repository is made public (a private repository on a free plan has neither branch protection nor private vulnerability reporting); see point 3.

**Decided:**
1. **Conduct contact:** GitHub's *Report content* tool; the project publishes no email address. Commits use the maintainer's GitHub `noreply` address.
2. **Branch protection with one maintainer:** B-17 asks for "CI green + review required" on `main`, but GitHub does not let an author approve their own pull request. Until there is a second maintainer the maintainer keeps committing directly to `main`, so `main` is protected against force-pushes and deletion only; CI green and a review are required once pull requests from others are accepted (option (a) of the earlier choice, applied when contributions reopen).
3. **Public early, contributions suspended** (amended 2026-12-23: suspended with no date for reopening, instead of paused until release 1 is tested in practice; one maintainer cannot review outside changes). The repository goes public before release 1 is tested in practice, so a server installs and upgrades without credentials (B-113). Unless the maintainer reopens contributions: CONTRIBUTING, README and the release notes say so; pull requests are limited to collaborators (*Settings → General → Pull requests: Collaborators only*); issues stay open for bug reports and questions; Discussions stay off (an amendment of B-17's support channel until then). Settings at the switch: private vulnerability reporting on (SECURITY.md relies on it), secret scanning and push protection on, Actions approval required for all external contributors, `main` protected as in point 2. Before the switch, the whole history is scanned for secrets with gitleaks.

### B-113 Demo users and activity, one-script install on Ubuntu — Accepted (2026-12-21, requested by the developer for the first test server)

The first tests run on an Ubuntu server, where every role should be able to explore ManQI without configuring it first.

1. **`manqi seed --with-activity`** (`npm run seed -- --with-activity`, `src/server/seed/demo-activity.ts`): after the demo plant (B-37), loads:
   - **Accounts**, one per role and site, all with **one generated password** (20 characters, printed once, not temporary): `admin@example.com` (admin), `manager.riverside@example.com` and `manager.hillside@example.com` (managers), `tech.riverside@example.com`, `tech2.riverside@example.com` and `tech.hillside@example.com` (technicians), `requester@example.com` (requester, both sites). Invented names; `example.com` is reserved for examples.
   - **Work orders** in every status (open, overdue, in progress, on hold for parts, completed waiting for verification, verified, cancelled), with checklists, notes, labor, failure codes and parts used, and one reported by a technician without planning fields.
   - **Requests**: one converted into a work order, one rejected with a reason, one waiting for review.
   - **Spare parts** with stock in both sites, reorder points (some below, so low-stock shows) and links to assets.
   - **PM**: four templates, calendar schedules of which four fall within their lead time (the `pm.generate` job creates their work orders within a minute of the server running) and two later in the year, and a meter schedule on a forklift's hour counter.
   - **Sensors** with 48 hours of readings every 30 minutes (compressor temperature, pump pressure, forklift hours) and two rules; the compressor's temperature crosses its threshold, so its rule fires: one alert and one work order.
2. **Through the services, as the demo users.** Every record is created by the same service functions as the API, with the context of the demo user who would do it (the admin creates parts, the manager plans, the technician executes, the requester reports). Permissions, the state machine (B-02), completion rules (B-04), audit events and notifications all apply as in real use. Actions are back-dated through `ctx.now` (up to 30 days) so the work has a history; nothing is after the CLI's clock.
3. **When it loads:** only with the demo plant's sites present, no work orders, and none of the demo email addresses taken; otherwise it loads nothing and says why (exit code 1). The services open their own transactions, so unlike the demo plant it is not atomic: a failure part way leaves part of the demo. It is meant for throw-away test installations; the installer says how to start over.
4. **`deploy/install-ubuntu.sh`**: one script, run as root, that installs Docker Engine and the Compose plugin from Docker's repository, clones ManQI (or updates the clone), writes `.env` once with a random database password and the server's address, checks the host ports (a taken PostgreSQL port, published on 127.0.0.1 for administration only, moves to the next free one from 5433 in `.env`; a taken ManQI or MQTT port stops the install with the setting to change, since users and sensors connect to them; ports held by the installation's own containers are not conflicts), builds and starts the containers, waits for `/health`, and on an installation without users runs `manqi seed --with-activity`, saving the output to `demo-credentials.txt` (root only) in the install directory. `--no-demo` starts empty and prints the setup token instead. `--tls-cert`/`--tls-key` turn on built-in HTTPS through a generated `compose.override.yaml`. Running it again updates: fetch, rebuild, restart; data and `.env` are kept. Docker Compose as in OPERATIONS; no new service, container or dependency.
5. **Upgrades: `manqi-upgrade` and release tags** (decided by the developer 2026-12-21: installing and upgrading must be as simple as possible, so the repository goes public early, B-112). The installer writes `/usr/local/bin/manqi-upgrade`, which runs it again from the installation. `--ref` defaults to `latest`: the newest `v*` tag by version order, a pre-release (a tag with `-`) only while no release exists, `main` while there are no tags. A given `--ref` is remembered in `.install-ref` and followed by later upgrades. On an installation whose ManQI container is running, it first runs `manqi backup` with the running version and stops if that fails (`--no-backup` skips it). After checking out the version it continues with that version's own installer (once), so an upgrade runs the new installer. It records `installed`/`upgraded from X to Y`/`rebuilt X` with the time in `install-history.log`. Installed from a downloaded copy (`curl -fsSLO` from the repository, then `sudo bash`), not piped into a shell, so no command inside it can read the rest of the script. **The version shown** on *Admin → System* is the one in `package.json` (the image has no git history). It is set together with the release notes, before the tag: `npm version 1.0.0-rc.5 --no-git-tag-version`; a test fails while it differs from the newest heading of `RELEASE_NOTES.md` (added 2026-12-23: up to rc.4 every release showed 0.1.0). Between releases `main` shows the last one. **Replaced tags** are followed (`git fetch --force`, added 2026-12-23): the first test server, installed before the history was replaced on GitHub, could not upgrade because git refuses to overwrite a tag.
6. **`--data-dir DIR`: a separate data disk** (decided by the developer 2026-12-21, for a server with one disk for the system and one for data). Docker's `data-root` is set to `DIR/docker`, so the volumes (database, uploaded files, backups) move together and the compose files stay unchanged; `/opt/manqi` stays on the system disk. Images and build cache stay on the system disk: Docker 29 keeps them in containerd's store (`/var/lib/containerd`), which `data-root` does not move; they do not grow with use, and moving them would mean a second store to migrate. After every run the installer removes untagged (superseded) images with `docker image prune -f`. The fstab entry of the data disk uses `nofail`, so a missing disk does not stop the boot (the server stays reachable) while Docker still refuses to start (tested: disk missing at boot, then back). The installer refuses a folder on the root filesystem or on a mount missing from `/etc/fstab`, and adds `RequiresMountsFor=DIR` to `docker.service`, because Docker starting on an empty folder after a failed mount would create a new, empty database. Other keys of `daemon.json` are kept. When Docker already runs elsewhere, the data is copied with `rsync` while ManQI is stopped, Docker restarts on the new root, and the old folder is left for the admin to delete.
7. **`manqi-cert`: certificates from the organization's own CA** (decided by the developer 2026-12-21, after a manual certificate procedure on the first server proved too error-prone). `deploy/manqi-cert.sh`, installed as `/usr/local/bin/manqi-cert`, with three commands. `request` makes an RSA 2048 key in `/var/lib/manqi-cert` (root only; it never leaves the server) and a request for the host of `MANQI_PUBLIC_URL` (or `--name`), copies the request to the invoking user's home and prints the next steps with the user and name filled in; for an AD CS CA that is one `certreq -submit … manqi.csr manqi.cer manqi.p7b`, whose PKCS#7 output carries the whole chain. `install` reads a `.p7b` (DER, PEM, or base64 under a `CERTIFICATE` label as Windows tools write it), a `.pfx` (password asked, or `MANQI_PFX_PASSWORD`; OpenSSL's `-legacy` for older Windows exports) or PEM/DER certificates, finds the server certificate by its key (given, in the `.pfx`, or a waiting request, newest first), builds the chain to the root, and refuses before changing anything unless `openssl verify` passes with `-purpose sslserver` and the hostname, and the validity is at most 825 days (Apple's limit for TLS server certificates; `--force` overrides). The served chain is the server certificate and the intermediates, without the root. It keeps the old files, restarts the container, waits for `/health` over HTTPS and compares the served certificate's fingerprint; otherwise it restores the old files and restarts again. `status` shows the expiry date and whether ManQI serves that certificate. The installer's `--tls-cert` runs the same checks (`manqi-cert.sh prepare`), so a first install takes the `.p7b` directly and `--tls-key` is only needed for a PEM certificate whose key was made elsewhere. Only `openssl` and `curl`, already installed; no new dependency. ManQI itself does not warn about an expiring certificate yet (would need its own decision).

### B-114 More UI languages — Proposed (2026-12-23, requested by the developer; points 9 and 10 decided by the developer)

A-18 prepared the UI text for translation and B-01 left other languages out of release 1. This entry says how they are added, and amends both: release 1 has one language besides English (point 10).

**State before this work (2026-12-23):** `en.json` holds 1,293 messages (about 6,300 words, 28 with plural forms). Notifications are stored as `kind` and `params` (B-67), so they can be shown in any language. English only: the `t` that everything imports, the `'en'` date and number formats in the browser, most text in `src/server/pdf/` and the report titles in the routes, Web Push texts, and the server messages some screens show as they are (asset form fields, CSV import errors, sync rejections without a text of their own).

**Proposed:**
1. **Own helper, no library.** `createTranslator()` already does placeholders, plurals and numbers per locale. No new dependency.
2. **One file per language** in `src/shared/i18n/` with the keys of `en.json`, the reference. Tests fail on a missing or extra key, a placeholder that differs from English, or a plural category the language needs (`Intl.PluralRules`) and the message lacks. There is no silent fallback to English: a language ships complete.
3. **Language per user:** nullable `users.locale` (`text` + `CHECK` on the shipped languages), changed by the user for their own account. Null means the browser's language if ManQI has it, otherwise English. Signed-out pages (login, setup, request portal) use the browser's language and offer a picker, remembered on the device.
4. **Browser:** the dictionary is loaded before React renders, and changing the language reloads the page, so existing `t('key')` calls stay as they are. The language is also kept on the device, for starting offline. Dictionaries are built files, so the service worker caches them with the app shell (B-76). Dates and numbers use the same locale; time zones stay the site's. `<html lang>` follows the language (WCAG 3.1.1, B-13).
5. **Server:** the translator is passed as an argument, never held in a global, because requests of users with different languages overlap. PDFs use the language of the person who downloads them, Web Push the recipient's. With `users.locale` null, a PDF uses the request's `Accept-Language` and a push message English.
6. **Errors** are translated in the browser from stable codes. Validation issues and CSV import errors get a code and params next to `message`, which stays in English for API clients and logs. This only adds fields to the API.
7. **Stays English:** API codes and values, CSV and JSON exports (column names must import again), logs, CLI output and `audit_events` data.
8. **Not translated:** what users enter (asset names, lookups, templates, checklists, descriptions). It would need translation tables, editing screens and offline changes. A quick phrase (B-77) is inserted in the technician's language and is then ordinary note text.

**Decided:**

- **English is the primary language** (decided by the developer 2026-12-23): `en.json` is the reference every other language is translated from, and English is used when no other language applies (points 2 and 3).

9. **The second language is Italian** (decided by the developer 2026-12-23). The agent drafted `it.json`; a person who knows the trade in Italian must review it before UAT.
10. **When: before UAT** (decided by the developer 2026-12-23; the agent had recommended after 1.0). Release 1 has English and the second language of point 9. The locale plumbing and the second language are M16 tasks ahead of UAT; the rest is M17, after 1.0. PDFs, push messages and the server messages of point 6 are therefore still English in 1.0, a known limitation. Points 5 and 6 are implemented in M17.
11. **German, Spanish, French and Brazilian Portuguese too** (decided by the developer 2026-12-23, amends points 9 and 10): UAT runs in January 2027, so they are drafted before it and tested in it. **A language stays in 1.0 only if a person who knows the trade in it has reviewed it;** the others leave `LOCALES` (and so the pickers) before 1.0, and their file waits for a reviewer. One text per language: `pt` is Brazilian and also serves Portugal, `es` is neutral for Spain and Latin America. Migration `0026_more_locales` extends the `CHECK`.

**Done (2026-12-23), the plumbing:**
- **Stored** in `users.locale` (migration `0025_user_locale`), sent with the session user. `PUT /api/v1/auth/locale` (`{ "locale": "it" }`, any shipped language or null) changes the caller's own account only, with a `user.locale_change` audit event; the same value again writes nothing, so it needs no `op_id`.
- **In the browser** (`src/web/lib/language.ts`): the user's language, else the device's choice, else the browser's, else English. The user's language is applied while the session loads, before their pages show, and kept in `localStorage` for a start without a connection. On a shared device it is forgotten at the next check that finds nobody signed in, and the next user gets their own.
- **Pickers:** *Language* in the account area (*Same as the browser* and the languages in their own names; disabled offline) and on the sign-in, setup and request-portal pages. Choosing reloads the page, so text typed into a form on it is lost; the picker therefore sits above the form.
- **Typed decimals:** the free number fields of asset types accept a comma in every language but English.
- **Wide tables** scroll inside the page instead of widening it, and take the keyboard focus when they scroll: the longer Italian texts showed both gaps (work orders on desktop, reports at phone size).

The `users` migration and the offline start need human review (CLAUDE.md).
