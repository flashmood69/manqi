# Contributing to ManQI

> **Contributions are suspended**, with no date for reopening. ManQI is maintained by one
> person, who cannot review outside changes. Pull requests are limited to the maintainer. Bug
> reports as GitHub issues are welcome, and the MIT License lets you change your own copy. The
> rules below apply to the maintainer's changes, and to everyone's if contributions ever reopen.

Thank you for helping. ManQI is a spare-time open-source project, kept small on purpose so
that one person can maintain it. That shapes what gets accepted, so please read this page
before you start on a change.

## Ways to help

| You want to… | Go to |
|---|---|
| Ask a question or discuss an idea | A GitHub issue |
| Report a bug | A GitHub issue: what you did, what you expected, what happened, the ManQI version, and how it runs (Docker or native, browser, phone) |
| Report a security problem | **Not an issue.** Follow [SECURITY.md](SECURITY.md) |
| Change code or docs | Not possible while contributions are suspended. Describe the change in an issue |

Support is best effort: there are no guaranteed response times (DECISIONS B-17).

## Before you write code

- **Talk first about anything larger than a fix.** Open an issue and describe
  the problem you want to solve. What ManQI does is written down in
  [docs/PRD.md](docs/PRD.md) and [docs/DECISIONS.md](docs/DECISIONS.md); a change of behavior
  starts as a change there.
- **Keep ManQI one process with few parts.** No new service, container, queue, cache, ORM or
  framework, and no npm dependency outside [ARCHITECTURE §3](docs/ARCHITECTURE.md). If one
  really seems necessary, propose it in an issue first. Every dependency, including the ones
  it pulls in, must be MIT, ISC, BSD, 0BSD, Apache-2.0, BlueOak-1.0.0, or MPL-2.0 used
  unmodified; never GPL, LGPL, AGPL, SSPL or BUSL.
- **Never put real data in the repository.** No organization's asset lists, names, plant
  layouts or screenshots of real installations. Demo and test data are invented.

## Set up

Follow *Run it locally* and *Run the tests* in the [README](README.md). Docker setup:
[Windows](docs/dev/docker-on-windows.md), [Linux](docs/dev/docker-on-linux.md). Single sign-on
can be tried against a local Keycloak ([docs/dev/oidc-keycloak.md](docs/dev/oidc-keycloak.md)).

## How to make a change

The working rules are in [CLAUDE.md](CLAUDE.md). They apply to every contribution, written by
hand or with a coding assistant; you remain responsible for code a tool writes for you. In
short:

1. Read the PRD requirements and decisions your change touches, and
   [ARCHITECTURE §6](docs/ARCHITECTURE.md) before any SQL or migration.
2. Write or extend the tests first: the normal case, a validation error, a permission denial,
   another site's data, and a repeated request.
3. Make the smallest change that passes. Business rules are pure functions in
   `src/shared/domain/`, fully covered by tests.
4. Run `npm run check` (it needs `docker compose up -d postgres`). For screen changes also run
   `npm run test:e2e`. After any dependency change run `npm run licenses` and commit
   `THIRD_PARTY_NOTICES`.
5. Update the docs that describe what you changed: user guides, OPERATIONS,
   `.env.example`, DECISIONS.

Never edit a migration that may already have been applied; add a new one.

## Sign off your commits (DCO)

ManQI does not ask for a contributor license agreement. Instead, every commit carries a
sign-off under the [Developer Certificate of Origin 1.1](https://developercertificate.org):
the line `Signed-off-by: Your Name <you@example.com>` at the end of the commit message. With
it you certify that you have the right to submit the change under ManQI's MIT License. If you
write code as part of your job, check that your employer allows it before you sign off.

Add the line with `git commit -s`. Use a name you are known by and an email you control;
GitHub's `noreply` address is fine. The CI check on pull requests fails for a commit without
a sign-off. To fix it:

```bash
git commit --amend -s --no-edit          # the last commit
git rebase --signoff main                # every commit of your branch
git push --force-with-lease
```

## Pull request checklist

- [ ] The change does what its issue or PRD requirement asks, and the tests cover it.
- [ ] `npm run check` passes; domain coverage is still 100 %; no test is skipped or weakened.
- [ ] New or changed routes call `authorize()`, lists filter by the user's sites, and both are
      tested with direct API calls.
- [ ] Business changes write audit events, and create and command endpoints accept `op_id`
      without duplicating on a retry.
- [ ] Migrations are new files and follow ARCHITECTURE §6.
- [ ] No new dependency outside the budget; `THIRD_PARTY_NOTICES` is current.
- [ ] No secrets and no real personal or plant data in code, tests or screenshots.
- [ ] Docs are updated.
- [ ] Every commit is signed off.

Changes to sign-in, sessions or permissions, offline sync, migrations, sensor rules, file
uploads, backups, or anything that deletes data get a closer review.

## Code of conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

ManQI is released under the [MIT License](LICENSE), and your contributions are accepted under
the same license.
