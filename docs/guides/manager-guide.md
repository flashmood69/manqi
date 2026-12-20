# ManQI manager guide

This guide is for maintenance managers and planners who run the daily work loop at one or more sites, on a desktop browser.
Technicians have their own [technician quick start](technician-quick-start.md). Installation, users, sites and settings are in the [admin guide](admin-guide.md).

You see only the sites you are assigned to. Every list, report and export is limited to those sites.

## 1. Review the dashboard

1. Open *Dashboard*. If you have more than one site, choose one in *Site* or keep *All my sites*.
2. Read the four cards:
   - *Open work: …*: open, in progress and on hold work orders by *Priority* and age (*0–7 days*, *8–30 days*, *31–90 days*, *Over 90 days*). Select a priority to open the backlog filtered by it.
   - *Overdue PM: …*: preventive work still open after its due date. Select a work order to open it, or *View all … in the PM forecast*.
   - *Asset health*: current asset status and the assets with open Critical or High work. It is not a prediction.
   - *Alerts*: *Not acknowledged* and *Still active* counts, the newest alerts, and *Open the alert log*.

The dashboard refreshes by itself when work orders, assets or alerts change.

## 2. Handle incoming requests

Requests come from the in-app form (*Report a problem*) and, if an administrator turned on the request portal for your site, from people without an account who scan an asset label.

1. Open *Requests*. The queue opens on *Routed to me* and *New*. Switch to *All requests of my sites* to see everything.
2. Select a request's *Reference* to open it.
3. Do one of these:
   - **Convert:** select *Convert to work order*. Check the *Work order title*, choose a *Priority*, then select *Convert to work order*. The work order takes over the site, asset, category and description. It starts unassigned: assign and plan it on the work order (section 3).
   - **Reject:** select *Reject*, write a *Reason*, then select *Reject*. The person who reported it sees the reason, so write it for them.
   - **Recategorize:** choose another *Category* and select *Save category*. The people routed for the new category are notified.

A request can be decided only once. Afterwards its status is *Accepted* or *Rejected*.

### Request routing

Routing decides who is notified of new requests and whose *Routed to me* list they appear in.

1. Open *Admin → Request routing*.
2. Choose the *Site*.
3. Under each work category, tick the managers who review it, and select *Save* for that category.

Requests without a category, or of a category with nobody chosen, go to all managers of the site. Routing never limits access: every manager of the site can still handle any request. Work categories are kept under *Admin → Lookups*.

## 3. Create, prioritize, plan and assign work orders

1. Open *Work orders* and select *New work order*.
2. With more than one site, choose the *Site*. Fill in *Title*, *Description*, *Asset or location*, *Kind* (*Corrective* or *Preventive*) and *Category*.
3. Set the planning fields: *Priority*, *Assigned to*, *Planned start*, *Due* and *Estimated minutes*.
4. Select *Save*. The new work order opens.

To change an existing work order, open it and select *Edit*. You can change the priority, reassign it, or move its planned start and due date at any time until it is verified or cancelled.

The assignee is notified when work is assigned to them. The assignee and the site's managers are notified when work becomes Critical.

### Backlog view

1. On *Work orders*, the *Backlog* tab lists work that is *Not finished* by default.
2. Filter by *Site*, *Status*, *Priority*, *Assigned to* (*Anyone*, *Me*, *Nobody*), *Category*, or *Search title or asset*.
3. Use *Export CSV*, *Export JSON* or *Export PDF* to take the filtered list with you.

### Week view

1. On *Work orders*, select the *Week* tab. With more than one site, choose a *Site*.
2. Move with *Previous week*, *This week* and *Next week*.

The week shows each work order on the day of its *Planned start*, with its status and assignee. To schedule work, set *Planned start* with *Edit*. There is no drag and drop.

### Statuses you will see

*Open*, *In progress*, *On hold* (shown as *Pending parts* when held for parts), *Completed*, *Verified*, *Cancelled*.

- *Start* needs an assignee. A technician who starts unassigned work becomes its assignee; a manager cannot start unassigned work.
- *Put on hold* asks *Why is it on hold?*: *Waiting for parts*, *No access to the asset* or *Other reason*.
- *Cancel work order* needs a *Reason*. You can cancel open, in progress or on hold work.

