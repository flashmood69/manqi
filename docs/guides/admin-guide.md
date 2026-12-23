# ManQI admin guide

This guide is for the ManQI administrator, after ManQI is installed. It covers what you set up
in the app and what you check from time to time. Next to it are the
[technician quick start](technician-quick-start.md) and the [manager guide](manager-guide.md).

Installing, HTTPS, backups and restores on the server, upgrades and troubleshooting are in the
[Operations guide](../OPERATIONS.md). This guide links to it instead of repeating it.

## What each role may do

Administrators work on every site. Everyone else works only on the sites you give them.

| Area | Administrator | Manager | Technician | Requester |
|---|:-:|:-:|:-:|:-:|
| Users, sites, API keys, single sign-on, system and backups | yes | – | – | – |
| Lookups and asset types | yes | yes | – | – |
| Assets and QR labels | yes | yes | view | name and code only, to report |
| Report a problem (work request) | yes | yes | yes | yes, sees own requests |
| Review requests, request routing | yes | own sites | view | – |
| Create work orders | yes | yes | corrective only | – |
| Assign, plan, cancel, verify work orders | yes | yes | – | – |
| Do the work (start, notes, labor, parts, complete) | yes | yes | work assigned to them | – |
| PM, parts catalog and stock, sensors and rules | yes | yes | view | – |
| Reports and exports | yes | yes | site dashboard and own workload | – |
| Audit log | yes | own sites | – | – |

## Set up a new installation

### 1. Sign in and look at the System page

