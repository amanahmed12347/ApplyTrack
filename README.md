# ApplyTrack

ApplyTrack is a private job-search workspace. It includes account and session controls, application management, seven hiring statuses, a per-application timeline, interview and assessment scheduling, an upcoming agenda, and in-app reminders.

## Stack

React, JavaScript, Vite, Tailwind CSS, React Router, Axios, and TanStack Query on the web. Node.js 24 LTS, Express, Mongoose, MongoDB, JWT, and bcrypt on the API.

## Local setup on Windows

1. Install [Node.js 24 LTS](https://nodejs.org/en/download) with npm and [MongoDB Community Server](https://www.mongodb.com/docs/v8.0/tutorial/install-mongodb-on-windows/). Make their binaries available to PowerShell, or use their full paths. Run `node --version` and `npm --version`.
2. From the repository root, install the locked dependencies and create your local configuration.

   ```powershell
   npm ci
   Copy-Item .env.example .env
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Set `JWT_SECRET` in `.env` to the generated value. Keep `.env` local. `WEB_ORIGIN` must exactly match the browser URL. `PORT` controls the API port. `MONGO_URI` uses `applytrack_dev` and `TEST_MONGO_URI` uses `applytrack_test`.

3. In a dedicated PowerShell window at the repository root, start a loopback-only MongoDB replica set. Port 27018 and this data directory belong to ApplyTrack.

   ```powershell
   New-Item -ItemType Directory -Force .local/mongo | Out-Null
   mongod --dbpath .local/mongo --replSet applytrack --bind_ip 127.0.0.1 --port 27018
   ```

4. In another PowerShell window at the repository root, initialize the set and start the app.

   ```powershell
   npm run db:init
   npm run dev
   ```

   Open [http://localhost:5173](http://localhost:5173). The frontend proxies API requests to port 4100. The database creates the development and testing databases when their collections are initialized. Use the supplied unauthenticated MongoDB command for local development only.

5. Start the reminder worker in a third PowerShell window at the repository root.

   ```powershell
   npm run worker
   ```

   Keep the worker and MongoDB running to process reminders. The worker resumes persisted work when it restarts. It creates in-app notifications even when the browser is closed. Users see them after opening ApplyTrack. This phase does not send device, email or SMS alerts.

## Tests and checks

Keep MongoDB running while testing.

```powershell
npm run lint
npm test
npm run build
npm run test:browser
npm audit
```

The backend suite uses HTTP requests and the real testing replica set. The Playwright suite uses the production frontend build, a separate localhost port (5174), and the testing database. Install Microsoft Edge if it is unavailable. Run backend and browser suites sequentially when they share a testing database.

## Application tracking

Open **Applications** from the workspace sidebar. Enter a company and job title to save a job. Fill in optional details when you know them. Use the application details page to change hiring status, record a known application date, and review past changes. Edit the submission section to correct a mistaken submission.

Search and filters are stored in the list URL. Use **Archived** to view or restore archived applications. Permanent deletion removes the record from the app immediately and queues cleanup of the record and its history.

Schedule interviews and assessments from an application. **Upcoming** groups scheduled events and standalone reminders into Today, Upcoming and Overdue. Open the header bell for recent notifications, or use the full inbox to read, mark unread, mark all read, or delete. Notification preferences control the display time zone, in-app delivery and defaults for new event reminders. Follow-up reminders are available as reminders attached to an application.

## API

All endpoints use the `/api/v1` prefix.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /health/live | API liveness |
| GET | /health/ready | MongoDB readiness |
| GET | /auth/csrf | Request a CSRF token |
| POST | /auth/register | Register |
| POST | /auth/login | Start a browser session |
| GET | /auth/me | Read the current user and session expiry |
| POST | /auth/logout | End the current session |
| POST | /auth/change-password | Change the password and replace the current session |
| GET | /auth/sessions | List active sessions, 20 per page |
| DELETE | /auth/sessions/:id | Revoke an owned session |
| GET, POST | /applications | List and filter applications, or save a new one |
| GET, PATCH, DELETE | /applications/:id | Read, edit, or queue permanent deletion |
| PATCH | /applications/:id/status | Set any hiring status with an optional reason and effective date |
| PATCH | /applications/:id/archive | Archive or restore by sending `archived` as a boolean |
| GET | /applications/:id/activities | Read an application's immutable activity history |
| GET, POST | /applications/:id/interviews | List and schedule an application's interviews and assessments |
| GET | /interviews | List events across active applications |
| GET, PATCH | /interviews/:id | Read or edit event details, including outcome |
| POST | /interviews/:id/reschedule, /cancel, /complete | Update a schedule, cancel, complete or record a no-show |
| GET, POST | /reminders | List reminders or create a custom or follow-up reminder |
| GET, PATCH | /reminders/:id | Read a reminder or edit a user-managed reminder |
| POST | /reminders/:id/cancel | Cancel a user-managed reminder |
| GET | /activities/upcoming | Read the paginated agenda |
| GET | /notifications | Read the inbox, unread count and bulk-read watermark |
| PATCH, DELETE | /notifications/:id/read, /notifications/:id | Change read state or delete a notification |
| POST | /notifications/read-all | Mark notifications read through a supplied sequence |
| GET, PATCH | /users/me/settings/notifications | Read or update notification preferences and display time zone |

## Technical decisions

- Use one Express API and serve the Vite build from Express for a same-origin deployment. Run `npm run build` then `npm start` to try the combined server. For production set `NODE_ENV=production`, use an HTTPS `WEB_ORIGIN`, and configure TLS at the reverse proxy.
- Authentication uses 24-hour signed JWTs in HttpOnly cookies. Production uses Secure, SameSite=Lax, host-only cookies. MongoDB stores hashed session identifiers and checks session and password versions on every authenticated request.
- Unsafe auth requests require the configured origin and a signed CSRF token in `X-CSRF-Token`. Request the token using the same browser cookie jar before the write.
- A normalized unique email index prevents duplicate registrations. Bcrypt uses cost 12 in development and production. Password changes run in a transaction and invalidate all previous sessions. Session revocation uses an atomic owner-and-active-state filter and requires no version header.
- Rate limits run in memory for a single API process. A multi-instance deployment would need a shared limiter and a trusted proxy configuration for client IPs.
- Application and history writes use the same MongoDB transaction. Application dates are calendar dates, separate from the time a record was saved and the time a submission was recorded. Leaving the application date blank preserves it as unknown.
- Application creation requires an `Idempotency-Key` (a UUID works). The same key and data return the existing record during the receipt window (at least 24 hours). Reusing the key with different data returns 409. Edits, status changes, archive and restore, and deletion require the record's `If-Match` version. A stale version returns 409.
- MongoDB enforces confirmed posting identities per owner, including archived records. URLs keep job-identifying parameters and drop known trackers. Generic listing pages and missing URLs can be saved without a posting identity. A duplicate conflict includes the owner's existing application ID when available.
- The API runs a small cleanup worker that resumes durable deletion tasks when it restarts. A 202 response confirms that the application is hidden and cleanup is queued. Each cleanup batch uses a transaction and retries failed work.
- Interviews and assessments share one collection and have their own status. Event and reminder creates use `Idempotency-Key`. Scheduling and notification edits use `If-Match`. Event writes accept explicit instants with an offset or local date-time values with an IANA zone. Ambiguous local times require the earlier or later occurrence. ApplyTrack stores UTC instants and retains the selected zone. Overlap checks allow a one-hour window when an event has no end time.
- Reminders default to 24 hours and 1 hour before events. A reschedule commits the new schedule, history, and replacement reminders together. Delivered notifications remain readable and show when they refer to a previous schedule. Archiving cancels pending reminders, and restoring keeps them cancelled. Moving into Offer, Rejected or Withdrawn cancels pending reminders unless the user chooses to keep them. Event status stays independent.
- The reminder worker polls MongoDB every 15 seconds and uses renewable 60-second leases. It retries failed deliveries up to five attempts, expires event reminders after the event starts, and catches up custom or follow-up reminders for up to seven days. The inbox polls every 30 seconds while visible. Bulk read uses the owner-local `throughSequence` from the inbox response, so notifications delivered after that response stay unread.
- The agenda shows the next 90 days by default together with overdue items. Follow-ups here are standalone reminders related to an application. The API accepts fixed reminder instants, while the schedule form offers custom offsets.
- The ZIPs are preserved locally as reference material. Git ignores them, the local database, credentials, build output, logs, and dependencies.