## 4. Follow up on completed work

When a technician completes a work order, it waits for you in *Completed*. Filter the backlog by *Status* *Completed* to find it.

1. Open the work order. Check the checklist results, *Labor*, *Parts*, *Photos*, failure codes and *Notes and history*.
2. Then do one of these:
   - **Verify:** select *Verify*. The dialog names who completed it. Add an optional note and select *Verify*.
   - **Reopen:** select *Reopen*, write a *Reason*, and select *Reopen*. The work order goes back to *In progress*, and the technician must complete it again.

*Verified* means a manager checked the completed work and closed it for good. Someone other than the person who completed it must verify it; otherwise ManQI says *Someone other than the person who completed it must verify it.* A verified or cancelled work order can no longer be changed.

### Follow-up work orders

If more work is needed after a work order is verified or cancelled:

1. Open it and select *Create follow-up*.
2. The form is prefilled with the same site, asset and category and the title "Follow-up: …". Change what you need and select *Save*.

The follow-up shows *Follow-up of* with a link to the original, and the original lists it under *Follow-up work*. For a completed work order that is not verified yet, reopen it instead.

To print one work order with its checklist, labor, parts, timeline and photos, select *Print report (PDF)*.

## 5. Preventive maintenance

### Templates

A template holds the task content that is copied into each generated work order.

1. Open *Preventive maintenance* and select *PM templates*.
2. Select *Add template*. Enter *Name* (also the title of the generated work orders), *Description* and *Estimated minutes*.
3. Under *Checklist*, select *Add step* for each step. Tick *Required to complete* where needed.
4. Select *Save*.

Changes to a template do not alter work orders already generated. A template used by an active schedule cannot be archived.

### Schedules

1. Open *Preventive maintenance* and select *Add schedule*. Or, on an asset page, select *Add schedule* in its *Preventive maintenance* panel.
2. Search the *Asset* and choose the *Template*.
3. Choose the *Trigger*:
   - *Calendar*: choose the *Recurrence* (*fixed dates* or *after the last completion*), *Every* and *Unit* (*days*, *weeks*, *months*), the *First due date* and *Lead days*.
   - *Meter*: choose the *Meter* (a counter sensor of the asset), the *Recurrence* (*fixed readings* or *after the last completion*), *Every (…)* and *First due reading (…)*.
4. Set *Priority* and *Assignee*, then select *Save*.

Rules that matter:

- Calendar work is created *Lead days* before it is due. Meter work is created when the meter reaches the due reading, due the same day.
- A schedule creates its next work order only when its previous one is no longer open, in progress or on hold. Missed dates are not stacked: only the latest is created.
- Assets that are *Decommissioned* or archived get no new PM work. Their schedules resume when the asset is back in service.
- The asset and trigger of a schedule cannot be changed. To change them, archive the schedule and add a new one.
- If a meter was replaced, *Edit* the schedule and set the *Next due reading (…)* the new meter will show.

Staff enter meter readings by hand with *Enter reading* on a counter in the asset's *Sensors* panel.

### Forecast and compliance

1. On *Preventive maintenance*, select *Forecast*. It shows PM work due in the next 90 days by week, with overdue work on top and *Meter-based PM* listed apart.
2. Select *Compliance*, then choose *From* and *To*. The rate is the share of PM work due in the period that was completed by its due date plus the grace days. Cancelled work is not counted; open work still counts as due.
3. Select a count (*On time*, *Late*, *Open*, *Cancelled*) to list those work orders. Use *Export PDF* for the summary.

## 6. Parts and stock

The parts catalog is shared by all sites. Stock is kept per site.

1. **Add a part:** open *Parts*, select *Add part*, enter *Code*, *Name* and *Unit*, then *Save*. The code cannot be changed later.
2. **Stock it at a site:** open the part, and in its *Stock* table select *Stock here* for your site and set its *Reorder point (…)*. Select *Reorder point* later to change it. Stock at or below the reorder point is shown as *Low*.
3. **Receive:** on the part page, select *Receive* for the site, enter *Quantity (…)* and *Save*.
4. **Adjust:** select *Adjust*, choose *Add to stock* or *Remove from stock*, enter *Quantity (…)* and a *Reason*, then *Save*. Stock cannot go below zero.
5. **Low stock:** on *Parts*, select *Low stock* to see the parts at or below their reorder point, with *Low since*. You also get a notification when a part becomes low.

