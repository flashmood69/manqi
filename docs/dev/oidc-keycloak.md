# Trying Single Sign-On Locally — Keycloak and Microsoft Entra ID

| Field | Value |
|---|---|
| Audience | ManQI developers testing OIDC single sign-on by hand (M15) |
| Needs | Docker Desktop (see [docker-on-windows.md](docker-on-windows.md)), ManQI running locally |
| Decisions | [A-12](../DECISIONS.md), [B-103](../DECISIONS.md) |
| Last updated | 2026-12-19 |

The automated tests use a small mock provider (`tests/integration/oidc-provider.ts`). This guide
is for trying the real thing on a development PC that is not joined to a domain and has no
corporate identity provider: a throw-away **Keycloak** in Docker, and optionally a free
**Microsoft Entra ID** tenant. Use only invented demo users.

## 1. Run ManQI with a public URL that matches the browser

The redirect URI ManQI sends to the provider is `MANQI_PUBLIC_URL` + `/api/v1/auth/oidc/callback`.
It must be the address you open in the browser:

| How you run ManQI | Set in `.env` | Redirect URI to register |
|---|---|---|
| `npm run dev` (Vite on port 5173) | `MANQI_PUBLIC_URL=http://localhost:5173` | `http://localhost:5173/api/v1/auth/oidc/callback` |
| `npm run build:web` + `npm start` | nothing (default `http://localhost:3000`) | `http://localhost:3000/api/v1/auth/oidc/callback` |

Restart ManQI after changing `.env`. Sign in as the local administrator first; it always keeps
working, with or without SSO.

## 2. Start Keycloak

```powershell
docker compose -f compose.keycloak.yaml up -d
```

The first start downloads the Keycloak image and takes a minute. Then open
<http://localhost:8080> and sign in with `admin` / `admin`. Keycloak listens on
`127.0.0.1` only. `compose.keycloak.yaml` is for development only; it is not part of
`compose.yaml`.

## 3. Create a realm, a client and test users

1. **Realm:** top-left realm menu → *Create realm* → name `manqi` → *Create*.
   The issuer URL is then `http://localhost:8080/realms/manqi`.
2. **Client:** *Clients* → *Create client*:
   - *Client type* `OpenID Connect`, *Client ID* `manqi` → *Next*.
   - *Client authentication* **On**, *Standard flow* **On**, *Direct access grants* Off → *Next*.
   - *Valid redirect URIs*: the redirect URI from step 1 (you may add both). Leave *Web
     origins* empty → *Save*.
   - Tab *Advanced* → *Proof Key for Code Exchange Code Challenge Method* `S256` → *Save*
     (optional: ManQI always sends PKCE; this makes Keycloak require it).
   - Tab *Credentials*: copy the *Client secret*.
3. **Users** (*Users* → *Create new user*), all invented:

   | Username | Email | Email verified | Use it to test |
   |---|---|---|---|
   | `tess` | `tess.tech@example.test` | On | Matching an existing ManQI user |
   | `nina` | `nina.new@example.test` | On | Auto-provisioning (no ManQI account) |
   | `uma` | `uma.unverified@example.test` | **Off** | The unverified-email refusal |

   For each: tab *Credentials* → *Set password* (any password, *Temporary* Off).

## 4. Configure ManQI

1. In ManQI as administrator, create the user `tess.tech@example.test` (*Admin → Users*), any
   role and site.
2. *Admin → Single sign-on*:
   - *Allow sign-in with this provider*: on; *Button label*: `Keycloak`.
   - *Issuer URL*: `http://localhost:8080/realms/manqi` → *Test discovery* should say
     "The provider answered". (Plain `http` is accepted only for `localhost`.)
   - *Client ID*: `manqi`; *Client secret*: the secret from step 3 → *Save*.
   - Check that the *Redirect URI* shown on the page is the one you registered.

## 5. Manual test steps

