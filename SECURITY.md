# Security policy

## Supported versions

Only the latest release of ManQI receives security fixes. Upgrade to it before you report a
problem, and keep installations up to date (OPERATIONS.md, *Upgrading*): rebuilding the Docker
image also picks up the security updates of its base image.

| Version | Security fixes |
|---|---|
| Latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Report them privately through GitHub: on the repository's **Security** tab, choose
**Report a vulnerability**. Only the maintainers can see the report.

Please include:

- the ManQI version and how it runs (Docker Compose or native, behind which reverse proxy);
- what an attacker can do, and what access they need first (none, request portal, signed-in
  user with which role, API key);
- the steps to reproduce it, ideally against a fresh installation with invented data.

Never send real data from a production installation.

## What happens next

- The maintainers aim to acknowledge a report within **14 days**. ManQI is a spare-time
  project, so there is no guaranteed response time.
- The fix ships in the next release, together with a GitHub security advisory. Tell us whether
  and how you want to be credited.
- Please give us a reasonable time to release the fix before you publish details.

## Scope

In scope: ManQI's own code, its Docker image as built from this repository, and the defaults
of `compose.yaml` and `.env.example`.

Out of scope:

- installations that ignore the setup in `docs/OPERATIONS.md`, for example ManQI served on the
  internet without HTTPS, or the request portal published without the reverse-proxy
  allow-list;
- vulnerabilities in a dependency, PostgreSQL, Node.js or the base image that ManQI does not
  make reachable. Report those to their project; tell us if you found a way to reach one
  through ManQI.