Each part page lists its *Stock movements*: received, adjusted, used and returned. To link parts to an asset, open the asset and use *Link part* in its *Spare parts* panel. Technicians then see those parts first when they record part use.

## 7. Assets

1. Open *Assets*. Switch between *List* and *Tree*. Search by code, name or any field value, and filter by *Site*, *Kind*, *Status*, *Asset type* and *Criticality*.
2. **Create:** select *Add asset*, or *Add asset here* on the asset that will contain it. Choose *Kind* (*Location*, *Equipment*, *Component*), *Located in / part of*, *Code*, *Name*, *Asset type*, *Criticality* and the *Fields* of the type, then *Save*.
3. **Edit:** open the asset and select *Edit*. If you change the code, reprint its label.
4. **Change status:** select *Change status*, choose *Operational*, *Degraded*, *Down* or *Decommissioned*, add an optional note, and *Save*.
5. **Archive:** select *Archive*. An asset with active assets below it cannot be archived until they are archived or moved.

A component must sit under equipment or another component. The site of an asset cannot change.

- **QR labels:** on an asset page, select *Print label*. To print many, filter the list and select *Print labels for this list*. Set *Start at position* for a partly used sheet and select *Download PDF*.
- **History:** the asset page's *Maintenance history* lists work orders created, completed, verified, cancelled and reopened, and status changes.
- **Import:** *Import CSV* loads many assets at once. Select *Check file* first; nothing is written until you select *Import*.

## 8. Sensors, rules and alerts

Sensors and rules live on the asset page, in the *Sensors* panel. An administrator creates the API keys that devices use to send readings.

1. **Add a sensor:** select *Add sensor*, enter *Key*, *Unit* and *Kind* (*Gauge* or *Counter*), then *Save*. Devices send readings by the asset code and this key.
2. **Add a rule:** under *Rules on …*, select *Add rule*. Enter *Name*, *Condition*, *Threshold (…)*, *Duration (seconds)* and *Hysteresis (…)*.
3. Choose the *Action*: *Alert*, or *Alert and work order* with a *Work order priority* and, optionally, a *PM template* for condition-based PM. Select *Save*.
4. Use *Deactivate* or *Activate* to pause a rule. Changing the condition or deactivating puts the rule back to *Normal* and clears its open alert.

### Acknowledge alerts

1. Open *Alerts*. It shows *Not acknowledged* by default; switch to *Active* or *All*.
2. Select *Acknowledge* on each alert you have seen.

Acknowledging records that you have seen the alert. It does not clear it: an alert stays active until the readings clear it. You are notified when an alert fires on your site.

## 9. Reports and exports

1. Open *Reports* and choose a report: *PM compliance trend*, *MTTR*, *Workload*, *Backlog aging* or *Asset history*.
2. Set *From* and *To* and, with more than one site, the *Site*. Each report states its definition on screen.
3. Export with *Export CSV* or *Export JSON*. *MTTR*, *Workload* and *Asset history* also have *Export PDF*.

- *MTTR* counts corrective work completed in the period: time in progress, without time on hold. Switch *By asset* or *By location*.
- *Workload* shows per technician the work assigned, completed, time logged and overdue now.
- *Asset history* takes an asset (*Find an asset (code or name)*) and can *Include everything below this asset*.

Other lists export too: the work-order backlog (also PDF), requests, PM schedules and forecast, PM compliance (also PDF), parts and stock, low stock, alerts and the audit log. Report CSVs start with lines naming the report, period, filters and who generated it. A PDF holds at most 2,000 rows; use CSV for more.

## 10. Audit log

1. Open *Admin → Audit log*. You see the events of your sites. Changes with no site, such as users and lookups, are visible to administrators only.
2. Filter by *Action*, *Site*, *From* and *To (inclusive)*.
3. Select a name in *Who* to see that person's changes, or a value in *Record* to see the history of that record. Select *Clear filter* to go back.
4. Use *Export CSV* or *Export JSON* for the filtered list.

Times in the audit log are shown in your own time zone.

Under *Admin* you can also manage *Lookups* (criticality, failure codes, labor categories, units, work categories) and *Asset types*.
