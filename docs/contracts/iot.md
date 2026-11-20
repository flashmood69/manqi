# ManQI IoT Ingestion Contract

| Field | Value |
|---|---|
| Version | 1.0 |
| Last updated | 2026-11-20 |
| Status | Normative for release 1 (PRD IOT-01, IOT-02, IOT-03, IOT-08) |
| Inputs | [PRD §7.4](../PRD.md), [ARCHITECTURE §11](../ARCHITECTURE.md), [DECISIONS](../DECISIONS.md) A-02, A-09, A-23, B-07, B-25, B-87 |

This document defines how sensors and gateways send readings to ManQI over HTTP (REST) and MQTT. The key words **MUST**, **MUST NOT**, **SHOULD** and **MAY** are used as in RFC 2119. Where this document and the code disagree, the code is wrong.

ManQI is a maintenance system, not a historian. Gateways **SHOULD** send at most **one reading per sensor per minute** on average and down-sample faster signals before sending.

## 1. Concepts

### 1.1 Identity

A reading is identified by **asset code + sensor key + instant**. Both the asset and the sensor **MUST** be configured in ManQI before data for them is accepted; ManQI never creates assets or sensors from incoming data.

| Identifier | Format | Matching |
|---|---|---|
| Asset code | `A–Z`, `0–9`, `_`, `-`; starts with a letter or digit; 1–32 characters (DECISIONS B-31) | Case-insensitive: input is upper-cased (`pump-03` = `PUMP-03`). |
| Sensor key | `a–z`, `0–9`, `_`, `-`; starts with a letter or digit; 1–32 characters | Case-insensitive: input is lower-cased (`Pressure` = `pressure`). Unique per asset. |

Both formats are safe as MQTT topic levels: they never contain `/`, `+`, `#` or spaces.

### 1.2 Units and values

- The **unit** is part of the sensor's configuration (for example `bar`, `°C`, `mm/s`). Payloads carry **values only**, never units. A gateway **MUST** convert to the configured unit before sending.
- A value **MUST** be a JSON number (or, for MQTT plain payloads, a decimal number in text) that is finite. Strings (`"4.2"`), booleans, `null`, `NaN` and infinities are rejected (`VALUE_INVALID`). A JSON number too large for a 64-bit float (e.g. `1e400`) is rejected the same way.
- Values are stored as 64-bit floating point. Gauges and counters are validated the same way.

### 1.3 Timestamps

- `at` **MUST** be an RFC 3339 date-time **with** a UTC offset or `Z`, e.g. `2026-11-14T10:00:00Z` or `2026-11-14T11:00:00.250+01:00`. A local time without an offset is rejected (`AT_INVALID`); ManQI never guesses a time zone.
- Instants are stored in UTC with **millisecond** precision; finer fractions are truncated.
- `at` is optional. When it is absent, the reading takes the **server's receipt time**. All readings of one REST request or one MQTT message without `at` get the same receipt time.
- An `at` more than **5 minutes in the future** of the server clock is rejected (`AT_IN_FUTURE`).
- An `at` older than the raw-retention window (setting `iot.raw_retention_days`, default **90** days) is rejected (`AT_TOO_OLD`).

Devices **SHOULD** keep their clocks synchronized (NTP) and **SHOULD** send `at` when they buffer readings while offline.

### 1.4 Duplicates and order

- A reading for a sensor at an instant that is already stored is a **duplicate**: it is ignored, not an error, and the stored value is kept ("first value wins"). This holds within one request too. Resending a batch after a timeout is therefore safe.
- A reading older than the sensor's latest stored reading (**out of order**) is stored and appears in charts and rollups, but does not drive rules (M13) or replace the sensor's latest value.

### 1.5 Authentication and site scope

Every sender authenticates with an **API key** created by an admin (ARCHITECTURE §9, DECISIONS A-23, B-25): `mq_<prefix>_<secret>`, where `<prefix>` is 8 characters `[a-z0-9]` and `<secret>` is 43 characters base64url. A key is scoped to one or more sites; it may send readings only for assets of those sites. Revoked keys, and keys whose sites are all archived, authenticate as nothing.

