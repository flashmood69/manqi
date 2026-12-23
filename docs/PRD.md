# ManQI CMMS Product Requirements Document

| Document field | Value |
|---|---|
| Product | ManQI |
| Document type | Product Requirements Document |
| Status | Approved for implementation (all product decisions accepted 2026-11-14) |
| Version | 1.0 |
| Last updated | 2026-11-14 |
| Related | [ARCHITECTURE.md](ARCHITECTURE.md) (how), [DECISIONS.md](DECISIONS.md) (resolved open points), [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) (order of work) |

## 1. Executive Summary

ManQI is a free, open-source (MIT License), self-hosted Computerized Maintenance Management System (CMMS) for small-to-mid-sized organizations. It supports the maintenance work loop from asset registration and work identification through planning, scheduling, execution, follow-up, and analysis.

The initial release combines core CMMS capabilities with an IoT ingestion and alerting layer and a mobile-first Progressive Web App (PWA). Its primary users are field technicians, maintenance managers, and system administrators. ManQI is intended to make maintenance information actionable, not merely to digitize transactions: good asset and work data, repeatable processes, and measurable reports are central product requirements.

The product's defining commitments are straightforward self-hosting, usable mobile workflows that tolerate intermittent connectivity, MQTT and REST-based sensor ingestion, and exportable data in open formats.

ManQI is deliberately small to operate: it runs as **one application process** with **one database**, **PostgreSQL**. With Docker, one command starts both. A small team must be able to install, back up, upgrade and maintain it.

## 2. Problem and Opportunity

Maintenance teams often work reactively with fragmented equipment records, missed preventive work, inconsistent work-order data, and limited visibility into labor, parts, and asset history. A CMMS can help plan and control maintenance, but software alone does not improve performance. It must support clear business processes and reliable data, and help people act on the information it produces.

ManQI addresses this opportunity by providing:

- A shared asset hierarchy and maintenance history.
- A work-management workflow that covers requests, planning, scheduling, execution, and follow-up.
- Recurring preventive maintenance (PM) and compliance visibility.
- Field-ready mobile work-order completion, including offline operation.
- Sensor ingestion and threshold rules that connect asset condition to maintenance work.
- Reports and open-format exports to support decisions and continuous improvement.
- A self-hosted deployment path designed for low operational complexity.

## 3. Product Vision and Principles

### 3.1 Vision

Give small-to-mid-sized maintenance organizations a practical, self-hosted system to plan and manage maintenance work, improve equipment availability, and act on asset and sensor information.

### 3.2 Product Principles

| Principle | Product interpretation |
|---|---|
| 10-minute self-host | Make a standard installation usable from a clean deployment in under 10 minutes; validate this against documented prerequisites and a repeatable test. |
| Mobile-first | Design field workflows for phones, one-handed use, large touch targets, and minimal typing. |
| Offline-capable | Let technicians access relevant assigned work and capture updates with poor or absent connectivity; synchronize when connectivity returns. |
| IoT-ready from day one | Treat MQTT and HTTP REST ingestion, sensor readings, rules, and alerts as first-release capabilities. |
| Opinionated but escapable | Provide useful defaults while supporting CSV and JSON data export. |
| Process before customization | Prefer clear, configurable workflows and standardized data over organization-specific code. |
| Information must lead to action | Prioritize planning, scheduling, follow-up, reports, and measures that support maintenance decisions. |
| Traceable data | Associate changes and work activity with individual accounts and maintain an audit history. |
| Few moving parts | One process, one database, one data directory. Every additional component or library must justify its maintenance cost. |
| One database, used well | PostgreSQL only: one engine to develop, test, back up and operate, used with its native features. |

## 4. Goals, Outcomes, and Non-Goals

### 4.1 Product Goals

1. Manage assets and their maintenance history in a multi-site hierarchy.
2. Create, prioritize, assign, plan, execute, complete, and verify corrective work.
3. Schedule recurring PM using calendar, meter, or condition-based triggers and track compliance.
4. Allow field technicians to find and update work quickly, including during offline periods.
5. Ingest MQTT and REST sensor data and use configurable rules to create alerts and work orders.
6. Track basic spare-parts stock, consumption, and reorder needs.
7. Provide operational and maintenance reports with CSV and PDF exports.
8. Support role-based access, site scoping, auditability, and self-hosted administration.
9. Encourage sound implementation practices: clean data, defined workflows, user testing, training, and ongoing performance review.

### 4.2 Initial Success Measures

Targets below are only specified where the source documents provide them. Other measures require an organization to establish a baseline and target during implementation.

| Measure | Initial definition | Target or treatment |
|---|---|---|
| Time to first working dashboard | Elapsed time from following the documented clean-install procedure to reaching the usable dashboard | Under 10 minutes; validate under documented prerequisites |
| Field completion time | Time for a technician to record completion with a photo and notes | Under 60 seconds for a representative straightforward task |
| PM compliance | Completed scheduled PM work divided by PM work due in the selected period | Report trend; customer defines target |
| Planned and scheduled work | Work recorded as planned/scheduled compared with maintenance hours or total work | Report; customer defines target and data conventions |
| Work-order data completeness | Share of completed work orders with required completion data | Report; required fields must be configurable or explicitly defined |
| Sensor rule effectiveness | Rule-triggered alerts and work orders, including acknowledgement and resulting work status | Provide traceable events; customer defines operational targets |
| Deployment reliability | Success of backup, restore, upgrade, and service-health procedures | Exercised in the release test; RPO 24 h / RTO 4 h (DECISIONS B-12) |

