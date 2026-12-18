# ManQI Operations Guide

> **Draft.** This guide is completed in milestone M14 (install, TLS, upgrade, backup and restore,
> full export, an existing PostgreSQL server, troubleshooting). For now it covers publishing the
> request portal, real-time updates behind a reverse proxy, push notifications and installing the app. Running ManQI locally and with Docker Compose is described in `README.md`.

## Publishing the request portal

The request portal lets people report a problem **without an account**: they scan the QR label on
an asset or location, fill in a short form, and get a reference number and a link to follow
their report (DECISIONS B-05, B-27, B-28, B-45). "Without an account" does not have to mean
"from the internet". Pick the setup that fits your network; ManQI itself has no switch for it.

| Setup | How people report | What IT does |
|---|---|---|
| [1. Intranet only](#setup-1-intranet-only) | Company PCs, a shared tablet or kiosk, phones on company Wi-Fi | Nothing extra |
| [2. Guest Wi-Fi](#setup-2-guest-wi-fi) | Any phone joins the guest Wi-Fi and scans the label | A reverse proxy that the guest network can reach, publishing only the portal paths |
| [3. Portal on the internet](#setup-3-portal-on-the-internet) | Any phone, any network | A reverse proxy on the internet publishing only the portal paths |

### In ManQI, for every setup

1. **Switch the portal on per site.** *Admin → Sites → Edit* a site, section *Request portal*:
   - *Take reports through the request portal*: scanned labels of this site's assets open the
     report form.
   - *Also take reports without a scanned label (/request)*: anyone who opens `/request` can
     report for this site. Leave it off unless you need it: a label proves that the reporter
     stood in front of the asset, a link does not.
   - *PIN for reports without a label* (optional, 4–8 digits): asked on `/request` before the
     form and the asset search. A PIN on a poster protects little; the label is the real check.
2. **Add work categories** (*Admin → Lookups → Work categories*), e.g. Mechanical, Electrical,
   Plumbing, Building, Other. Reporters see their labels, so use plain words. With categories,
   choose who reviews each one under *Admin → Request routing*; without, every request goes to
   the site's managers.
3. **Print the labels** (*Assets → Print labels*) only **after** `MANQI_PORTAL_URL` is set as
   below: the address is printed into every QR code, and changing it later means reprinting.

### The portal paths

Everything a reporter without an account needs is under these paths. Nothing else answers
without a session (ManQI's own tests check this), so one allow-list in the proxy is enough.

| Path | What it is |
|---|---|
| `/request` | The form without a scanned label |
| `/a/*` | Where a scanned label lands (`/a/<ASSET-CODE>?k=<signature>`) |
| `/r/*` | The reporter's status page (`/r/<token>`) |
| `/api/v1/public/*` | The portal's API (rate limited per client address) |
| `/assets/*` | The web app's files (code, styles, icons; no data) |

Do **not** publish anything else, in particular not `/`, `/login`, `/api/v1/*` outside
`/api/v1/public/`, or `/health`. The portal pages work without them: a visitor who scans a label
behind such a proxy simply gets the report form.

`/assets/*` also matches the addresses of ManQI's internal asset pages (`/assets/<id>`). Through
the portal they only return the empty web app: their data comes from `/api/v1/assets`, which is
not published.

Keep the path exactly as the browser sent it (the examples below do). ManQI does not resolve `..`
segments, so a path that the proxy reads as allowed cannot reach another route.

### Environment variables

Set them in `.env` (Docker Compose or a native install) or the service's environment, then
restart ManQI.

| Variable | Setup 1 | Setups 2 and 3 |
|---|---|---|
| `MANQI_PUBLIC_URL` | The address staff use, e.g. `https://manqi.intranet.example` | The same |
| `MANQI_PORTAL_URL` | Leave unset (labels use `MANQI_PUBLIC_URL`) | The proxy's address as reporters reach it, e.g. `https://report.example.com` |
| `MANQI_TRUST_PROXY` | Leave unset | The proxy's address **as ManQI sees it** (see below) |

`MANQI_PORTAL_URL` is printed into QR labels and status links. Its origin is also accepted by
ManQI's cross-site request check, for `/api/v1/public/*` only.

**`MANQI_TRUST_PROXY`** lists the reverse proxies whose `X-Forwarded-For` header ManQI believes
(IP addresses or CIDR ranges, comma-separated, e.g. `10.0.0.5` or `10.0.0.5,192.168.10.0/24`).
Without it, every request seems to come from the proxy, and the portal's limit of 5 reports per
hour per address would block all reporters together after the fifth report. Do not list
addresses that clients can reach directly: whoever ManQI trusts can choose the address it logs
and limits.

To find the right value, start ManQI **without** `MANQI_TRUST_PROXY`, open
`https://<portal address>/request` through the proxy, and read `remoteAddress` in the
`incoming request` line of ManQI's log (`docker compose logs manqi`, `journalctl -u manqi`, or
the WinSW log on Windows). That is the address to trust. With Docker Compose it is usually the
Docker network's gateway (e.g. `172.18.0.1`) rather than the proxy host's own address.

### Setup 1: intranet only

Nothing to install. Switch the portal on for the sites that need it and print the labels. Phones
on company Wi-Fi, company PCs and a kiosk tablet open the labels with `MANQI_PUBLIC_URL`. Staff
who scan a label while signed in go straight to the asset (Technicians, Managers, Admins of the
site) or to the in-app report form (Requesters).

### Setup 2: guest Wi-Fi

Visitors' phones join the guest network, which must not reach ManQI itself. Put a reverse proxy
where the guest network can reach it, configure it with one of the
[allow-lists below](#reverse-proxy-allow-lists), and let the guest network reach only the proxy
(firewall: guest VLAN → proxy, port 80/443). Set `MANQI_PORTAL_URL` to the proxy's address as
guests reach it, for example `http://report.guest.example` or `https://report.guest.example`,
and `MANQI_TRUST_PROXY` as described above.

A firewall alone cannot do this: it sees addresses and ports, not paths, so it would publish
ManQI's sign-in page and API to the guest network as well.

### Setup 3: portal on the internet

Same as setup 2, with the proxy on the internet (DMZ) and a public DNS name, e.g.
`report.example.com`. Use **HTTPS** with a valid certificate (Caddy obtains one by itself;
nginx and IIS need one installed). ManQI and its database stay on the internal network; only the
proxy can reach ManQI's port.

### Reverse-proxy allow-lists

Replace `manqi.internal:3000` with the address and port at which the proxy reaches ManQI, and
`report.example.com` with the portal's name. Each example publishes the five portal paths and
answers `404` to everything else.

#### Caddy

```caddy
report.example.com {
	# ManQI request portal only (DECISIONS B-27).
	@portal path /request /a/* /r/* /api/v1/public/* /assets/*
	handle @portal {
		reverse_proxy manqi.internal:3000
	}
	handle {
		respond 404
	}
}
```

Caddy gets and renews the HTTPS certificate itself and sends `X-Forwarded-For`.

#### nginx

```nginx
server {
    listen 443 ssl;
    server_name report.example.com;
    ssl_certificate     /etc/ssl/report.example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/report.example.com/privkey.pem;

    # ManQI request portal only (DECISIONS B-27).
    location ~ ^/(request$|a/|r/|api/v1/public/|assets/) {
        # No URI after the address: the path is passed on exactly as the browser sent it.
        proxy_pass http://manqi.internal:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        return 404;
    }
}
```

#### IIS (URL Rewrite + Application Request Routing)

Install the **URL Rewrite** and **Application Request Routing** modules. In IIS Manager, select
the server, open *Application Request Routing Cache → Server Proxy Settings*, tick *Enable
proxy*, and keep *Preserve client IP in the following header: X-Forwarded-For*. Then create a
site for `report.example.com` (with its HTTPS binding and certificate) and put this `web.config`
in its folder:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
        <!-- ManQI request portal only (DECISIONS B-27). -->
        <rule name="ManQI request portal" stopProcessing="true">
          <match url="^(request$|a/|r/|api/v1/public/|assets/)" />
          <!-- UNENCODED_URL: the path and query exactly as the browser sent them. -->
          <action type="Rewrite" url="http://manqi.internal:3000{UNENCODED_URL}"
                  appendQueryString="false" />
        </rule>
        <rule name="Everything else" stopProcessing="true">
          <match url=".*" />
          <action type="CustomResponse" statusCode="404" statusReason="Not Found"
                  statusDescription="Not found" />
        </rule>
      </rules>
    </rewrite>
  </system.webServer>
</configuration>
```

### Checking the setup

From a device on the network the portal is published to (a phone on mobile data for setup 3):

| Open | Expected |
|---|---|
| `https://report.example.com/api/v1/public/form` | `200` with the sites that take reports without a label |
| `https://report.example.com/request` | The report form (or "not available here" when no site takes reports without a label) |
| A printed label (scan it) | The report form with the asset filled in |
| `https://report.example.com/` and `/login` | `404` from the proxy |
| `https://report.example.com/api/v1/sites` | `404` from the proxy |
| `https://report.example.com/health` | `404` from the proxy |

Then send a test report, check that it appears under *Requests* in ManQI, open its status link,
and reject it with the reason "Test". Finally send six reports in a row from one phone: the sixth
must be refused ("Too many reports from this connection"), and a report from a second phone must
still be accepted. If the second phone is refused too, `MANQI_TRUST_PROXY` is not set to the
address ManQI sees.

### Notes

- **Signed-in staff behind the portal address.** A session belongs to the internal address, so
  staff who scan a label that points to the portal get the report form, with a *Staff: open in
  ManQI* link that takes them (through sign-in) to the asset at `MANQI_PUBLIC_URL`. The in-app
  scanner (milestone M10) will read the asset code from any label address, so technicians using
  it are not affected.
- **The `Host` header.** The nginx example passes the portal's host name on to ManQI, Caddy does
  so by default, and IIS sends ManQI's own address. Either works: ManQI accepts the portal's
  origin for `/api/v1/public/*` only, and the proxy does not let anything else through.
- **A photographed label** can be misused from anywhere. The per-address limit, rejection by a
  manager and, if needed, reprinting the labels with a new label secret are the answers
  (DECISIONS B-28). Reprinting also ends old status links (DECISIONS B-45).
- **Reporting by email** is not part of release 1 (DECISIONS B-27).

## Real-time updates behind a reverse proxy

Open ManQI pages update by themselves when someone else changes a record (ARCHITECTURE §13,
DECISIONS B-66). Each signed-in browser tab keeps one long request open to
`/api/v1/events` (Server-Sent Events). A reverse proxy in front of the staff address
(`MANQI_PUBLIC_URL`) must pass it through:

- **No buffering.** ManQI sends `X-Accel-Buffering: no`, which nginx honours; Caddy and IIS
  stream such responses by default. Response compression must not hold events back: leave
  `text/event-stream` out of compression rules.
- **Long read timeout.** ManQI sends a keep-alive line every 25 seconds, so a read timeout of at
  least 60 seconds is enough (nginx's default `proxy_read_timeout` is 60 s). When the
  connection drops anyway, the browser reconnects after 5 seconds and refetches what is on
  screen, so nothing is missed.
- **HTTP/2 to the browser** is recommended. Over HTTP/1.1 a browser opens at most six
  connections per site, and each open ManQI tab holds one, so more than about five tabs of
  ManQI in one browser can stall. A proxy that speaks HTTP/2 to browsers removes this limit.

ManQI also keeps one extra PostgreSQL connection open (`application_name` `manqi-events`) that
listens for changes. If it drops, for example while PostgreSQL restarts, ManQI reconnects by
itself and every open page refetches its data.

## Push notifications

ManQI can send notifications (work assigned, Critical work, sensor alerts, new requests, low stock, …) to
phones and computers as Web Push (DECISIONS B-11, B-68). Every user turns it on per device under
*Notifications → Push on this device* and chooses which events to push. The in-app list always
shows everything, so push is a convenience, never the only channel.

- **Turn it on for the server.** Push services require a contact for the sender: set
  `MANQI_PUSH_CONTACT` to a `mailto:` address of the team that runs ManQI (or an https page).
  With an https `MANQI_PUBLIC_URL` it is used by default. Without either, push is off and the
  start-up log says so.
- **HTTPS is required** for push in browsers (except on `localhost` during development).
- **Outgoing connections.** ManQI's server must reach the browsers' push services over HTTPS
  (port 443): `fcm.googleapis.com` (Chrome, Android), `*.push.services.mozilla.com` (Firefox),
  `*.push.apple.com` (Safari, iPhone, iPad) and `*.notify.windows.com` (Edge). ManQI sends to
  no other address.
- **iPhone and iPad** receive push only when ManQI is added to the home screen (iOS 16.4 or
  newer, see *Installing the app* below); otherwise iOS users rely on the in-app list.
- **Shared devices.** Push belongs to the session that turned it on: signing out stops it on
  that device, and the next user gets only their own notifications after turning push on.
- **Keys.** ManQI creates its push keys at first start and keeps them in the database (setting
  `push.vapid`). Restoring a backup keeps them; deleting them would make every device turn push
  on again.

## Installing the app

ManQI is an installable web app (PWA, DECISIONS B-76): no app store is needed.

- **HTTPS is required** (except on `localhost`). Over plain http the browser neither installs
  the app nor runs its service worker; ManQI still works as a website.
- **Android, Chrome or Edge on a computer:** the account area (sidebar, or *More* on phones)
  shows *Install app* when the browser allows it; the browser's own menu (*Install app* /
  *Add to Home screen*) works too.
- **iPhone and iPad:** the account area says how: *Share → Add to Home Screen*. Installing is
  what enables push on iOS.
- **Updates** need no action: every release ships a new service worker that replaces the
  cached app files the next time ManQI is opened online. A reverse proxy that caches responses
  must keep `/sw.js`, `/index.html` and `/manifest.webmanifest` uncached (ManQI sends them
  with `Cache-Control: no-cache`).
- **Scanning labels in the app** (*Scan QR*) uses the camera, which also needs HTTPS. The
  browser asks once for permission; if it was refused, the page explains how to allow it, and
  the asset code can always be typed instead. iPhones and iPads decode with a WebAssembly file
  that ManQI serves itself; no internet access is needed (DECISIONS B-78).
- **Offline:** the installed app opens without a network, but shows data only when online
  until offline work arrives (milestone M11).

## Connecting sensors over MQTT

ManQI takes sensor readings over REST and MQTT; the formats are in [contracts/iot.md](contracts/iot.md). Choose one MQTT mode with `MANQI_MQTT_MODE` (DECISIONS B-91):

| Mode | What runs | Who controls access |
|---|---|---|
| `embedded` (default) | ManQI's own broker on port 1883 (`MANQI_MQTT_PORT`) | ManQI: each device signs in with an API key (*Admin → API keys*): user name = the key's 8-character prefix, password = the whole key. It may publish only for assets of the key's sites. |
| `external` | ManQI connects to your Mosquitto, HiveMQ or EMQX (`MANQI_MQTT_URL`, `MANQI_MQTT_USERNAME`, `MANQI_MQTT_PASSWORD`) as client `manqi` and subscribes to `<prefix>/#` | **Your broker.** ManQI cannot tell devices apart here: anything published under the prefix is accepted for any configured asset of any site. Restrict publishing under the prefix to trusted gateways in the broker's ACLs. |
| `off` | No MQTT | REST ingestion still works. |

- **TLS.** With `MANQI_TLS_CERT_FILE` and `MANQI_TLS_KEY_FILE` set, the embedded broker listens **only with TLS**, on 8883 (`MANQI_MQTTS_PORT`); the plain port stays closed, because API keys are MQTT passwords. Without certificates, keep port 1883 inside the plant network (or behind a proxy that terminates TLS). With Docker Compose, publish the port you use (`MANQI_MQTT_HOST_PORT`, default 1883).
- **Firewall.** Open the MQTT port only to the networks where gateways are.
- **Is it working?** `/health/ready` reports `mqtt: error` while the embedded broker is not listening or the external broker is unreachable. *Admin → API keys → Ingest report* shows what each key's devices sent and why readings were refused; the external broker's report is kept under the name `external` (shown by the admin page in M14). Reports start empty after a restart.
- **Testing a gateway setup.** `npm run simulate -- --url https://manqi.example.com --key mq_… --mqtt mqtt://manqi.example.com:1883 --assets PUMP-03:pressure,temperature` sends a reading per sensor every minute, alternately over REST and MQTT, and prints what ManQI answered (REST) or published (MQTT). Configure the assets and sensors first, in the key's sites; refused readings appear in the key's *Ingest report*. Without `--mqtt` it uses REST only; `--count 10 --interval 5` sends ten rounds five seconds apart. The key is never printed.
- **QoS.** Use QoS 1 for readings that must not be lost: ManQI acknowledges a message only after storing it, and asks for it again (by reconnecting) when storing failed. With the external broker, its persistent session keeps QoS 1 messages while ManQI restarts.

## PDF reports

Work-order lists, single work orders, PM compliance, MTTR, technician workload and asset history
print as A4 PDFs (*Export PDF*, and *Print report (PDF)* on a work order; DECISIONS B-16, B-75).

- **Installation name.** The header of every report starts with `MANQI_INSTALLATION_NAME`
  (default "ManQI"), e.g. `MANQI_INSTALLATION_NAME=Plant maintenance`. Restart after changing it.
- **At most 2,000 rows.** Longer lists print their first 2,000 rows with a note on every page;
  use the CSV export (or narrow the filters) for all rows.
- **Photos.** A work order prints up to 12 JPEG or PNG photos as thumbnails; others are counted
  ("n more photos in ManQI"). A damaged image is left out rather than failing the report (the
  log says "Work-order PDF rendered without its photos").
- Times in the header are UTC; dates in tables are site days, as on screen.