You create the first administrator on the *Set up ManQI* page with the setup token from the
server log, or with the `create-admin` command. Both are described in
[First sign-in](../OPERATIONS.md#first-sign-in).

The administration pages are under *Admin* in the sidebar (on a phone: *More → Admin*). The
*Administration* page lists one card per area.

Open *Admin → System* first. Under *Status* check:

- *ManQI version* and *Database*. If it says a migration is pending, restart ManQI or run
  `manqi migrate`.
- *Data directory*: the free space on the disk and the uploaded files.
- *MQTT*: *Running*, or off if your installation does not use MQTT.
- *Background jobs*: *Last check* should be recent. *Not running* means the jobs have stopped.
- *Jobs*: the *Last run* and *Status* of each job.

Under *Database backups* check that *pg_dump* shows its version and "ready". If it is not
found or too old, the server needs the PostgreSQL client tools: see
[Backups](../OPERATIONS.md#backups).

To use ManQI in another language, choose *Language* under your name in the sidebar (on a phone:
under *More*): English, German, Spanish, French, Italian or Brazilian Portuguese. Every user
chooses their own; without a choice ManQI follows the browser. PDFs, push
notifications and some error messages are in English only.

To change your own password later, use *Change password* under your name in the sidebar (on a
phone: under *More*).

### 2. Sites

A site is a plant or location. Every asset, work order and user (except administrators)
belongs to sites.

1. *Admin → Sites → Add site*.
2. Enter *Code* (for example `NORTH`; letters, digits, `_` and `-`, up to 32 characters),
   *Name* (for example "North plant") and *Time zone* (an IANA name such as `Europe/Rome`, or
   `UTC`).
3. *Save*.

Dates and times of a site's records are shown in the site's time zone. You can change a site's
code later. *Archive* hides a site; *Show archived* lists it again so you can *Restore* it.

**Request portal.** The portal lets people without an account report a problem by scanning an
asset's QR label. Its settings appear when you *Edit* a site, under *Request portal*:

- *Take reports through the request portal*: scanned labels of this site's assets open the
  report form.
- *Also take reports without a scanned label (/request)*: anyone who opens `/request` can
  report for this site. Leave it off unless you need it.
- *PIN for reports without a label (optional)*: 4 to 8 digits, asked on `/request`. Once a PIN
  is set, you can type a new one or choose *Remove the PIN*.

The portal is off for every site until you turn it on. How to make the portal reachable, and
when to print labels, is in [Publishing the request portal](../OPERATIONS.md#publishing-the-request-portal).

### 3. Users

1. *Admin → Users → Add user*.
2. Enter *Name*, *Email* and *Role*: *Administrator*, *Manager*, *Technician* or *Requester*.
3. Under *Sites*, tick the sites the user works on. Administrators work on every site, so the
   form shows no sites for them.
4. Type a *Temporary password* (at least 12 characters), or choose *Generate*.
5. *Save*, and give the password to the user.

At the first sign-in the user sees "Your password is temporary" and must choose their own
password before doing anything else. ManQI sends no email.

On the user list:

- *Set password* gives a user a new temporary password, for example when they forgot theirs.
  The user is signed out everywhere and must choose a new password at the next sign-in.
  The sign-in page tells users to ask an administrator for this.
- *Disable* signs the user out and stops them from signing in. The list shows *Active* users
  by default: choose *Disabled* or *All* under *Status* to find them again, then *Enable*.
- Users with a temporary password are marked *Temporary password* in the *Status* column.

Two rules protect you from locking yourself out:

- You cannot disable your own account or change your own role.
- At least one enabled administrator must remain. ManQI refuses the change with "At least one
  enabled administrator must remain."

Give every person their own account. Do not share accounts: the audit log records who did
what by account. If no administrator can sign in any more, use `create-admin` as described in
[First sign-in](../OPERATIONS.md#first-sign-in).

### 4. Import from CSV

For many records at once, use *Import CSV*. It is on these pages:

| What | Where | Columns |
|---|---|---|
| Sites | *Admin → Sites* | `code`, `name`, `time_zone` |
| Users | *Admin → Users* | `email`, `name`, `role`, `sites` (site codes separated by `\|`, empty for administrators) |
| Parts | *Parts*, next to *Catalog* | `code`, `name`, `unit` (a unit code) |
| Stock | *Parts*, next to *Stock* | `site`, `part`, `reorder_point`, `on_hand` |
| Sensors | *Assets*, next to *Sensors* | `asset`, `sensor_key`, `unit`, `kind` (`gauge` or `counter`) |

The dialog shows the columns again. To get a file in the right shape, use *Download the current
list as a template*: the export has the same columns, so you can edit it and import it again.

1. Choose the file under *CSV file*. Comma or semicolon separated both work.
2. *Check file*. ManQI lists every problem with its *Row*, *Column* and *Problem*, or tells you
   how many rows are new, changed and unchanged. Nothing is written yet.
3. *Import*. Either every row is imported or none.

An existing code (sites, parts), email (users), site and part (stock) or asset and sensor key
(sensors) updates that record. Importing the same file twice changes nothing.

Import in this order: sites, then users; units (a lookup), then parts, then stock; assets and
their sensors last. Imports never archive, restore, disable or enable anything, and existing
users keep their password.

**New users from an import** each get a generated temporary password. After the import, choose
*Download temporary passwords*. The list is shown only once: if you close the dialog without
it, set new passwords with *Set password*.

### 5. Lookups

*Admin → Lookups* holds the lists people choose from. Each list is a tab: *Criticality*,
*Failure problems*, *Failure causes*, *Failure remedies*, *Labor categories*, *Units* and
*Work categories*. A new installation starts with every list empty.

1. Open the tab and choose *Add entry*.
2. Enter *Code*, *Label* and *Sort order* (lower numbers come first).
3. *Save*.

The code cannot be changed later; the label and sort order can. To replace a code, *Archive*
the entry and add a new one.

Fill these lists before people start working:

- **Failure problems, causes and remedies.** A technician cannot complete corrective work
  without choosing a problem, a cause and a remedy code. Preventive work uses the fixed code
  PM and needs none.
- **Work categories** (for example Mechanical, Electrical, Building). Reporters choose one when
  they report a problem, and request routing works per category. Use plain words.
- **Units** before you import parts.

### 6. Asset types and their fields

An asset type is a class of equipment, such as pumps or motors.

1. *Admin → Asset types → Add asset type*.
2. Enter *Code* and *Name*. Optionally choose a *Default work category*: it is preselected when
   someone reports a problem with an asset of this type.
3. Under *Fields*, choose *Add field* for each extra piece of information assets of this type
   record. Each field has a *Key*, a *Label*, a *Type* (*Text*, *Number*, *Date* or
   *Selection list*) and can be *Required*. For a selection list, enter the *Options (one per
   line)*.
4. *Save*.

A saved field keeps its key and type. You can reorder fields with *Move up* and *Move down*.
You can *Remove* a field only when no asset still has a value for it.

### 7. Request routing

*Admin → Request routing* decides who reviews new requests. Managers of a site can change it
for their own sites too.

1. Choose the *Site*.
2. For each work category, tick the administrators and managers who review its requests.
3. *Save* under that category. You see *Saved.*

A category with nobody ticked says *Nobody chosen: all managers of the site.* Requests without
a category also go to all managers of the site. Administrators get requests only where you tick
them. Routing never limits access: every manager of the site can still handle any request.
If a ticked person is disabled or loses the site, they are shown as *(can no longer be routed)*
and you can untick them.

### 8. What technicians may do

*Admin → Technician permissions* has two rules:

- *Technicians may create corrective work orders*: on by default. Off, technicians report a
  problem instead.
- *Technicians may work on any work order of their sites*: off by default, so only the assigned
  technician starts, records and completes the work. Turn it on for teams that do not assign
  work.

Tick or untick and choose *Save*. The change applies to everyone's next action; a screen that
is already open shows it after it is reloaded. Managers and administrators are not affected.
Technicians never set the priority, assignee or planned dates of a work order. The other rules
(for example that someone else verifies completed work) are fixed in this version.

### 9. API keys for sensors and gateways

Devices and gateways send sensor readings over REST or MQTT with an API key. Give each gateway
its own key.

1. *Admin → API keys → Create key*.
2. Enter a *Name* that says what uses the key, for example "Line 1 gateway".
3. Tick the *Sites*: the key can send data only for assets of these sites.
4. *Create key*.
5. Choose *Copy key* and store the key in the device, then *Done*. You will not see the key
   again. For MQTT, the user name is the key's prefix (shown in the dialog) and the password is
   the whole key.

A key cannot be renamed or given other sites. To change one, *Revoke* it and create a new one.
Revoking is final: devices using the key stop working at once. Revoked keys stay listed under
*Show revoked*.

The list shows when each key was *Last used*. *Ingest report* shows what devices with a key
sent since the server started: readings stored, duplicates ignored, messages dropped by the
rate limit, and the last 50 problems (for example *Unknown asset, or not in the key's sites* or
*Sensor not configured on the asset*). It starts empty after a restart and never shows values.
Use *Refresh* to update it.

The assets and their sensors must exist in ManQI before readings are accepted. MQTT modes,
ports, TLS and the reading formats are in
[Connecting sensors over MQTT](../OPERATIONS.md#connecting-sensors-over-mqtt) and
[contracts/iot.md](../contracts/iot.md).

### 10. Single sign-on (optional)

Users can sign in through one OpenID Connect provider. The password sign-in always stays
available, so you can still sign in when the provider is down. Register ManQI at the provider
first, as described in [Single sign-on (OIDC)](../OPERATIONS.md#single-sign-on-oidc).

On *Admin → Single sign-on*:

1. Copy the *Redirect URI to register at the provider* into the provider's settings.
2. Enter the *Issuer URL* and choose *Test discovery*. You should see "The provider answered".
3. Enter the *Client ID* and the *Client secret*. A stored secret is never shown again; leave
   the field empty to keep it.
4. Enter the *Button label*, for example "Microsoft". The sign-in page shows
   *Sign in with Microsoft*.
5. Tick *Allow sign-in with this provider* and *Save*.

Other options on the page:

- *Trust email addresses without "email_verified"*: needed for Microsoft Entra ID. Only for a
  provider whose email addresses you trust.
- *Always ask for the provider password*: useful on shared devices, because signing out of
  ManQI does not sign out of the provider.
- *Create accounts for new users*: a person with an email domain listed under *Allowed email
  domains* gets an account at their first sign-in, with the *Role of new users* and no sites.
  Assign their sites in *Admin → Users* afterwards. When this is off, you create every account
  yourself.

A user is matched by email at their first single sign-on and then linked. *Admin → Users*
marks them *Linked to a single sign-on account*. *Unlink* removes the link; the next single
sign-on matches the user by email again.

## Recurring tasks

### Check backups

ManQI backs up the database every day by itself. Open *Admin → System* and look at
*Database backups*:

- *Latest backup* and *Last run*: the last run should have *Succeeded*. A failed or skipped run
  shows the reason.
- *Next automatic backup*, or *Automatic backups are off*.
- *Kept backups*: the files, when they were *Taken* and their *Size*.

*Back up now* starts a backup at once. Under *Backup settings* you can change *Automatic daily
backup*, the *Time*, the *Backups to keep* and how much space to *Always keep free (GB)*, then
*Save*.

When a backup fails, every administrator gets a notification. Backups on the server's own disk
are not enough: copy them and the uploaded files off the machine every day. See
[Backups](../OPERATIONS.md#backups), [Restoring a backup](../OPERATIONS.md#restoring-a-backup)
and [Full export](../OPERATIONS.md#full-export).

### Notifications and push

The bell in the app lists your notifications. Each user turns on push per device under
*Notifications → Push on this device* and chooses what to be pushed about, for example
*Failed database backups*. Push only works once it is set up on the server: see
[Push notifications](../OPERATIONS.md#push-notifications).

### Read the audit log

*Admin → Audit log* shows who changed what, and when, newest first. Times are shown in your own
time zone.

- Filter by *Action*, *Site*, *From* and *To (inclusive)*.
- Click a person in the *Who* column to see their changes, or a record in the *Record* column
  to see its history. *Clear filter* removes that filter.
- *Load more* shows older events. *Export CSV* and *Export JSON* download the filtered list.

Sign-ins and sign-outs are recorded too. Nobody can change or delete audit events. Managers
see only the events of their own sites.

### Keep users and sites up to date

- When someone leaves, *Disable* their account. ManQI has no delete: their history stays attributed.
- When a technician moves to another plant, *Edit* the user and change their *Sites*.
- Review the API keys now and then: *Revoke* keys whose *Last used* says *Never* or is long ago
  and that no device needs.

For upgrades and when something does not work, see [Upgrading](../OPERATIONS.md#upgrading) and
[Troubleshooting](../OPERATIONS.md#troubleshooting).