The implementation-principles document includes industry benchmarks as contextual references, not product guarantees. They must not be used as default customer targets without local validation.

### 4.3 Non-Goals for the Initial Release

- Native iOS or Android applications distributed through app stores; the planned mobile client is a PWA.
- Built-in Modbus-TCP or OPC-UA support; these are planned for later releases through a bridge or integration.
- A full enterprise resource planning, payroll, accounts payable, procurement, or general-ledger system.
- Replacing maintenance strategy development, reliability-centered maintenance (RCM), risk-based inspection (RBI), or management decisions.
- Extensive customer-specific code customizations.
- Horizontal scaling, clustering or high-availability multi-node deployment (one process per installation).
- Use as a process historian or high-frequency data store (design target ≤ 1 reading per sensor per minute).
- Email notifications (planned later).
- UI languages beyond English, German, Spanish, French, Italian and Brazilian Portuguese (NFR-17, DECISIONS B-114); in this release PDFs, push messages and some server error messages are English only.
- Guaranteed business, safety, regulatory, or financial outcomes independent of implementation and operating practices.

## 5. Users and Stakeholders

| Persona | Needs and responsibilities | Key product capabilities |
|---|---|---|
| Field Technician (primary) | Find assigned work quickly; inspect asset history; work with poor connectivity; record labor, findings, parts, notes, checklists, and photo evidence. | Mobile PWA, offline access and queued sync, QR scanning, large controls, assignment notifications, fast completion. |
| Maintenance Manager / Planner | Review asset condition and backlog; define PM; prioritize, plan, schedule, and assign work; follow up on execution; report performance. | Asset hierarchy, work-order management, PM templates and schedules, workload and compliance dashboards, approval/verification workflow, exports. |
| IT / Systems Administrator | Deploy and maintain the instance; manage users, access, storage, integrations, backups, and upgrades. | Docker or native (Linux/Windows service) deployment with PostgreSQL, automatic backups, administration controls, MQTT/REST configuration, audit log, backup/export, security and operational documentation. |
| Work Requester | Submit a maintenance need without requiring a full technician or manager account. | Request portal, request acknowledgement/status as configured. |
| Operations / Production stakeholder | Identify equipment criticality, coordinate equipment availability, and participate in work prioritization and readiness. | Site-scoped asset and work information, request/workflow visibility, reports. |
| Implementation core team / trainer | Define the operating process, validate data, test workflows, train users, and support go-live. | Configurable setup, documented workflows, data import/export, testable acceptance criteria and reporting. |

## 6. Scope and Release Priorities

Priority key: **P0** = required for initial release; **P1** = desirable for initial release if capacity allows; **Later** = explicitly deferred or outside the initial release.

| Capability | Priority | Scope |
|---|---:|---|
| Asset registry and history | P0 | Multi-site hierarchical assets, types/custom fields, status, QR codes, maintenance history. |
| Corrective work management | P0 | Work requests, creation, assignment, priority, checklist, notes/photos, lifecycle, completion evidence, verification. |
| PM and work planning | P0 | Calendar/meter/condition schedule types, automatic work generation, reusable task templates, compliance view. |
| Mobile field experience | P0 | Installable PWA, responsive field workflows, offline capture/sync, QR camera scan, photo capture, push notifications. |
| IoT ingestion and rules | P0 | MQTT and HTTP REST ingestion, configurable thresholds, alerts, sensor history/dashboard, work-order generation. |
| Basic parts and inventory | P0 | Catalog, asset links, stock levels, low-stock/reorder-point notifications, work-order consumption logging. |
| Reporting and exports | P0 | Operations dashboard, PM, MTTR, workload/completion metrics, CSV and PDF report exports. |
| Identity, roles, and audit | P0 | Local authentication, role-based access, site scoping, individual accounts, audit log. |
| Platform and operations | P0 | Single-process deployment (Docker Compose or native) on PostgreSQL, CSV import, CSV/JSON export, automatic daily database backups. |
| External identity providers | P1 | Optional OIDC single sign-on (Google, Microsoft Entra ID, Keycloak, Authentik; LDAP through an OIDC provider). GitHub OAuth and direct LDAP are Later. |
| Modbus-TCP and OPC-UA | Later | Not required for initial release; planned via bridge/integration. |
| Corporate finance/procurement/payroll integrations | Later / TBD | The implementation reference describes these integration contexts, but they are not specified as initial ManQI features. |

## 7. Functional Requirements

Requirements in this section are normative for the stated release priority. Acceptance criteria describe observable behavior and should be converted into release tests.

### 7.1 Asset Management

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| AST-01 | P0 | The system shall support a hierarchical asset registry across sites, buildings, floors, and equipment. | A user with permission can create, edit, view, and locate assets in their permitted site hierarchy; parent/child relationships remain consistent. |
| AST-02 | P0 | The system shall support asset classifications/types and type-specific custom fields, including examples such as serial number, manufacturer, purchase date, and warranty expiry. | An administrator can define or configure applicable fields by asset type; values display on the asset record and are exportable. |
| AST-03 | P0 | The system shall track asset status as Operational, Degraded, Down, or Decommissioned. | Authorized users can change status; the current status is visible in asset and relevant operational views, with changes audited. |
| AST-04 | P0 | The system shall generate a unique QR code for each asset. | A technician can scan an asset QR code and reach the corresponding asset record, subject to authentication and access permissions. |
| AST-05 | P0 | The system shall present an asset's maintenance history. | The asset record shows linked work orders and PM activity in a chronological, traceable view. |
| AST-06 | P0 | The system shall support asset criticality and equipment hierarchy appropriate to the maintenance strategy. | Authorized users can record criticality at applicable hierarchy levels; criticality can be used for sorting/reporting. Criticality definitions are configurable and distinct from work priority. |

