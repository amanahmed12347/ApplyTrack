# ApplyTrack

ApplyTrack is a private job-search workspace with a dashboard, application list and board, calendar, hiring history, interviews and assessments, follow-ups, in-app reminders, private resume versions, notes, and recruiter contacts.

## Project at a glance

- **Purpose:** Track job applications, interviews, reminders, and résumé versions in one place. A Chrome extension can capture supported job postings for review.
- **Engineering:** React and Express share an HTTP API backed by MongoDB. The API exposes separate liveness and database-readiness endpoints, and a background worker processes reminders and file scanning.
- **Try it:** Follow the [Windows setup](#local-setup-on-windows) and run the [test and build checks](#tests-and-checks).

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

   Open [http://localhost:5175](http://localhost:5175). The frontend proxies API requests to port 4100. The database creates the development and testing databases when their collections are initialized. Use the supplied unauthenticated MongoDB command for local development only.

5. Start the worker in a third PowerShell window at the repository root.

   ```powershell
   npm run worker
   ```

   Keep the worker and MongoDB running to process reminders, scan resume uploads and finish file cleanup. The worker resumes persisted work when it restarts. Notifications are in-app and appear when users open ApplyTrack.

### Private PDF storage and scanning

Use the official [ClamAV portable Windows ZIP](https://www.clamav.net/downloads). Extract it to a user-local folder. Create a signature database directory and a `freshclam.conf` outside the repository with these entries, replacing the example path.

```text
DatabaseDirectory C:\path\to\clamav\database
DatabaseMirror database.clamav.net
```

Run `freshclam.exe --config-file=C:\path\to\freshclam.conf` to download or refresh the local signatures. Set `RESUME_CLAMSCAN_EXE` to the full path to `clamscan.exe` and `RESUME_CLAMAV_DB` to the full signature directory in `.env`. Restart the worker after editing `.env`. Refresh signatures regularly. The worker requires a successful local scan before making a PDF available, and stale, unavailable or failed scanning keeps the file inaccessible. ClamAV reads the PDF locally.

On Windows the default private storage base is `%LOCALAPPDATA%\ApplyTrack\resumes`. Set `RESUME_STORAGE_DIR` to override the base for both API and worker. ApplyTrack appends the database name, so development and test files use distinct directories. Use a private persistent directory outside the repository, or the ignored `.local/resumes` for local development. Keep filesystem access restricted to the service account. Back up the MongoDB database and file directory together to preserve resume availability.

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

Schedule interviews and assessments from an application. **Upcoming** groups scheduled events, pending follow-up tasks, and standalone reminders into Today, Upcoming and Overdue. Open the header bell for recent notifications, or use the full inbox to read, mark unread, mark all read, or delete. Notification preferences control the display time zone, in-app delivery and defaults for new event reminders.

Use **Resumes** to upload private PDFs, track scan state, rename, download or archive immutable versions. Select a ready version on an application and explicitly change or detach it when needed. The application detail page also holds plain-text notes, recruiter contacts, and follow-ups with a due time, optional reminder and outcome.

Use **Dashboard** to review counts, hiring rates, recent activity and upcoming work. **Board view** shows active applications in seven paginated status columns. Use the status controls to move a card and choose what happens to its reminders. **Calendar** shows activities and reminders in the workspace time zone. Select a date to see its items, schedule an activity, or open an event to reschedule it.

### Analytics definitions

- Total counts tracked application records, including saved jobs. Status counts reflect the current status. A submission requires the existing submission marker. Monthly bars count known actual application dates and include zero months. Unknown dates are shown separately.
- Response rate divides applications with an explicitly recorded employer response by submitted applications. Record or correct the response in **Edit application**. A response can be recorded without a known response date.
- Interview conversion counts distinct submitted applications that have reached Interview status or have a scheduled or completed interview. Multiple rounds count once. The dashboard uses existing activity history and interview records, and you can correct the interview fact in **Edit application**.
- Both rates show their numerator and denominator. A zero denominator displays **Not enough data**. An explicit submission-date cohort excludes unknown dates. Default metrics exclude archived and deleted records.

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
| GET, POST | /resumes | List owned versions or submit a multipart upload with `file`, `name`, and `versionLabel` |
| GET, PATCH, DELETE | /resumes/:id | View metadata, rename, archive or restore, or queue eligible deletion |
| GET | /resumes/:id/file | Download an authorized, verified PDF attachment |
| GET, POST | /applications/:id/notes | List or create a note or follow-up |
| GET, PATCH, DELETE | /notes/:id | View, edit, reschedule or delete a note |
| POST | /notes/:id/complete, /notes/:id/cancel | Complete or cancel a follow-up |
| GET | /follow-ups | List follow-ups by state and date, with an overdue filter |
| GET | /dashboard/summary, /dashboard/monthly | Current totals, hiring rates, and date-only monthly submission counts |
| GET | /dashboard/recent, /dashboard/commitments | Recent applications and activity, scheduled events, and follow-up counts |
| GET | /activities/calendar | Activities and reminders for an inclusive local date range, up to 93 days |
| POST | /applications/duplicate-check | Review confirmed and possible matches from the signed-in account |
| POST | /applications/:id/posting-instances | Create a deliberate repost from a confirmed match, with a reason and idempotency key |

## Technical decisions

- Use one Express API and serve the Vite build from Express for a same-origin deployment. Run `npm run build` then `npm start` to try the combined server. For production set `NODE_ENV=production`, use an HTTPS `WEB_ORIGIN`, and configure TLS at the reverse proxy.
- Authentication uses 24-hour signed JWTs in HttpOnly cookies. Production uses Secure, SameSite=Lax, host-only cookies. MongoDB stores hashed session identifiers and checks session and password versions on every authenticated request.
- Unsafe auth requests require the configured origin and a signed CSRF token in `X-CSRF-Token`. Request the token using the same browser cookie jar before the write.
- A normalized unique email index prevents duplicate registrations. Bcrypt uses cost 12 in development and production. Password changes run in a transaction and invalidate all previous sessions. Session revocation uses an atomic owner-and-active-state filter and requires no version header.
- Rate limits run in memory for a single API process. A multi-instance deployment would need a shared limiter and a trusted proxy configuration for client IPs.
- Application and history writes use the same MongoDB transaction. Application dates are calendar dates, separate from the time a record was saved and the time a submission was recorded. Leaving the application date blank preserves it as unknown.
- Application creation requires an `Idempotency-Key` (a UUID works). The same key and data return the existing record during the receipt window (at least 24 hours). Reusing the key with different data returns 409. Edits, status changes, archive and restore, and deletion require the record's `If-Match` version. A stale version returns 409.
- MongoDB enforces confirmed posting identities per owner, including archived records. URLs keep job-identifying parameters and drop known trackers. Possible matches use normalized company and title with the same or unknown location. They warn without blocking a separate save. The duplicate review can open or restore an owned match. A deliberate repost requires a reason and a shared confirmed identity, then receives a server-generated posting-instance ID. Normal saves continue to detect reposts even after the original record is deleted.
- The API runs a small cleanup worker that resumes durable deletion tasks when it restarts. A 202 response confirms that the application is hidden and cleanup is queued. Each cleanup batch uses a transaction and retries failed work.
- Interviews and assessments share one collection and have their own status. Event and reminder creates use `Idempotency-Key`. Scheduling and notification edits use `If-Match`. Event writes accept explicit instants with an offset or local date-time values with an IANA zone. Ambiguous local times require the earlier or later occurrence. ApplyTrack stores UTC instants and retains the selected zone. Overlap checks allow a one-hour window when an event has no end time.
- Reminders default to 24 hours and 1 hour before events. A reschedule commits the new schedule, history, and replacement reminders together. Delivered notifications remain readable and show when they refer to a previous schedule. Archiving cancels pending reminders, and restoring keeps them cancelled. Moving into Offer, Rejected or Withdrawn cancels pending reminders unless the user chooses to keep them. Event status stays independent.
- The reminder worker polls MongoDB every 15 seconds and uses renewable 60-second leases. It retries failed deliveries up to five attempts, expires event reminders after the event starts, and catches up custom or follow-up reminders for up to seven days. The inbox polls every 30 seconds while visible. Bulk read uses the owner-local `throughSequence` from the inbox response, so notifications delivered after that response stay unread.
- The agenda shows the next 90 days by default together with overdue items. The event API accepts fixed reminder instants, while the schedule form offers custom offsets. Phase 3 standalone follow-up reminders stay in place. New follow-ups are tasks in Notes, with a schedule version and their own reminder lifecycle. The worker checks the source version before delivery. Older standalone reminders keep their previous behavior and are not copied into tasks.
- Resume uploads are bounded at 5 MiB, with up to 20 active versions per account. Uploads use private filesystem storage and MongoDB metadata. The worker retries interrupted work, quarantines files until scanning completes and checks file integrity before making a version ready. Download rechecks the stored content hash. A linked version can be archived, and permanent deletion requires detaching its live applications first.
- Application create and edit accept an optional `resumeId` and a contact list of up to ten entries. A null `resumeId` on edit detaches the version. Application details keep the submitted version snapshot even after a rename or archive. Contacts are returned in the owned application detail and excluded from activity metadata. Note and follow-up creation use `Idempotency-Key`. Follow-up reminder offsets use minutes before the due time, and zero means at the due time.
- The ZIPs are preserved locally as reference material. Git ignores them, the local database, credentials, build output, logs, and dependencies.

## Chrome extension

The unpacked Manifest V3 extension lives in [extension](extension). It reads the active posting when you open the popup or click **Re-extract**, shows an editable draft, checks for duplicates and saves the application through the existing API after you confirm. Adapters cover common LinkedIn Jobs, Indeed and Naukri layouts. The generic extractor uses JobPosting structured data and may fall back to visible page fields. Manual entry is available for incomplete or restricted pages.

1. Start ApplyTrack using the local setup above. Open [ApplyTrack](http://localhost:5175) and sign in.
2. In Chrome, enter `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the repo’s `extension` directory. There is no build step.
3. Open **Account security**, confirm your password under **Chrome extension**, and choose **Authorize Chrome extension**. Copy the pairing token into the extension and choose **Connect**.
4. Open an individual job posting and click **ApplyTrack** in the toolbar. Check the company, title, and any optional details. The initial status is **Saved** and the application date is blank. Choose **Save application**, then **Open application** to check the record. A confirmed match links to the existing record. Use the web app to restore an archived record or enter a deliberate repost.

The extension requests `activeTab` and `scripting` for user-triggered extraction. It uses `storage` for the reviewed draft and pairing credential, and a localhost host permission for the development API. The service worker sends API requests only to the fixed API origin in [origins.js](extension/origins.js) and rejects redirects. A production distribution needs fixed HTTPS origins and a matching production host permission. The content extractor reads page data in the isolated world, with no credential access.

Pairing uses a 24-hour JWT with its own audience and server-side session. It grants application creation, application summary access and duplicate checks. You can revoke access from **Active sessions** or disconnect in the popup. The credential, draft and pending save key last for the Chrome session, including popup closures and service-worker restarts. Restarting Chrome clears them. If a save outcome was uncertain when Chrome closed, check the dashboard before entering the job again. Layout changes, sign-in walls and restricted tabs can limit extraction.

The web endpoint `POST /api/v1/auth/extension-sessions` issues the credential after password confirmation. Under `/api/v1/extension`, the bearer routes are `GET /ping`, `DELETE /session`, `POST /applications/duplicate-check`, `POST /applications`, and `GET /applications/:id`. Sessions carry a kind and scopes. The existing Applications collection stores the trusted creation origin and optional external posting ID.

Run `npm test` for API coverage. Build with `npm run build`, install Playwright Chromium with `npx playwright install chromium` if missing, then run `npm run test:browser -- --project=desktop extension.spec.js` for extraction fixtures and the unpacked extension test against the dedicated test database.

### Optional AI job search

**Page** uses the existing DOM adapters and works without an API key. **AI Search** searches for the exact public posting on each extraction. **Hybrid** starts with the page and searches when company, title, location, or description is missing. **Search with AI** starts a search on demand. Review the fields, source links, and any disagreements before saving. ApplyTrack keeps edits and page values, and fills missing fields from an exact search result. Conflicting AI values can be applied individually.

1. Set `AI_SEARCH_ENABLED=true` and `AI_SEARCH_API_KEY` to your OpenAI API key in the backend `.env`. The default `AI_SEARCH_MODEL` is `gpt-5.4-mini`. Optional settings are `AI_SEARCH_TIMEOUT_MS` (18,000 by default, 1,000–22,000 supported) and `AI_SEARCH_CACHE_SECONDS` (300 by default, 0–900 supported).
2. Restart the backend and reload ApplyTrack on `chrome://extensions`. Pair again from **Account security** if the extension asks you to reconnect for the new `jobs:extract` scope.
3. Open a posting, open **Extraction settings** in the popup, and opt in to **Allow AI search**. Choose **Hybrid** and click **Re-extract**, or click **Search with AI**. For a generic company site, approve the displayed public URL before searching. Turn off **Allow AI search** when you want to return to Page mode.

ApplyTrack uses the OpenAI Responses API with hosted web search and strict structured output. One API key covers search and extraction, and the API exposes retrieval sources that ApplyTrack checks against the normalized posting identity before filling fields. The recommended model supports both features and requires a billed API tier. Search calls and model tokens are metered. Published limits vary by API tier. [Web search](https://developers.openai.com/api/docs/guides/tools-web-search) · [Model and limits](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Pricing](https://platform.openai.com/pricing)

Gemini also provides Google Search grounding and citations, with tool quotas, structured-output support, and free-tier availability varying by model. OpenRouter offers hosted search and model-specific structured output, with search-provider fees and privacy policies to review. Combining a dedicated search API such as Brave with a model gives more control over the retrieved results and adds a second service and request. ApplyTrack uses one provider to keep the setup and verification path simple. Search latency and retrieval coverage vary by site, and an indexed listing may be stale. [Gemini grounding](https://ai.google.dev/gemini-api/docs/google-search) · [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) · [OpenRouter web search](https://openrouter.ai/tool/web-search/) · [OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs) · [Brave pricing](https://api-dashboard.search.brave.com/documentation/pricing)

The scoped endpoint `POST /api/v1/extension/extract-job` accepts a public job URL and explicit consent. Only its normalized public URL and posting identity go to OpenAI. Account records, draft text, page contents, and credentials stay in ApplyTrack. The server contacts the fixed provider endpoint and does not fetch job URLs. Provider data retention follows the provider's API policy. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

Verified public results may be reused from a short in-process cache. **Refresh AI search** requests fresh results. Closing the popup preserves the draft and search state for the Chrome session. Cancelling discards the pending result, though a provider request already sent can still be billed. An interrupted search can be restarted manually. The extension leaves the page draft available when search fails or cannot identify the exact posting. Current job availability still requires review.

Run `node --test backend/test/extraction.test.js` for deterministic provider, URL, and merge tests. The unpacked Chromium test uses mocked search responses, and neither suite makes billable calls.