An asset that does not exist, is archived, or belongs to a site outside the key's scope is reported the same way (`ASSET_UNKNOWN`), so a key cannot learn which assets exist in other sites.

### 1.6 Limits

| Limit | Value | Applies to |
|---|---|---|
| Readings per REST request or MQTT message | 500 (sensor values in total) | REST, MQTT |
| Body / packet size | 256 KB (262,144 bytes) | REST body, MQTT packet |
| Rate per API key | 10 requests or messages per second (setting `iot.ingest_rate_per_s`, default 10) | REST and MQTT together |

## 2. REST

### 2.1 Request

```
POST /api/v1/ingest
Authorization: Bearer mq_ab12cd34_<secret>
Content-Type: application/json
```

- The key **MUST** be sent in the `Authorization` header. Keys in the URL or the body are not accepted.
- The request **MUST NOT** carry a ManQI session cookie. (Devices send no `Origin` and no cookie, so the CSRF check of ARCHITECTURE §9 lets them through.)
- `Content-Type` **MUST** be `application/json`.

The body is one **reading set** or an array of 1 or more reading sets:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `asset` | string | yes | Asset code (§1.1). |
| `at` | string | no | Instant of all readings in this set (§1.3). Server receipt time if absent. |
| `readings` | object | yes | At least one entry `"<sensor key>": <number>`. |

Unknown fields are refused (`400 VALIDATION_FAILED`), so a misspelled `at` (e.g. `"time"`) cannot silently become the receipt time.

**Single set:**

```json
{
  "asset": "PUMP-03",
  "at": "2026-11-14T10:00:00Z",
  "readings": { "pressure": 4.2, "temperature": 61.5 }
}
```

**Batch** (e.g. a gateway flushing its buffer):

```json
[
  { "asset": "PUMP-03", "at": "2026-11-14T10:00:00Z", "readings": { "pressure": 4.2 } },
  { "asset": "PUMP-03", "at": "2026-11-14T10:01:00Z", "readings": { "pressure": 4.3 } },
  { "asset": "FAN-12", "readings": { "vibration": 3.1 } }
]
```

### 2.2 Response: the request was processed

When the key is valid and the body has the right shape, ManQI stores every reading that passes validation and reports every one that does not. The answer is **`200 OK`**, also when nothing was accepted:

```json
{
  "accepted": 3,
  "duplicates": 1,
  "rejected": [
    {
      "index": 2,
      "asset": "FAN-12",
      "sensor": "vibraton",
      "at": "2026-11-14T10:02:11.418Z",
      "code": "SENSOR_UNKNOWN",
      "message": "Sensor \"vibraton\" is not configured on asset FAN-12."
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `accepted` | Readings stored (in-order and out-of-order). |
| `duplicates` | Readings ignored as duplicates (§1.4). |
| `rejected` | One entry per refused reading. |
| `rejected[].index` | Position of the reading set in the request (0 for a single object). |
| `rejected[].asset` | Asset code as normalized (upper-case), or as sent if it is not a valid code. |
| `rejected[].sensor` | Sensor key as normalized, or `null` when the whole set was refused (`ASSET_UNKNOWN`, `AT_*`). |
| `rejected[].at` | The instant in UTC (ISO 8601), or the text as sent when it could not be parsed. |
| `rejected[].code` | Rejection code (§4.2). |
| `rejected[].message` | Human-readable reason (English); for logs, not for parsing. |

A set with an unknown asset or an invalid `at` is reported once, with `sensor: null`; its readings are not listed one by one. Every reading sent is either accepted, a duplicate, or refused (on its own or with its set).

### 2.3 Response: the request was refused

These answers store nothing. The body is the standard ManQI error `{ "error": { "code", "message", "details" } }` (ARCHITECTURE §8).

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The body is not valid JSON. |
| 400 | `VALIDATION_FAILED` | Wrong shape: not an object or array, empty array, missing `asset` or `readings`, empty `readings`, unknown field, or more than 500 readings. `details.issues` lists `path` and `message`. |
| 401 | `UNAUTHENTICATED` | No `Authorization` header, malformed key, unknown, revoked or out-of-scope key. One message for all. |
| 403 | `FORBIDDEN` | The request carries a session cookie or a foreign `Origin` (CSRF rule). |
| 413 | `PAYLOAD_TOO_LARGE` | Body larger than 256 KB. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | `Content-Type` is not `application/json`. |
| 429 | `RATE_LIMITED` | The key exceeded its rate (§1.6). The `Retry-After` header gives the seconds to wait. |
| 500 | `INTERNAL_ERROR` | Unexpected server error. Nothing was stored; the request **MAY** be retried unchanged. |

**Retry guidance.** On `429`, `500`, `503` or a network error, a sender **SHOULD** retry the same body with backoff; duplicates make this safe. On `400`, `401`, `403`, `413` or `415` it **MUST NOT** retry unchanged. Readings in `rejected` of a `200` answer **SHOULD NOT** be retried until the configuration or the device is fixed.

### 2.4 Example

```sh
curl -sS https://manqi.example.com/api/v1/ingest \
  -H "Authorization: Bearer $MANQI_KEY" \
  -H "Content-Type: application/json" \
  -d '{"asset":"PUMP-03","readings":{"pressure":4.2}}'