### 7.2 Work Requests and Work Orders

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| WO-01 | P0 | Authorized users shall be able to create, assign, and track corrective work orders. | A work order records a description, linked asset when known, priority, status, ownership/assignment, and timestamps; permitted users can retrieve it later. |
| WO-02 | P0 | Work orders shall support Critical, High, Medium, and Low priorities. | Priority is visible in lists and detail views and can be used to filter/sort work. The numeric work-priority scheme in the implementation reference must not be silently conflated with these labels. |
| WO-03 | P0 | Work orders shall support a lifecycle of Open, In Progress, On Hold (displayed as "Pending parts" when the hold reason is parts), Completed, Verified, and Cancelled. | Exactly the transitions and roles in DECISIONS B-02 are allowed, at API level; every transition records user, time and reason where required; reopen and follow-up work behave as defined in B-02. |
| WO-04 | P0 | Work-order detail shall support description, asset association, photos, checklist steps, and notes. | Users can view and update supported fields according to role; stored evidence remains linked to the work order after synchronization. |
| WO-05 | P0 | Technicians shall be able to record completion with photo evidence and notes. | Completion evidence and notes persist, are associated with the completing user and time, and synchronize from offline capture without silent loss. |
| WO-06 | P0 | The system shall provide a work-request portal for non-technical staff who do not have a full account. | A requester can submit the configured minimum request information without a full CMMS account; authorized staff can review and convert/route the request into managed work. Abuse prevention, identity capture, and requester status visibility require configuration decisions. |
| WO-07 | P0 | Work planning, scheduling, execution, and follow-up shall be represented in the work-management process. | Work records can capture planning/scheduling information and completion results sufficient for configured operational reports; exact mandatory fields are defined during implementation. |
| WO-08 | P0 | The system shall support completion codes for reliability and failure analysis. | A configured failure-code structure can record problem, cause, and remedy; code requirements for corrective versus PM work are configurable and validated before completion. Avoid relying on generic "OTHER" values for routine analysis. |
| WO-09 | P0 | The system shall record work-related labor/time and consumed materials where configured. | Entries are linked to the work order and reportable; units, timer behavior, and whether entry is mandatory are implementation decisions. |
| WO-10 | P0 | The system shall maintain an audit log of material changes to work and maintenance records. | The audit record identifies the actor, affected record, action, and timestamp; retention and visibility are administrator-configurable or documented. |
| WO-11 | P0 | Work requests and work orders shall carry a configurable category, and requests shall be routed by site and category. | A reporter picks a category (preselected from the asset type when configured); the submission notification reaches the users routed for that site and category, or the site managers when none are routed; routing never removes a site manager's access; converted work orders keep the category, and lists/reports filter by it (DECISIONS B-30). |
| WO-12 | P0 | Staff without company network access or a company device shall be able to report a problem by scanning a label on an asset or location. | The installation can publish only the request portal paths; a signed label proves the reporter scanned it; the portal works behind a reverse proxy with per-reporter rate limits (DECISIONS B-27, B-28, B-29). |

### 7.3 Preventive Maintenance and Planning

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| PM-01 | P0 | Users shall be able to define recurring maintenance by calendar interval, meter reading (such as hours/cycles), or condition trigger. | A PM definition identifies its asset or scope, trigger type, applicable schedule/threshold, and reusable task content. |
| PM-02 | P0 | The system shall automatically generate work orders when a configured PM schedule becomes due. | A due schedule creates a traceable work order with the relevant asset and PM template; retries do not create unintended duplicate work. |
| PM-03 | P0 | Users shall be able to create reusable maintenance templates with checklist steps. | A template can be attached to a PM definition and its checklist is available on generated work. |
| PM-04 | P0 | The system shall provide a PM compliance dashboard showing scheduled versus completed maintenance. | Users can select a period and permitted site/scope and see due and completed counts/rates; the denominator and treatment of canceled/deferred work are documented. |
| PM-05 | P0 | The system shall support planning and scheduling as first-class maintenance activities, not only transaction recording. | Users can identify planned/scheduled work and review backlog, due work, and completion/follow-up information. Release 1 provides a backlog list, "my work" list and a weekly calendar per site (DECISIONS B-03); capacity leveling and a drag-and-drop board are Later. |