Use a private browser window for each sign-in, or sign out of Keycloak in between
(<http://localhost:8080/realms/manqi/account> → *Sign out*), because signing out of ManQI does
not sign you out of Keycloak (B-103 point 8).

1. **Happy path.** Sign out of ManQI. The sign-in page shows *Sign in with Keycloak* above the
   password form. Click it, sign in as `tess` → you land in ManQI as Tess. In *Admin → Users*,
   Tess shows *Linked to a single sign-on account*. *Admin → Audit log* shows `user.sso_link`
   and `auth.login`.
2. **Return path.** Signed out, open `/work-orders` → the sign-in page → SSO → you land on
   `/work-orders`.
3. **Email change after linking.** In Keycloak change Tess's email to another ManQI user's
   email. Sign in as `tess` again → still Tess (the link is by issuer + subject). Change it back.
4. **No account.** Sign in as `nina` → "There is no ManQI account for your email address."
5. **Auto-provisioning.** Turn on *Create accounts for new users*, role *Technician*, allowed
   domain `example.test`, save. Sign in as `nina` → signed in with no sites; *Admin → Users*
   shows her as Technician; the audit log shows `user.create` (`via: sso`). Assign her a site.
6. **Unverified email.** Sign in as `uma` → "The sign-in service has not verified your email
   address." Turn on *Trust email addresses without "email_verified"* → she can sign in (or
   gets an account, with auto-provisioning on). Turn it off again.
7. **Disabled user.** Disable Tess in ManQI, sign in as `tess` → "Your ManQI account is
   disabled." Enable her again.
8. **Unlink.** *Admin → Users* → *Unlink* on Tess → audit `user.sso_unlink`; her next SSO
   sign-in links again by email.
9. **Provider down.** `docker compose -f compose.keycloak.yaml stop`. The sign-in page still
   shows the button, and the local administrator can still sign in with a password. Clicking
   the button:
   - right after earlier sign-ins (ManQI has cached the provider's discovery for up to an
     hour): the browser goes to Keycloak and shows its own connection-error page; go back to
     the sign-in page;
   - after restarting ManQI (empty cache): "Single sign-on is not available right now", and
     the server log has `SSO provider not reachable`.

   Start Keycloak again (`docker compose -f compose.keycloak.yaml start`).
10. **Always ask for the password.** Turn on *Always ask for the provider password*: every SSO
    sign-in shows Keycloak's password page, even when you are still signed in there.
11. **SSO off.** Turn off *Allow sign-in with this provider*: the button disappears and the
    sign-in page is the same as before M15.
12. **Logs.** In the server log, the callback line shows `/api/v1/auth/oidc/callback?[REDACTED]`
    and no code, state, token or secret appears anywhere.

When done: `docker compose -f compose.keycloak.yaml down` (add `-v` to delete the realm and
users).

## 6. Microsoft Entra ID (optional)

A free Entra tenant (for example a Microsoft 365 developer tenant or a new Azure account)
works with `http://localhost` redirect URIs; Entra allows plain `http` only for `localhost`.

1. Entra admin center → *Identity → Applications → App registrations* → *New registration*:
   - *Name* `ManQI (dev)`, *Supported account types* **Accounts in this organizational
     directory only** (single tenant).
   - *Redirect URI*: platform **Web**, the redirect URI from step 1 (for example
     `http://localhost:3000/api/v1/auth/oidc/callback`). Add the other port later under
     *Authentication* if you need both.
2. *Overview*: copy the *Application (client) ID* and the *Directory (tenant) ID*.
3. *Certificates & secrets* → *New client secret* → copy its **Value** (shown once).
4. *Token configuration* → *Add optional claim* → token type **ID** → `email` → *Add* (accept
   the Microsoft Graph `email` permission it proposes). Without it the ID token often has no
   email and ManQI answers "The sign-in service did not send an email address".
5. *API permissions*: `openid`, `email` and `profile` (Microsoft Graph, delegated) are enough.
6. Test users (*Users → New user*) need an **Email** value in their contact info; use invented
   names in your test tenant.
7. In ManQI, *Admin → Single sign-on*:
   - *Issuer URL*: `https://login.microsoftonline.com/<tenant id>/v2.0` (the tenant-specific
     URL; `common` and `organizations` do not work, because the ID token's issuer names the
     tenant).
   - *Client ID*: the application ID; *Client secret*: the secret value.
   - Turn on **Trust email addresses without "email_verified"**: Entra does not send
     `email_verified`, so without it every Entra sign-in is refused as unverified. Do this only
     for a tenant whose email addresses you control.

Then repeat the manual test steps above with Entra users.