```

```json
{ "accepted": 1, "duplicates": 0, "rejected": [] }
```

## 3. MQTT

### 3.1 Topics and payloads

The topic prefix is `MANQI_MQTT_TOPIC_PREFIX` (default `manqi`). Two topic forms are accepted:

| Topic | Payload | Readings |
|---|---|---|
| `<prefix>/<ASSET-CODE>/<sensor_key>` | A number as text, e.g. `4.2` | One reading at the receipt time. |
| `<prefix>/<ASSET-CODE>/<sensor_key>` | JSON `{ "v": 4.2, "at": "2026-11-14T10:00:00Z" }` (`at` optional) | One reading. |
| `<prefix>/<ASSET-CODE>` | One REST reading set (§2.1) as JSON; `asset` **MAY** be omitted and, if present, **MUST** name the same asset as the topic | One or more readings. |

- Payloads are UTF-8. A plain number payload is a decimal number as JSON writes it (`4.2`, `-0.5`, `1e3`), optionally surrounded by whitespace.
- Topic levels follow §1.1 (asset codes upper-cased, sensor keys lower-cased). Any other topic shape under the prefix (more levels, empty levels) is refused with `TOPIC_INVALID`.
- Examples: `manqi/PUMP-03/pressure` ← `4.2`; `manqi/PUMP-03/pressure` ← `{"v":4.2,"at":"2026-11-14T10:00:00Z"}`; `manqi/PUMP-03` ← `{"at":"2026-11-14T10:00:00Z","readings":{"pressure":4.2,"temperature":61.5}}`.

MQTT has no reply channel. A refused message is dropped and recorded in the key's error report (§5); validation is otherwise identical to REST (§1).

### 3.2 Embedded broker (default, `MANQI_MQTT_MODE=embedded`)

ManQI runs an Aedes broker in its own process (DECISIONS A-09).

| Item | Rule |
|---|---|
| Port | `MANQI_MQTT_PORT` (default 1883). When `MANQI_TLS_CERT_FILE`/`MANQI_TLS_KEY_FILE` are set, MQTT over TLS **only**, on `MANQI_MQTTS_PORT` (default 8883): the plain port is not opened, so keys never travel in clear text (B-91). |
| Protocol | MQTT 3.1.1. |
| QoS | Devices **MUST** publish with QoS 0 or 1. With QoS 1 the `PUBACK` means the message was received, not that its readings were accepted. |
| Username / password | Username = the key's 8-character prefix; password = the whole key `mq_<prefix>_<secret>`. A wrong pair, a revoked key or a key without an active site is refused at `CONNECT` (return code 5, "not authorized"). |
| Client id | Any; one connection per client id (MQTT rule: a new connection with the same id replaces the old one). |
| Publish | Allowed only under `<prefix>/`. A publish to any other topic **disconnects** the client. A publish under the prefix naming an asset that is unknown, archived or outside the key's sites is **dropped** (`ASSET_UNKNOWN`) and the client stays connected, so a misconfigured device does not reconnect in a loop. |
| Subscribe | Not allowed. The embedded broker is for ingestion only; subscriptions are refused (`SUBACK` failure). |
| Retain | Ignored: the message is processed once and the broker keeps nothing. |
| Packet size | 256 KB maximum; larger packets close the connection. |
| Rate | Messages count against the key's rate (§1.6) together with its REST requests. Messages over the rate are dropped (`RATE_LIMITED` in the error report). |

### 3.3 External broker (`MANQI_MQTT_MODE=external`)

ManQI connects to an existing broker (Mosquitto, HiveMQ, EMQX, …) as a client with `MANQI_MQTT_URL`, `MANQI_MQTT_USERNAME` and `MANQI_MQTT_PASSWORD`, subscribes to `<prefix>/#` with QoS 1, and handles messages exactly as in §3.1.

