# ManQI

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/flashmood69/manqi/actions/workflows/ci.yml/badge.svg)](https://github.com/flashmood69/manqi/actions/workflows/ci.yml)

ManQI is a self-hosted maintenance management system (CMMS) for small and medium plants. It runs
as one Node.js process with one PostgreSQL database, on a small server of your own.

![The work-order backlog of the invented demo plant](docs/images/work-orders.png)

- **Work orders** from request to verification: a request portal that needs no account,
  routing by site and category, priorities, assignment, checklists, labor, parts, photos,
  failure codes and PDF reports.
- **Preventive maintenance** by calendar or meter, with a forecast and compliance.
- **Assets** in a site hierarchy with custom fields, history, linked spare parts and QR labels.
- **Spare parts** with stock per site, reorder points and low-stock alerts.
- **A technician app** (installable web app) that keeps the day's work on the phone and works
  without a connection, then syncs.
- **Sensor data** over MQTT or REST, with rules that raise alerts and open work orders.
- **Several sites and four roles**, an audit log of every change, single sign-on (OIDC), daily
  backups and a full export.

> **Status:** feature-complete for its first release and in user acceptance testing. Read
> [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) before you use it in production.

## Quick start (Docker Compose)

You need Docker with Compose and Git.

```bash
git clone https://github.com/flashmood69/manqi.git
cd manqi
docker compose up -d --build
```

Open <http://localhost:3000>, then follow *First start* below. This is a try-out setup;
for a real installation (passwords, HTTPS, backups, updates) follow
[docs/OPERATIONS.md](docs/OPERATIONS.md); on an Ubuntu server one script installs and upgrades
everything ([Install on Ubuntu with one
script](docs/OPERATIONS.md#install-on-ubuntu-with-one-script)). To look around with invented
data, load the demo plant once: `docker compose exec manqi node src/server/cli.ts seed`
(add `--with-activity` for demo users of every role and sample work).

## First start: create the first administrator

On an empty database, ManQI prints a one-time setup token in its log (a warning starting with `First-run setup:`; with Compose, `docker compose logs manqi`). Open `/setup` on ManQI (with `npm run dev`: <http://localhost:5173/setup>), enter the token, your name, email and a password of at least 12 characters. You are then signed in as administrator. The token changes at every restart and stops working once the first account exists.

Alternatively, or to regain access when no administrator can sign in, create an administrator from the command line. It prints a temporary password that must be changed at first sign-in:

```bash
npm run manqi -- create-admin --email admin@example.com --name "Plant Admin"
```

With Compose: `docker compose exec manqi node src/server/cli.ts create-admin --email admin@example.com --name "Plant Admin"`.

## Docker Compose commands

`docker compose up -d --build` builds the ManQI image and starts it together with PostgreSQL 18. Data is kept in Docker volumes across restarts.

| Task | Command |
|---|---|
| See what is running | `docker compose ps` |
| Follow the app log (JSON lines) | `docker compose logs -f manqi` |
| Open a SQL prompt | `docker compose exec postgres psql -U manqi` |
| Stop and remove the containers, keep the data | `docker compose down` |
| **Delete everything, including the data** | `docker compose down -v` |

Without a `.env` file, Compose uses development defaults. For anything beyond a try-out, set at least `POSTGRES_PASSWORD` (letters and digits) and `MANQI_PUBLIC_URL` (the address users open ManQI with) in `.env`. All settings are described in [.env.example](.env.example).

## Other ways to run it

- **Without Docker for the app:** `npm run build:web`, then `npm start` serves the built app on port 3000 (PostgreSQL from `MANQI_DATABASE_URL`).
- **As a service:** a systemd unit ([deploy/manqi.service](deploy/manqi.service)) and a Windows service definition for WinSW ([deploy/manqi-winsw.xml](deploy/manqi-winsw.xml)); the full steps are in [docs/OPERATIONS.md](docs/OPERATIONS.md).
- **Command line:** `npm run manqi -- migrate` applies database migrations by hand (useful with `MANQI_AUTO_MIGRATE=false`).

## Documentation

| Document | Contents |
|---|---|
| [docs/PRD.md](docs/PRD.md) | Product requirements |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How ManQI is built: stack, database rules, API conventions, deployment, testing |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture and product decisions with their reasons |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Milestones and tasks |
| [docs/guides/](docs/guides/) | For users: [technician quick start](docs/guides/technician-quick-start.md), [manager guide](docs/guides/manager-guide.md), [admin guide](docs/guides/admin-guide.md) |
| [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md) | What each release contains (1.0.0 is a draft until it is tagged) |
| [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) | What release 1 does not do yet, or does more slowly than its targets |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Running ManQI: install (Docker, Linux, Windows Server), HTTPS, backups and restore, full export, upgrades, troubleshooting, and the features that need IT (request portal, push, MQTT) |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute |
| [CLAUDE.md](CLAUDE.md) | Working rules for contributors and coding agents |

## Development

Contributions are paused until release 1 has been tested in practice; bug reports as issues
are welcome ([CONTRIBUTING.md](CONTRIBUTING.md)). The steps below set up a development copy.

### Requirements

- **Node.js 26** or newer: <https://nodejs.org>
- **Docker** with Compose, for the PostgreSQL 18 database during development. Step-by-step guides: [Windows](docs/dev/docker-on-windows.md), [Linux](docs/dev/docker-on-linux.md).
- **PostgreSQL 18 client tools** (`pg_dump`) on `PATH`, or `MANQI_PG_DUMP` set to it: backups use it, and so do the backup integration tests. Linux: `postgresql-client-18` from the PostgreSQL apt repository. Windows: the PostgreSQL 18 installer with only *Command Line Tools*, or the zip of binaries from EnterpriseDB unpacked anywhere with its `bin` folder on `PATH`.
- **Git**

### Run it locally (development)

```bash
git clone https://github.com/flashmood69/manqi.git
cd manqi
npm ci
```

Create your local settings from the template. It already contains working development values.

```bash
cp .env.example .env
```

On Windows PowerShell use `Copy-Item .env.example .env`.

Start the database, then the app:

```bash
docker compose up -d postgres
npm run dev
```

Open <http://localhost:5173>. `npm run dev` runs the server (restarted when you change code, port 3000) and the Vite dev server (port 5173, with hot reload), which forwards `/api` and `/health` to the server. The database schema is migrated automatically at start-up. Stop with `Ctrl+C`, and stop the database with `docker compose stop` when you are done.

Check that everything is up: <http://localhost:5173/health/ready> should report `"status":"ready"`.

### Run the tests

PostgreSQL must be running (`docker compose up -d postgres`).

| Command | What it runs |
|---|---|
| `npm test` | Unit tests (fast, no database needed) |
| `npm run test:int` | Integration tests against PostgreSQL. Each test file gets its own database, copied from a migrated template; nothing is left behind. |
| `npm run check` | Everything required before a change is done: Biome (lint and format), `tsc`, unit tests with coverage, integration tests |
| `npm run test:e2e` | Browser tests with Playwright on the real server (desktop and phone sizes) |
| `npm run test:restore` | Backup and restore check: exports a seeded instance, restores it into empty databases and compares everything (needs `pg_dump`, `psql` and `pg_restore`) |

Before the first `npm run test:e2e`, install Playwright's browsers once:

```bash
npx playwright install chromium webkit
```

On Windows, Playwright's WebKit build needs a system library that is usually missing, so the iPhone/Safari project only runs on Linux, macOS and in CI. Desktop and phone-size Chromium run everywhere.

## Contributing, conduct and security

- [CONTRIBUTING.md](CONTRIBUTING.md): how to propose a change, the rules every change follows,
  and the sign-off every commit needs (Developer Certificate of Origin). **Contributions are
  paused** until release 1 has been tested in practice: pull requests are limited to the
  maintainer for now, bug reports as issues are welcome.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): the Contributor Covenant 2.1.
- [SECURITY.md](SECURITY.md): report vulnerabilities privately, never in public issues.
- Support is best effort through GitHub Issues, with no guaranteed response times.

ManQI is an independent open-source project. Its demo and test data are invented.

## License

[MIT](LICENSE). The third-party software a release contains, with its licenses, is listed in
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) (also in the Docker image and at
`/third-party-notices.txt` of a running ManQI).
