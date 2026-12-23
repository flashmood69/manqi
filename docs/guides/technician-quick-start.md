# ManQI technician quick start

This guide is for field technicians who use ManQI on a phone. Each section is one task.
Planners and managers read the [manager guide](manager-guide.md); the people who run ManQI
read the [admin guide](admin-guide.md).

On a phone, the bar at the bottom has *My work*, *Scan QR*, *Requests*, *Assets* and *More*.
*More* lists the other sections and has *Language* (English or Italiano) and *Sign out*. At the top right are the sync icon (a cloud)
and the bell (*Notifications*).

## Find today's work

1. Tap *My work*. You see the work orders assigned to you that are not finished, most urgent
   first. Each card shows the number (for example WO-120), the title, the asset (for example
   PUMP-03 · Feed pump), the status, the priority and the due date.
2. A due date in red marked *Overdue* means the work is late.
3. Tap a card to open the work order.

If you see *Nothing is assigned to you right now.*, you have no open work. Your administrator
may also let you work on any work order of your site, not only your own.

## Start, pause and complete a work order

The buttons for the next step are in the bar at the bottom of the work order.

1. Tap *Start*. The status becomes *In progress*.
2. To pause, tap *Put on hold*. Under *Why is it on hold?* choose *Waiting for parts*,
   *No access to the asset* or *Other reason*, add a note if you like, and tap *Put on hold*.
3. To continue later, tap *Resume*.
4. When the work is done, tap *Complete*. For corrective work, choose a *Problem*, *Cause* and
   *Remedy* code. Preventive work gets the code PM by itself. You can add a
   *Completion note (optional)*. Tap *Complete* in the dialog.
5. ManQI shows *Completed by* with your name and the time. Tap *My work* to go back.

If something is missing, the dialog lists it under *Before completing:* and *Complete* stays
disabled. Usually this is a required checklist step without a result (*N/A* counts as a
result) or no time logged (*Log the time worked.*). Your administrator may also require a
photo.

To see everything about the work order, tap *Full details*.

## Record time, parts, checklist, notes and photos

**Checklist**

1. For each step, tap *OK*, *Not OK* or *N/A*. Steps marked *Required* must have a result.
2. After *Not OK*, the note box gets the step name. Type what you found, then tap *Add note*.
3. For a step that asks for a value, type it and tap *Save value*.

**Notes**

1. Tap a ready phrase such as *Done as planned.* or *Waiting for parts.*, or type your own text.
2. Tap *Add note*. ManQI shows *Note added.*

**Labor**

1. Optional: choose a *Labor category*. ManQI remembers it on this phone.
2. Tap a time, for example *30 min* or *1 h*. It is logged at once.
3. While the work is in progress, *Since start* logs the minutes since you started or resumed.
4. For another number, tap *Other…*, enter the *Minutes* and tap *Log time*.

A logged entry cannot be corrected, so check before you tap.

**Parts**

1. Tap *Use part*. Under *Parts for this asset* you see the parts linked to the asset, or use
   *Search* to find any part.
2. Tap the part. Use *One less* and *One more* (the − and + buttons) to set the quantity.
3. Tap *Use*.

To give a part back to stock, tap *Return* next to it. This needs a connection.

**Photos**

1. Under *Photos*, tap *Take photo* to use the camera, or *Choose photos* to pick from the
   phone.
2. A photo shows *Waiting to sync* until it has reached the server.

## Scan an asset's QR label

1. Tap *Scan QR* and point the camera at the label. The browser asks once for permission to use
   the camera.
2. ManQI opens the asset page: its details, spare parts and *Maintenance history*.

If the camera does not work, the page says why. Type the code printed on the label (for example
PUMP-03) under *Asset code* and tap *Open*. You can also scan the label with the phone's own
camera app. Opening an asset needs a connection.

## Report a problem you found

1. Open the asset (scan its label or find it under *Assets*) and tap *Report a problem*.
   Or tap *Requests*, then *Report a problem*.
2. If asked, choose the *Site*, the *Asset or location* and the *Category*.
3. Under *What is the problem?* describe what is wrong.
4. Tap *Send report*. ManQI shows *Report sent* and a reference number.

Maintenance reviews every report. You can follow it under *Requests*. Reporting needs a
connection.

## Working without signal (offline)

My work and the work order screen keep working without signal. Start, hold, complete,
checklist results, notes, labor, parts used and photos are kept on the phone and sent when you
are back online. You do not need to do anything.

- The sync icon at the top shows the state, for example *Sync: offline*, *Sync: 3 changes
  waiting* or *Sync: everything saved*. Tap it to open the *Sync* page. *Sync now* sends at once.
- Asset pages, scanning, requests, returning parts and *Full details* need a connection.
- If you open ManQI without a connection and did not sign out, it shows the work last
  downloaded to this phone.

**What "Needs attention" means**

Sometimes the server refuses a change made offline, for example because the work order was
cancelled meanwhile or there is not enough stock of a part. Then the sync icon shows
*Sync: 1 change needs attention*, and *My work* shows
*Some changes were not saved. Check "Needs attention".*

1. Tap *Open Sync*. Under *Needs attention*, each change shows what it was, when you made it
   and why it was refused.
2. Tap *Copy* (or *Save photo* for a photo) to keep what you need, for example to add it again
   on the right work order.
3. Tap *Discard*, then *Discard* again to confirm. This cannot be undone.

Do not sign out while changes are waiting. Signing out removes them from the phone: ManQI warns
you and offers *Sync now* before *Remove and sign out*.

## Install the app on your phone

ManQI is installed from the browser; no app store is needed.

- **Android:** tap *More*, then *Install app*.
- **iPhone and iPad:** tap *More*. It says
  *To install ManQI, tap Share, then Add to Home Screen.*

Neither shows once ManQI is installed. If neither appears before that, ManQI still works in
the browser; ask your administrator.

## Notifications

1. Tap the bell at the top to open *Notifications*. You see *Unread* notifications, for example
   work assigned to you, work set to Critical, or a change of yours that was not saved.
2. Tap a notification to open what it is about. Tap *All* to see older ones, or
   *Mark all as read*.
3. To get notifications on the phone itself, scroll to *Push on this device* and tap
   *Turn on push*, then allow notifications when the browser asks.
4. Under *Push me about*, untick what you do not want pushed.

On iPhone and iPad, install ManQI first (iOS 16.4 or newer), then turn on push from the
installed app. Everything also stays in the list, so you miss nothing without push.