### 7.4 IoT Ingestion, Rules, and Alerts

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| IOT-01 | P0 | The system shall ingest sensor telemetry over MQTT. | An authorized device/client can publish a documented payload on a configured topic; valid readings are associated with the intended asset and sensor. |
| IOT-02 | P0 | The system shall provide an HTTP REST ingestion endpoint for sensor data. | An authorized client can submit a documented request to the versioned API; invalid authentication or payloads are rejected without creating misleading readings. |
| IOT-03 | P0 | The MQTT implementation shall support a built-in Aedes broker and compatibility with external brokers such as Mosquitto, HiveMQ, and EMQX. | The deployment documentation identifies the supported connection modes and broker configuration; the default self-hosted deployment can ingest MQTT without requiring a separately managed broker. |
| IOT-04 | P0 | Authorized administrators shall configure rules that evaluate sensor readings against conditions and trigger actions. | A rule can identify its asset/sensor, comparison/threshold, optional duration where supported, and action; configuration can express the documented examples such as vibration above 8.5 mm/s or temperature above 85 C for five minutes. |
| IOT-05 | P0 | A matching rule shall be able to create a work order with configured priority and generate an alert. | The resulting work order identifies the originating rule/reading and target asset; repeated readings are handled according to a documented deduplication/retrigger policy. |
| IOT-06 | P0 | The system shall display recent sensor readings per asset and maintain an alert log. | Authorized users can see readings and alert state, including acknowledged and unacknowledged alerts, with relevant timestamps. |
| IOT-07 | P0 | Raw telemetry shall be retained for 90 days by default, with configurable retention; hourly and daily aggregates shall be retained for trend analysis. | Retention settings are documented and enforced; aggregate generation is validated against raw samples. Aggregates store min, max, sum and count per hour and day (ARCHITECTURE §11); storage is sized for the reference workload. |
| IOT-08 | P0 | The system shall expose documented MQTT topic/payload and REST API contracts. | Documentation defines identifiers, timestamps/time zone expectations, units, authentication, validation errors, and supported payload size/rate limits before production release. |
| IOT-09 | Later | Modbus-TCP and OPC-UA shall not be prerequisites for the initial release. | Initial release documentation identifies them as planned integration/bridge work, not supported native protocols. |

REST ingestion contract (full rules in DECISIONS B-07 and ARCHITECTURE §11):

```http
POST /api/v1/ingest
Authorization: Bearer <api-key>
Content-Type: application/json
```

```json
{
  "asset": "PUMP-03",
  "at": "2026-11-14T10:00:00Z",
  "readings": {
    "pressure": 4.2
  }
}
```

MQTT equivalent: topic `manqi/PUMP-03/pressure`, payload `4.2` or `{"v": 4.2, "at": "2026-11-14T10:00:00Z"}`.

### 7.5 Mobile PWA and Offline Operation

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| MOB-01 | P0 | The technician experience shall be an installable PWA for Android and iOS-capable browsers. | A supported browser can install the PWA and access responsive technician workflows without an app-store installation. |
| MOB-02 | P0 | The PWA shall support access to relevant work and asset information while offline. | Previously synchronized assigned work and the minimum linked asset details remain available without a network; exact cache scope and expiry are documented. |
| MOB-03 | P0 | Technicians shall be able to capture work updates while offline and synchronize them when connectivity returns. | Queued changes and photos are retained until acknowledged by the server; retry and conflict states are visible and do not silently overwrite server data. |
| MOB-04 | P0 | The PWA shall support QR scanning through the device camera and photo capture for work evidence. | Permission-denied, unsupported-camera, and upload-failure states have a usable fallback or explanation. |
| MOB-05 | P0 | Field screens shall optimize for one-handed operation, large touch targets, and minimal typing. | Core find/open/update/complete flows are usable on phone-sized viewports and can be tested in a representative technician task. |
| MOB-06 | P0 | The system shall send push notifications for new assignments and escalations where the browser/device supports them. | Users can manage notification permission; delivery limitations and fallback in-app visibility are documented. |
| MOB-07 | P0 | The technician shall be able to complete a representative straightforward work order with photo and notes in under 60 seconds under the target test conditions. | A usability test records the task, device, network state, and elapsed time; offline and upload latency treatment are explicitly stated. |

### 7.6 Parts and Inventory

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| INV-01 | P0 | The system shall maintain a spare-parts catalog with links to applicable assets. | Authorized users can search parts and view linked assets. |
| INV-02 | P0 | The system shall track part stock levels and configured reorder points. | Stock changes are reflected in the part record and an item at or below its threshold is identified as low stock. |
| INV-03 | P0 | Users shall be able to record parts consumed on a work order. | Consumption is linked to the work order and updates stock consistently; repeated submissions are not double-counted. |
| INV-04 | P0 | The system shall notify users of low stock and reorder needs. | A low-stock item is visible to authorized users; notification channel and frequency are configurable or documented. |
| INV-05 | P1 | The system should support equipment bills of materials and material reservation to support planned work. | If delivered in the release, a work order can identify required parts and reserved quantities; otherwise this remains a documented follow-on need. |

### 7.7 Reporting and Dashboards

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| RPT-01 | P0 | The live operations dashboard shall show open work orders, overdue PM, and asset health overview. | Authorized users can filter the view by site/scope; values reconcile to underlying records. |
| RPT-02 | P0 | The system shall report Mean Time to Repair (MTTR) by asset and location. | The report uses documented start/stop timestamps and exclusions; users can filter by date and scope. |
| RPT-03 | P0 | The system shall report PM compliance over time. | The report exposes due and completed populations and a reproducible rate calculation. |
| RPT-04 | P0 | The system shall report technician workload and completion metrics. | Managers can view assigned and completed work over a selected period and permitted scope. |
| RPT-05 | P0 | Reports shall export to CSV and PDF. | Exported data respects user authorization and active filters; files are readable and include reporting period and generation context. |
| RPT-06 | P0 | Reports and KPIs shall be defined early enough to inform data fields and configuration. | Each shipped KPI has a documented definition, source fields, exclusions, and data-quality caveats. |
| RPT-07 | P1 | The product should support additional maintenance measures such as planned work share, backlog, downtime, rework, parts turns, and labor utilization when the necessary data is captured. | Measures are only surfaced when definitions and source data are available; industry benchmarks are contextual, not automatically assigned targets. |

