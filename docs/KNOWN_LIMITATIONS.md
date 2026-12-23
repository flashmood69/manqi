# Known limitations of release 1

What ManQI release 1 does not do yet, or does more slowly than its targets, and what was not
verified before the release. Each item names the decision that explains it. The release notes
repeat this list; pilot feedback decides which ones a later version changes.

## Behavior

| Limitation | What to do meanwhile | Decision |
|---|---|---|
| **Reporting a problem needs a connection.** The phone app keeps assigned work offline, but the *Report a problem* form (and the request portal) only work online. | Report when back online, or note it on the work order you are doing. | B-84 |
| **A wrong labor entry cannot be corrected or removed.** Entries are kept as recorded, and the workload report sums them as recorded (it says so on screen). | Add a note on the work order explaining the mistake. | B-51, B-71 |
| **Seven rules are fixed at their default:** a technician starting unassigned work becomes its assignee; completed work must be verified, by someone other than who completed it; corrective work needs problem, cause and remedy codes; completing needs logged labor; completing does not need a photo; stock cannot go below zero; PM work counts as on time up to 3 days after its due date. | Only the two technician rules on *Admin → Technician permissions* can be changed. | B-110 |
| **The offline work package holds only the work assigned to you.** With *Technicians may work on any work order of their sites* on, a colleague's work orders can be worked on online only. | Assign the work to the technician who will do it in the field. | B-82, B-110 |
| **The offline work package carries the whole parts catalog** (about 1.3 MB for 3,000 parts), which takes time on a slow phone connection. | Open *My work* on Wi-Fi at the start of the shift, so the package downloads there. | B-81, B-105 |
| **Some texts are in English only,** also for users who chose another language: PDFs, printed labels, push notifications, CSV import errors and some error messages of the server. | None needed for the work itself; the screens are translated. | B-114 |
| **Uploads that are never attached stay on the server** (for example a photo whose change was discarded). Nothing removes them. | None needed; they are only visible to their uploader. | B-48 |

## Performance (measured on the reference workload, DECISIONS B-105)

| Limitation | What to do meanwhile | Decision |
|---|---|---|
| **Searching work orders in all statuses is slower than the target** at 200,000 work orders: p95 0.32 s against a target of 0.3 s, and up to about 0.5 s. Searching the default backlog is fast. | Narrow the search with a status, site or other filter. | B-106 |
| **A burst of MQTT readings is spread over seconds.** Each API key may send 10 messages per second, so 500 single-reading messages take about 6 s. Nothing is lost. | Send backlogs over REST, up to 500 readings per request (OPERATIONS, *Connecting sensors over MQTT*). | B-90, B-105 |
| **The unfiltered audit log counts every event.** At 1.6 million events it answered in 0.3 s; it grows with the installation's history. | Filter by site, action or period. | B-105 |

## Not verified before the release

| What | Status | Decision |
|---|---|---|
| PWA first load on 4G under 3 s | Not measured | B-12 |
| Backup RPO 24 h and RTO 4 h on a real installation | Procedure documented and tested by `npm run test:restore`; not timed on production hardware | B-12, B-100 |
| The Windows Server service install from an empty machine | ManQI's own steps timed (19 s); the installers, WinSW and firewall steps not timed | B-109 |
| Screen readers, zoom to 400 % and the phone's on-screen keyboard | Automated WCAG checks and a scripted keyboard pass only; a person's pass belongs to UAT | B-108 |
| Load results on the reference hardware (2 vCPU, 4 GB) | Measured with Docker CPU and memory limits on a faster workstation | B-105 |
