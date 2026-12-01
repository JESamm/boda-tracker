# Privacy and location policy status

## Data model scope

The schema can store names, normalized phone numbers, SACCO membership, vehicle assignment, work and trip history, reported fare/expense amounts, GPS coordinates, timestamps, and audit metadata. Map previews remain user-triggered: the rider app requests foreground location when the rider uses the map location control, sends route coordinates through the API to the public OSRM demo service, sends typed place searches to the public Photon demo, and loads map tiles through the OpenStreetMap proxy. Map-preview requests are not stored in the Boda-Tracker database, but public providers receive them under their own policies.

Operational location history is separate from map previews. On Android and iOS, the rider app requests foreground and background location permission before tracking; it records GPS points only during an active work shift. Android displays an ongoing foreground-service notification. The app stops tracking when the rider ends the shift. SACCO administrators can see recent points and route traces only for their own SACCO. The API rejects location updates outside the rider's active work session, returns only the previous 90 days, and purges older points hourly. Sampling is requested at a 60-second interval or 100-meter movement threshold; the operating system may deliver updates less often due to device, power, or connectivity conditions.

The rider app lets riders report operating expenses (fuel, parking, maintenance, or other) during an active shift. Completed trip fare amounts are entered by the rider and contribute to gross fare totals. Reports show fares and expenses separately and calculate net as gross fares minus recorded expenses; this is an operational estimate, not a remittance, commission, or audited accounting ledger.

## Rider assistant

When a rider sends a general question, the app sends the recent chat messages (up to eight) to the Boda-Tracker API, which forwards them to Groq using server-side credentials. The app does not add account records, trip or expense history, or device GPS to that request. Riders are warned not to include passwords, verification codes, account details, or exact locations; Groq processes submitted text under its applicable terms. Fuel-price questions are answered separately using the public EPRA pump-price page and its published validity dates.

When a rider asks about nearby traffic, the app requests foreground location permission and obtains a current position. It sends the coordinates to the Boda-Tracker API only for that traffic request; the API uses them for a TomTom Flow Segment Data lookup. Those coordinates are not forwarded to Groq, included in chat history, or stored in the Boda-Tracker database. TomTom receives the coordinates under its own terms and privacy policy. If location permission is denied, the lookup is not made. Maps and directions requests continue to use the Maps feature; its OpenStreetMap tiles, Photon place search, and OSRM car-profile route estimates do not provide live traffic.

Chat messages are held in app memory for the active screen session and are not saved to the Boda-Tracker database.

## Implemented safeguards and remaining pilot requirements

- Keep operational location history limited to an explicitly active shift, and display a rider-visible tracking state and Android foreground-service notification.
- Store device capture time separately from server receive time; use bounded, idempotent uploads and reject location points outside the active shift.
- Delete location points after 90 days. Trip, expense, and audit records have separate retention rules.
- Restrict trip, expense, summary, and location reads to authenticated SACCO administrators scoped to their own SACCO.
- Confirm lawful purposes and provide appropriate notices/consents before a real-world pilot; background permission does not replace those obligations.
- Test permission revocation, GPS-off state, shift end, account/SACCO suspension, weak connectivity, and Android battery restrictions on supported devices.

## Requirements before pilot

- Establish access, correction, deletion, complaint, and incident workflows.
- Obtain Kenya-specific legal/privacy advice on the Data Protection Act, 2019 and applicable regulations, including whether registration, a DPIA, or other obligations apply.

No legal-compliance claim is made by this document.