### 7.8 Identity, Authorization, and Administration

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| IAM-01 | P0 | The system shall support Admin, Manager, Technician, and Requester roles. | Role permissions are documented and enforced on API and UI operations. |
| IAM-02 | P0 | Users shall be scopeable to specific sites. | A site-scoped user cannot read or modify records outside authorized sites through either UI or API. |
| IAM-03 | P0 | The system shall support individual user accounts and avoid shared accounts as the standard operating model. | Record changes and work activity can be attributed to a named account. |
| IAM-04 | P0 | The system shall provide local authentication for a self-hosted installation. | An administrator can create and manage local users and access can be revoked; credential recovery and initial-admin bootstrap are documented. |
| IAM-05 | P1 | The system may support optional OpenID Connect single sign-on (e.g. Google, Microsoft Entra ID, Keycloak; LDAP directories through an OIDC provider). | An admin configures one OIDC provider; users are matched by email to existing accounts (no auto-provisioning unless enabled); local admin login remains available for recovery. |
| IAM-06 | P0 | The system shall maintain an audit log of security-sensitive and business-record changes. | The audit log records actor, action, target, and timestamp and is protected from ordinary-user modification. |

### 7.9 Platform and Operations

| ID | Priority | Requirement | Acceptance criteria |
|---|---:|---|---|
| PLT-01 | P0 | The system shall run on PostgreSQL 18 or later, without requiring extensions or superuser rights. | The full automated integration test suite passes on every PostgreSQL version declared supported (DECISIONS B-14) in CI for every release. |
| PLT-02 | P0 | A full instance shall be exportable in open formats. | The documented procedure (`pg_dump` plain SQL + files directory) is exercised: restoring it into an empty PostgreSQL database and data directory yields a working instance with identical row counts and file checksums. |
| PLT-03 | P0 | The system shall run as a single application process, deployable as a Docker container or as a native Linux (systemd) or Windows service. | Documented install procedures for each mode are executed successfully on a clean machine. |
| PLT-04 | P0 | Administrators shall be able to import sites, users, assets, parts/stock and sensors from CSV with a dry-run validation report. | Invalid rows are reported with row number and reason; nothing is written in dry-run; a valid file imports atomically. |
| PLT-05 | P0 | The database shall be backed up automatically each day (`pg_dump`), keeping the last 7 backups by default; restore shall be documented. | A restore from an automatic backup is exercised in the release test; a missing or failing backup is visible on the admin page and in the readiness check. |
| PLT-06 | P0 | The system shall expose liveness and readiness health endpoints and structured logs. | Readiness reports database, MQTT, disk space and scheduler state; logs contain no secrets. |

## 8. Key User Workflows

### 8.1 Maintenance Work Loop

```mermaid
flowchart LR
    PR[Performance requirements] --> WI[Identify work]
    WI --> WP[Plan work]
    WP --> WS[Schedule work]
    WS --> WE[Execute work]
    WE --> WF[Follow up and verify]
    WF --> AN[Analyze results]
    AN --> WI
    AN -. continuous improvement .-> WP
```

This workflow is the product's operational backbone. The CMMS records and supports each stage; organizational processes, training, and management action remain necessary.

### 8.2 Corrective Work and Field Completion

```mermaid
flowchart TD
    A[Staff member submits request or user identifies issue] --> B[Manager reviews and prioritizes]
    B --> C[Create or approve work order]
    C --> D[Plan and assign technician]
    D --> E[Technician opens assigned work on PWA]
    E --> F{Connected?}
    F -->|Yes| G[Perform work and record checklist, notes, labor, parts, photos]
    F -->|No| H[Use cached work and queue updates/evidence]
    H --> I[Reconnect and synchronize]
    G --> J[Submit completion]
    I --> J
    J --> K[Manager or authorized verifier reviews]
    K -->|Accepted| L[Verified and included in history/reports]
    K -->|Needs more work| M[Reopen or create follow-up work]
```

Reopen behavior and the exact relationship between `Completed` and `Verified` must be set in the implementation workflow.

### 8.3 Preventive Maintenance

```mermaid
flowchart LR
    A[Define asset, task template, and trigger] --> B{Trigger type}
    B --> C[Calendar interval]
    B --> D[Meter reading]
    B --> E[Condition trigger]
    C --> F[Evaluate due work]
    D --> F
    E --> F
    F --> G[Generate PM work order]
    G --> H[Plan, schedule, and assign]
    H --> I[Execute checklist and record results]
    I --> J[Verify and update asset history]
    J --> K[Update PM compliance and trend reports]
```

### 8.4 IoT-Triggered Work

```mermaid
flowchart LR
    S[Sensor or gateway] -->|MQTT| M[MQTT broker]
    S -->|HTTP REST| A[Ingestion API]
    M --> V[Validate and associate reading]
    A --> V
    V --> D[Store raw reading]
    D --> R[Evaluate configured rules]
    R -->|No match| T[Update asset telemetry view]
    R -->|Match| AL[Create alert]
    AL --> WO[Create configured-priority work order]
    WO --> N[Notify responsible users]
    AL --> ACK[Acknowledge and track outcome]
```

### 8.5 Self-Hosted Deployment

```mermaid
flowchart TD
    U[Administrator] --> RUN{Docker container<br/>or native service}
    RUN --> APP[manqi process:<br/>API + PWA hosting + MQTT broker<br/>+ scheduler + real-time events]
    APP --> DB[(PostgreSQL 18+)]
    APP --> DIR[(Data directory:<br/>uploaded files, backups)]
    PWA[Browser / PWA] -->|HTTPS + SSE| APP
    DEV[Devices and gateways] -->|MQTT or HTTPS| APP
```