- **There is no API key and therefore no site scope in this mode.** Every message on `<prefix>/#` is accepted for any configured asset of any site. Who may publish what is controlled **only by the broker's own authentication and ACLs**, which are the operator's responsibility (IOT-03). Operators **SHOULD** restrict publishing under the prefix to trusted gateways.
- Rejections are recorded in one error report for the external broker (§5). No ManQI rate limit applies; the broker's limits do.
- `MANQI_MQTT_MODE=off` disables MQTT entirely; REST ingestion keeps working.

## 4. Codes

### 4.1 Request-level codes (REST)

See §2.3. They are ManQI API error codes from `src/shared/errors.ts`; ingestion adds none.

### 4.2 Reading rejection codes

These codes appear in `rejected[].code` (REST) and in the error report (REST and MQTT). They are not HTTP errors.

| Code | Scope | Meaning |
|---|---|---|
| `ASSET_UNKNOWN` | Reading set | No active asset with this code in the key's sites (or the code is not a valid asset code). |
| `SENSOR_UNKNOWN` | Reading | No sensor with this key configured on the asset (or the key is not a valid sensor key). |
| `VALUE_INVALID` | Reading | The value is not a finite number. |
| `AT_INVALID` | Reading set | `at` is not an RFC 3339 date-time with an offset. |
| `AT_IN_FUTURE` | Reading set | `at` is more than 5 minutes ahead of the server clock. |
| `AT_TOO_OLD` | Reading set | `at` is older than the raw-retention window. |
| `TOPIC_INVALID` | MQTT message | The topic under the prefix has the wrong number of levels or empty levels. |
| `PAYLOAD_INVALID` | MQTT message | The payload is not a number, not valid JSON, has the wrong shape (same rules as §2.1), names another asset than the topic, or holds more than 500 readings. |
| `RATE_LIMITED` | MQTT message | The key exceeded its rate; the message was dropped. |

## 5. Error report per API key

Because MQTT cannot answer, ManQI keeps a short **error report** per API key (and one for the external broker), which admins see with the key:

- the last **50** rejections, newest first: time, channel (`rest` or `mqtt`), code, asset, sensor, `at`, and the topic for MQTT;
- counters since the server started: readings accepted, duplicates, rejected (per code), messages dropped by rate limit.

The report never contains payloads or values beyond the identifiers above. It is held in memory (single process, DECISIONS A-02) and starts empty after a restart. Successful ingestion also updates the key's `last_used_at` (at most once a minute, B-25).

## 6. What ingestion does not do

- It writes no `audit_events` and sends no real-time events per reading (DECISIONS B-66).
- It never creates or changes assets, sensors or units.
- It does not accept Modbus-TCP or OPC-UA (IOT-09); those need a gateway that speaks REST or MQTT.

## 7. Retention

Raw readings are accepted for `iot.raw_retention_days` (default 90) and kept 2 days longer, so rollups always see whole hours and days. Hourly and daily rollups (min, max, sum, count per sensor) are computed by the `telemetry.rollup` job in UTC hours and UTC days, also for readings that arrive late, and kept forever (ARCHITECTURE §11, §12, PRD IOT-07).