Minimum server guidance is 2 vCPU, 4 GB RAM, 40 GB storage (ManQI and PostgreSQL on one host) for the reference workload in ARCHITECTURE §14; it is validated in the hardening milestone.

## 9. Information Architecture and Data Concepts

The following model expresses conceptual relationships, not a finalized database schema.

```mermaid
erDiagram
    SITE ||--o{ ASSET : contains
    ASSET ||--o{ ASSET : parent_of
    ASSET ||--o{ WORK_ORDER : has
    ASSET ||--o{ PM_DEFINITION : maintained_by
    PM_DEFINITION ||--o{ WORK_ORDER : generates
    PM_TEMPLATE ||--o{ PM_DEFINITION : provides_tasks
    WORK_ORDER ||--o{ WORK_UPDATE : records
    WORK_ORDER }o--o{ PART : consumes
    ASSET ||--o{ SENSOR_READING : reports
    ASSET ||--o{ IOT_RULE : evaluated_by
    IOT_RULE ||--o{ ALERT : triggers
    ALERT ||--o| WORK_ORDER : may_create
    USER }o--o{ SITE : authorized_for
    USER ||--o{ WORK_UPDATE : authors
    USER ||--o{ AUDIT_EVENT : performs
```

Core records should support stable identifiers, timestamps, site scope, ownership/actor attribution where applicable, and export in documented open formats. Production design must define deletion/retention rules, units, timezone handling, identifiers for imported data, and referential behavior.

### 9.1 Asset and Reliability Data

- Structure equipment hierarchies to the level at which a maintenance strategy is applied, with tracked components where warranty, movement, capitalization, or other business needs justify it.
- Record asset type/classification and criticality separately from work-order priority.
- Keep failure classification standardized and simple. The implementation reference recommends problem/cause/remedy codes and mandatory failure coding on corrective work completion; PM work may use a designated PM code.
- Define fields based on identification, maintenance strategy, reports/KPIs, ordering, and reliability-analysis needs. Do not collect data without an identified use.

### 9.2 Data Portability

CSV and JSON export are product principles. Every list view exports CSV and JSON; reports export CSV and PDF; a full instance is exported as a `pg_dump` plus the files directory (PLT-02, DECISIONS B-10, A-19). The physical data model is defined in ARCHITECTURE §7.

## 10. Technical and Deployment Constraints

The binding technical design is [ARCHITECTURE.md](ARCHITECTURE.md). Summary:

| Layer | Technology |
|---|---|
| Language | TypeScript everywhere (Node.js 26 LTS server, browser) |
| Frontend | React 19 SPA/PWA, Vite, Tailwind CSS + shadcn/ui, TanStack Query, `vite-plugin-pwa` (Workbox) |
| Backend | Fastify, plain functions (routes → services) |
| Database | PostgreSQL 18+ via the Kysely query builder and `pg` driver |
| IoT | Embedded Aedes MQTT broker + REST ingest; optional external broker |
| Real time | Server-Sent Events |
| Files | Local data directory |
| Authentication | Server-side sessions, scrypt passwords, API keys; OIDC (P1) |
| Deployment | One Docker image or a native service (systemd / Windows service) |

### 10.1 Deployment Requirements

- Provide Docker (`compose.yaml` with app + PostgreSQL) and native Linux/Windows service installation guides (PLT-03).
- Keep secrets and administrator credentials out of source-controlled configuration; first-admin bootstrap uses a one-time setup token or CLI.
- Document the data directory, backup/restore, upgrade/migration, health checks, and recovery procedures before production use.
- Support Linux servers/VMs, Windows Server, and Raspberry Pi 4/5 (best effort) per DECISIONS B-14; validate sizing against the reference workload.
- Require HTTPS in production (built-in TLS or existing reverse proxy) because PWA service workers, camera and push need a secure context.
- Provide a path to use external MQTT brokers while keeping the default installation self-contained.

## 11. Non-Functional Requirements

| ID | Area | Requirement |
|---|---|---|
| NFR-01 | Usability | Core technician workflows shall be usable on a phone, with large touch targets and minimal typing. Validate with field-representative usability tests. |
| NFR-02 | Offline | Cached assigned work and queued updates/evidence shall survive transient connectivity loss and application restarts until synchronized or explicitly discarded by the user. |
| NFR-03 | Data integrity | Work, inventory, PM generation, and sensor-triggered actions shall avoid silent loss and unintended duplicate transactions. |
| NFR-04 | Authorization | Enforce role and site-level authorization on server-side operations, not only by hiding UI controls. |
| NFR-05 | Auditability | Attribute changes and work updates to individual users or identifiable integrations, and retain timestamps. |
| NFR-06 | Security | Protect authentication credentials, API keys, uploaded files, and administrative endpoints; use secure transport in production deployment guidance. Detailed threat model and security testing are release gates. |
| NFR-07 | Portability | Provide documented CSV and JSON data export capabilities according to the finalized export scope; report exports include CSV and PDF. |
| NFR-08 | Deployability | A documented clean install shall reach a working dashboard in under 10 minutes under stated prerequisites. |
| NFR-09 | Maintainability | Prefer configuration and documented APIs over customer-specific code customization; provide repeatable database migrations and deployment upgrades. |
| NFR-10 | Observability | Provide enough service health and operational logging to troubleshoot API, database, file-storage, scheduler, and IoT ingestion failures without exposing secrets. |
| NFR-11 | Retention | Apply configurable 90-day default raw telemetry retention and retain hourly/daily aggregates permanently, subject to documented storage and backup behavior. |
| NFR-12 | Accessibility | WCAG 2.2 AA (DECISIONS B-13): accessible labels, keyboard interaction, sufficient contrast, semantic controls. |
| NFR-13 | Performance and scale | Meet the targets in DECISIONS B-12 on the reference workload (ARCHITECTURE §14). |
| NFR-14 | Availability and recovery | Product supports RPO 24 h / RTO 4 h through automatic daily `pg_dump` backups; operators may set stricter objectives. |
| NFR-15 | Database | PostgreSQL is the only supported engine (DECISIONS A-19); database conventions in ARCHITECTURE §6 are enforced by review and CI. |
| NFR-16 | Simplicity | Runtime dependencies are limited to the budget in ARCHITECTURE §3; any addition requires a recorded decision. A new team member can run the app and the tests from a clean checkout in under 30 minutes. |
| NFR-17 | Language | Each user can use the app in English, German, Spanish, French, Italian or Brazilian Portuguese (DECISIONS B-114; a translation nobody has reviewed is left out of 1.0), chosen in their own account, online and offline; dates and numbers follow the language. Signed-out pages follow the browser's language and offer a choice. Automated tests show that every UI message exists in every language. |

## 12. Analytics and KPI Definitions

The product shall make definitions visible so reports can inform decisions rather than create false precision.

| KPI | Calculation (final definitions: DECISIONS B-18) | Data requirements / caveats |
|---|---|---|
| PM compliance | PM work orders completed in period / PM work orders due in period | Define treatment of deferred, canceled, rescheduled, and partially completed tasks. |
| MTTR | Mean elapsed repair duration for qualifying corrective work orders | Start and stop events, paused time, waiting for parts, and emergency work exclusions must be defined. |
| Technician completion | Completed or verified work orders per technician and period | Account for assignment changes, team work, task complexity, and site scope. |
| Open work backlog | Count of work orders not in terminal status at a point in time | Define whether pending-part, deferred, and unverified work is included. |
| Asset health overview | Current asset status plus relevant open work and recent alerts | Not a reliability prediction unless a future validated model is introduced. |
| Planned/scheduled work share | Planned/scheduled maintenance hours or work divided by the corresponding total | Requires consistent labor/time capture and an agreed denominator. |
| Inventory turns | Material issues over a defined period divided by average inventory value/quantity | Requires valuation or quantity convention; not defined for initial baseline reports. |

The implementation principles reference benchmarks such as planned maintenance above 90%, planned/scheduled hours around 85-95%, plant availability above 97%, and reactive maintenance below 10%. These are cited from a 1999 source and are contextual comparison points only, not acceptance criteria, defaults, or guarantees.

## 13. Permissions Overview

Final matrix for release 1 (DECISIONS B-19). Admin is global; other roles act only within their assigned sites. Enforced server-side and tested with direct API calls. Items marked *(setting)* can be changed by an admin.

| Capability | Admin | Manager | Technician | Requester |
|---|:-:|:-:|:-:|:-:|
| Users, sites, settings, API keys, integrations, backups | ✓ | – | – | – |
| Asset types, lookups (criticality, failure codes, labor categories, work categories) | ✓ | ✓ | – | – |
| Create / edit / archive assets, print QR labels | ✓ | ✓ | – | – |
| View assets and asset history | ✓ | ✓ | ✓ | name/code only (for requests) |
| Submit work request | ✓ | ✓ | ✓ | ✓ (own requests visible) |
| Convert / reject / recategorize work requests | ✓ | ✓ | – | – |
| Request routing (users per site and category) | ✓ | ✓ (own sites) | – | – |
| Create work orders | ✓ | ✓ | ✓ corrective only *(setting, default on)* | – |
| Assign, prioritize, plan, cancel work orders | ✓ | ✓ | – | – |
| Execute work (start, hold, notes, labor, checklist, parts, photos, complete) | ✓ | ✓ | assigned WOs *(setting: any WO in site)* | – |
| Verify / reopen completed work | ✓ | ✓ | – | – |
| PM templates and schedules | ✓ | ✓ | view | – |
| Parts catalog, receive, adjust stock | ✓ | ✓ | view; consume/return via WO | – |
| Sensors and rules | ✓ | ✓ | view | – |
| Acknowledge alerts | ✓ | ✓ | ✓ | – |
| Dashboards, reports, exports | ✓ | ✓ | site dashboard + own workload | – |
| Audit log | ✓ | read (own sites) | – | – |

The unauthenticated request portal (DECISIONS B-05, B-27, B-28) is a distinct intake path and does not give anonymous users an account or access to internal records.

## 14. Risks, Dependencies, and Mitigations

| Risk or dependency | Potential impact | Mitigation / release action |
|---|---|---|
| Treating the CMMS as software-only change | Low adoption and transactional-only use | Require an implementation process that defines ownership, work processes, maintenance goals, training, and reporting targets. |
| Poor or inconsistent master data | Unreliable asset history, PM, and reports | Clean, standardize, validate, and prioritize imports by equipment criticality before loading. |
| Undefined planning and scheduling process | Tool records work without improving work execution | Define request, approval, planning, scheduling, execution, and follow-up workflows before configuration. |
| Too much customization | Higher cost, defects, and difficult upgrades | Prefer process alignment and configuration; document a review gate for necessary exceptions. |
| Offline synchronization conflicts | Lost, duplicated, or overwritten technician updates | Specify conflict handling, idempotency, visible sync state, and test interrupted uploads and concurrent edits. |
| Telemetry volume or poor data quality | Storage pressure, noisy alerts, misleading analysis | Set and validate rate/payload limits, units/timestamps, deduplication, retention, and aggregation behavior. |
| Security exposure in self-hosted deployments | Unauthorized access or data/file compromise | Secure defaults, secrets guidance, role/site checks, upload validation, backup protection, and security testing. |
| Unclear product sizing | Instability on small hardware | Benchmark representative user, asset, photo, and telemetry loads against the proposed minimum profile. |
| Ambiguous role/approval lifecycle | Inconsistent operations or privilege escalation | Finalize a permission matrix, state transitions, verification ownership, and request intake controls. |
| Identity stack ambiguity | Integration complexity and implementation rework | Resolved: server-side sessions + OIDC only (DECISIONS A-11, A-12). |
| Component sprawl over time | Maintenance burden exceeds the small team's capacity | Dependency budget (ARCHITECTURE §3), decision required for every new component, single-process constraint. |
| AI-generated code quality | Plausible but wrong logic, security gaps | Small milestone tasks, tests first, 100% coverage on domain rules, human review of auth/sync/migration changes (CLAUDE.md). |
| Operational reporting lacks trustworthy inputs | Misleading KPIs | Define metrics and required fields before build; surface data-quality caveats and avoid unsupported benchmarks as targets. |

## 15. Assumptions and Open Decisions

All open decisions have an answer in [DECISIONS.md](DECISIONS.md). The product owner accepted all product decisions (Part B) on 2026-11-14.

| ID | Topic | Resolution | Status |
|---|---|---|---|
| OD-01 | Release boundary for P1 items | B-01 | Accepted |
| OD-02 | Work-order transitions and verification | B-02 | Accepted |
| OD-03 | Planning and scheduling detail | B-03 | Accepted |
| OD-04 | Required completion data | B-04 | Accepted |
| OD-05 | Anonymous request portal | B-05 | Accepted |
| OD-06 | Offline scope and synchronization | B-06, A-13 | Accepted |
| OD-07 | Sensor data contract | B-07 | Accepted |
| OD-08 | Rule semantics | B-08 | Accepted |
| OD-09 | Authentication and SSO | A-11, A-12 | Accepted |
| OD-10 | Import and portability | B-10, A-19 | Accepted |
| OD-11 | Notifications | B-11 | Accepted |
| OD-12 | Production targets | B-12 | Accepted |
| OD-13 | Accessibility target | B-13 | Accepted |
| OD-14 | Supported platforms | B-14 | Accepted |
| OD-15 | Inventory transactions | B-15 | Accepted |
| OD-16 | PDF reports | B-16 | Accepted |
| OD-17 | License and support model | B-17 — MIT License, DCO contributions, best-effort community support | Accepted |

## 16. Implementation and Release Readiness

The product should be implemented and deployed with the following operational practices, based on the supporting CMMS implementation guidance.

### 16.1 Before Configuration

- Assess current and target maintenance processes, including work request, approval, planning, scheduling, execution, and completion.
- Define asset criticality and maintenance strategy with operations/production stakeholders.
- Decide which KPIs and reports matter; use these to determine necessary fields and data quality rules.
- Establish roles, ownership, training responsibilities, and implementation resources.

### 16.2 Data Preparation

- Classify equipment and build the hierarchy down to the level where maintenance strategy is applied.
- Clean, standardize, and validate data before importing it.
- Prioritize critical equipment when the asset population is large.
- Keep failure/problem/cause/remedy codes concise and meaningful; define PM coding separately as needed.
- Import only fields that serve identification, maintenance, ordering, reliability, or reporting needs.

### 16.3 Testing and Training

- Include technicians, planners, supervisors, engineers, clerical users, administrators, and selected operations stakeholders in user acceptance testing.
- Test realistic end-to-end and exception paths: request-to-work, PM generation, offline completion, synchronization conflict, photo upload failure, low stock, sensor alert, authorization boundary, backup, and restore.
- Document defects and deviations from requirements and resolve release-blocking issues before go-live.
- Provide role-based initial training and repeat training for new users and refreshers; identify a core team able to support users after launch.

### 16.4 Deployment and Continuous Improvement

- Choose a staged or full deployment based on organizational scope and readiness.
- Keep the core implementation team available through go-live and early operation.
- Validate that work-order time, labor, failure, material, tool, and comment data is captured correctly where required.
- Monitor adoption and data completeness; compare reports with operational reality.
- Set local KPI targets and review results regularly; use findings to improve maintenance processes and configuration.

### 16.5 Initial Release Acceptance Gate

The initial release is ready for production evaluation when:

- P0 functional requirements have passing acceptance tests.
- Role and site access controls are tested through direct API requests as well as UI workflows.
- Offline work and evidence synchronize without silent loss, and conflict behavior is visible.
- MQTT and REST payloads are documented, validated, and tested for duplicate/replayed input behavior.
- PM schedules generate traceable work without unintended duplicates.
- Reports have documented definitions and reconcile against sample source records.
- Backup, restore, upgrade, and service-health procedures are documented and exercised.
- The integration suite passes on every supported PostgreSQL version, and a full export/restore (PLT-02) has been exercised.
- Security review, dependency review, and file-upload validation are complete.
- Clean-install timing has been tested against the under-10-minute goal and documented prerequisites.
- Technician usability testing has evaluated the under-60-second representative completion goal.
- Remaining open decisions are either resolved or explicitly accepted with owners and follow-up dates.
