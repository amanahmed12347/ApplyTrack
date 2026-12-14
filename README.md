# ApplyTrack

**A job-search workspace for tracking applications, interviews, and follow-ups.**

ApplyTrack combines a private dashboard with a Chrome extension that captures job details for review. Save a posting, track its hiring history, and keep related interviews, recruiter contacts, and resume versions in one place.

![React](https://img.shields.io/badge/React-frontend-087ea4)
![Node.js](https://img.shields.io/badge/Node.js-24%20LTS-339933)
![Express](https://img.shields.io/badge/Express-REST%20API-222222)
![MongoDB](https://img.shields.io/badge/MongoDB-replica%20set-47a248)
![Chrome](https://img.shields.io/badge/Chrome-Manifest%20V3-4285f4)

[Source code](https://github.com/amanahmed12347/ApplyTrack) · [Issues](https://github.com/amanahmed12347/ApplyTrack/issues) · [Local setup](#getting-started)

## Contents

- [About the project](#about-the-project)
- [Key features](#key-features)
- [Technology stack](#technology-stack)
- [Screenshots](#screenshots)
- [System architecture](#system-architecture)
- [Job extraction workflow](#job-extraction-workflow)
- [Project structure](#project-structure)
- [Database design](#database-design)
- [REST API overview](#rest-api-overview)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Chrome extension installation](#chrome-extension-installation)
- [Security features](#security-features)
- [Testing and verification](#testing-and-verification)
- [Known limitations](#known-limitations)
- [Future improvements](#future-improvements)
- [Author and license](#author-and-license)

## About the project

Job searches span job boards, forms, calendars, email, and multiple resume versions. ApplyTrack gives each posting a single record with its status, history, and next actions. The browser extension cuts down on repetitive entry, while review and duplicate checks keep the user in control of what gets saved.

## Key features

| Area | What you can do |
| --- | --- |
| Account security | Register, sign in, change passwords, pair the extension, and revoke sessions. |
| Application tracker | Search and filter applications, move them through seven hiring statuses, review their activity history, and archive or restore records. |
| Interviews and assessments | Schedule rounds, record outcomes, and review upcoming work in the agenda or calendar. |
| Reminders and notifications | Set reminders and receive in-app notifications through a background worker. |
| Resume library | Upload private PDF versions, monitor scan status, and associate a ready version with an application. |
| Recruiter contacts and follow-ups | Keep contacts, plain-text notes, due dates, reminders, and outcomes with the application. |
| Dashboard and Kanban | Review status counts, monthly submissions, response and interview rates, and active applications by column. |
| Duplicate review | Check confirmed posting identity and possible matches. Restore archived records or record a deliberate repost with a reason. |
| Chrome capture | Extract details from supported job pages into an editable draft. Confirm the save after checking for duplicates. |
| Optional AI-assisted capture | Page, AI Search, and Hybrid modes are implemented. Exact posting checks and form population are covered by mocked provider tests. A live provider run remains unverified. |

Response rate uses explicitly recorded employer responses. Interview conversion counts distinct submitted applications that reach the interview stage or have a qualifying interview. Known actual application dates drive monthly submission counts.

## Technology stack

| Area | Technologies |
| --- | --- |
| Frontend | React, Vite, Tailwind CSS, React Router, TanStack Query, Axios |
| Backend and database | Node.js 24 LTS, Express, MongoDB replica set, Mongoose |
| Authentication and validation | JWT, bcrypt, HttpOnly cookies, CSRF tokens, Zod, Helmet, express-rate-limit |
| Extension | Chrome Manifest V3, JavaScript, service worker, activeTab and scripting APIs |
| Optional search | OpenAI Responses API with hosted web search and structured output |
| Background processing | Node.js worker with MongoDB leases for reminders, resume scans, and cleanup |
| Storage and scanning | Private filesystem PDF storage, ClamAV |
| Testing and development | Node.js test runner, Playwright, npm, ESLint, Git |

## Screenshots

Captured from the running application with fictional account and job data. The extension review uses a mocked search response.

![ApplyTrack Dashboard](assets/screenshots/dashboard.png)

| Application board | Calendar |
| --- | --- |
| ![ApplyTrack Application board](assets/screenshots/kanban.png) | ![ApplyTrack Calendar](assets/screenshots/calendar.png) |

<details>
<summary>More workspace screens</summary>

- [Landing page](assets/screenshots/landing.png)
- [Registration](assets/screenshots/register.png)
- [Sign in](assets/screenshots/login.png)
- [Applications list](assets/screenshots/applications.png)
- [Add application](assets/screenshots/add-application.png)
- [Application details](assets/screenshots/application-details.png)
- [Activity history](assets/screenshots/activity-timeline.png)
- [Upcoming agenda](assets/screenshots/upcoming.png)
- [Interview scheduling](assets/screenshots/schedule-interview.png)
- [Private resume library](assets/screenshots/resumes.png)
- [Notes, contacts, and follow-ups](assets/screenshots/notes-contacts-follow-ups.png)
- [Notifications](assets/screenshots/notifications.png)
- [Account security](assets/screenshots/account-security.png)
- [Duplicate review](assets/screenshots/duplicates.png)

</details>

<details>
<summary>Chrome extension screens</summary>

![ApplyTrack Extension pairing](assets/screenshots/chrome-extension.png)

![ApplyTrack Extension review with mocked AI search](assets/screenshots/extension-review.png)

</details>

<details>
<summary>Mobile screens</summary>

- [Mobile landing page](assets/screenshots/mobile-landing.png)
- [Mobile dashboard](assets/screenshots/mobile-dashboard.png)
- [Mobile calendar](assets/screenshots/mobile-calendar.png)

</details>

## System architecture

```mermaid
flowchart LR
    U["User"] --> F["React workspace"]
    U --> E["Chrome extension"]
    F --> API["Express REST API"]
    E --> API
    API --> Auth["Cookie and bearer session checks"]
    Auth --> S["Application and scheduling services"]
    Auth --> AI["Optional job extraction service"]
    S --> DB[("MongoDB replica set")]
    Auth --> DB
    S --> Files["Private PDF storage"]
    AI --> Search["OpenAI hosted web search"]
    W["Background worker"] --> DB
    W --> Files
    W --> Scan["ClamAV"]
    W --> N["In-app inbox records"]
    N --> DB
```

## Job extraction workflow

```mermaid
flowchart TD
    A["Open a posting and invoke the extension"] --> B["Capture the active tab URL"]
    B --> C["Read available page fields"]
    C --> D{"Opted into AI search and mode calls for it?"}
    D -->|Yes| E["Normalize the public URL and search"]
    E --> F["Check the returned source against posting identity"]
    F --> G["Validate structured fields and merge exact matches"]
    D -->|Page mode| H["Populate review form"]
    G --> H
    F -->|Unverified or unavailable| H
    H --> I["User edits and confirms save"]
    I --> J["Check for duplicate applications"]
    J --> K["Save reviewed application and activity"]
    K --> L[("MongoDB")]
```

The draft stays editable through the review. Hybrid fills missing fields when a matching source is available, and conflicts appear for review. The extension keeps the existing save and duplicate workflow for all modes.

## Project structure

```text
frontend/src/        React workspace, tracking, scheduling, and records screens
frontend/test/       Playwright regression tests
backend/src/         Express routes, services, MongoDB models, and workers
backend/test/        HTTP, domain, and extraction tests
extension/           Unpacked Chrome extension and page extractors
shared/              Shared application field definitions
scripts/             Database initialization and browser test server
assets/screenshots/   Application captures using fictional data
```

## Database design

```mermaid
erDiagram
    USER ||--o{ SESSION : owns
    USER ||--o{ APPLICATION : tracks
    USER ||--o{ RESUME : uploads
    USER ||--o{ REMINDER : owns
    USER ||--o{ NOTIFICATION : receives
    APPLICATION ||--o{ APPLICATION_ACTIVITY : records
    APPLICATION ||--o{ INTERVIEW : schedules
    APPLICATION ||--o{ NOTE : contains
    APPLICATION o{--o| RESUME : references
    INTERVIEW o|--o{ REMINDER : schedules
    REMINDER ||--o| NOTIFICATION : delivers
```

Recruiter contacts live within applications. Notes also represent follow-up tasks. Interview and assessment records share a collection. Resume PDFs live in private storage, with MongoDB storing scan state and file metadata. Idempotency receipts support retry-safe writes, and deletion tasks track deferred cleanup.

## REST API overview

All paths use the `/api/v1` prefix. Browser writes use the signed-in cookie and CSRF token. Extension routes use the paired bearer token.

### Health and authentication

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
| POST | /auth/extension-sessions | Authorize a scoped extension session with password confirmation |

### Applications

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | /applications | List and filter applications, or save a new one |
| GET, PATCH, DELETE | /applications/:id | Read, edit, or queue permanent deletion |
| PATCH | /applications/:id/status | Set any hiring status with an optional reason and effective date |
| PATCH | /applications/:id/archive | Archive or restore by sending `archived` as a boolean |
| GET | /applications/:id/activities | Read an application's immutable activity history |

### Interviews, assessments and reminders

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | /applications/:id/interviews | List and schedule an application's interviews and assessments |
| GET | /interviews | List events across active applications |
| GET, PATCH | /interviews/:id | Read or edit event details, including outcome |
| POST | /interviews/:id/reschedule, /interviews/:id/cancel, /interviews/:id/complete | Update a schedule, cancel, complete or record a no-show |
| GET, POST | /reminders | List reminders or create a custom or follow-up reminder |
| GET, PATCH | /reminders/:id | Read a reminder or edit a user-managed reminder |
| POST | /reminders/:id/cancel | Cancel a user-managed reminder |
| GET | /activities/upcoming | Read the paginated agenda |

### Notifications

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /notifications | Read the inbox, unread count and bulk-read watermark |
| PATCH, DELETE | /notifications/:id/read, /notifications/:id | Change read state or delete a notification |
| POST | /notifications/read-all | Mark notifications read through a supplied sequence |
| GET, PATCH | /users/me/settings/notifications | Read or update notification preferences and display time zone |

### Private resumes

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | /resumes | List owned versions or submit a multipart upload with `file`, `name`, and `versionLabel` |
| GET, PATCH, DELETE | /resumes/:id | View metadata, rename, archive or restore, or queue eligible deletion |
| GET | /resumes/:id/file | Download an authorized, verified PDF attachment |

### Notes and follow-ups

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | /applications/:id/notes | List or create a note or follow-up |
| GET, PATCH, DELETE | /notes/:id | View, edit, reschedule or delete a note |
| POST | /notes/:id/complete, /notes/:id/cancel | Complete or cancel a follow-up |
| GET | /follow-ups | List follow-ups by state and date, with an overdue filter |

### Dashboard and calendar

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /dashboard/summary, /dashboard/monthly | Current totals, hiring rates, and date-only monthly submission counts |
| GET | /dashboard/recent, /dashboard/commitments | Recent applications and activity, scheduled events, and follow-up counts |
| GET | /activities/calendar | Activities and reminders for an inclusive local date range, up to 93 days |

### Duplicate detection

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /applications/duplicate-check | Review confirmed and possible matches from the signed-in account |
| POST | /applications/:id/posting-instances | Create a deliberate repost from a confirmed match, with a reason and idempotency key |

### Chrome extension and AI extraction

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /extension/ping | Verify session and discover AI search availability |
| DELETE | /extension/session | Revoke the current extension session |
| POST | /extension/applications/duplicate-check | Check duplicates for the authenticated owner |
| POST | /extension/applications | Save a reviewed application |
| GET | /extension/applications/:id | Read an owned application summary |
| POST | /extension/extract-job | Search a public posting with explicit consent and extraction scope |

Creation endpoints that support retry protection accept `Idempotency-Key`. Versioned edits send `If-Match` and return HTTP 409 for stale versions. Calendar ranges use the workspace time zone.

## Getting started

Clone the repository, then run the Windows setup from the project directory.

```powershell
git clone https://github.com/amanahmed12347/ApplyTrack.git
Set-Location ApplyTrack
```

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

For a same-origin server, run `npm run build` followed by `npm start`. Set `NODE_ENV=production` and an HTTPS `WEB_ORIGIN` when serving behind a TLS reverse proxy. Keep the reminder worker running separately.

## Environment variables

| Variable | Purpose | Required | Safe example |
| --- | --- | --- | --- |
| PORT | Express port | Default | 4100 |
| WEB_ORIGIN | Exact browser origin for web auth and Vite | Yes | http://localhost:5175 |
| MONGO_URI | Development replica-set URI | Yes | mongodb://127.0.0.1:27018/applytrack_dev?replicaSet=applytrack |
| TEST_MONGO_URI | Isolated database for tests | For tests | mongodb://127.0.0.1:27018/applytrack_test?replicaSet=applytrack |
| JWT_SECRET | Session signing secret | Yes | Generate locally |
| NODE_ENV | Runtime environment | Default | development |
| RESUME_STORAGE_DIR | Private resume storage base | Optional | .local/resumes |
| RESUME_CLAMSCAN_EXE | Absolute path to clamscan.exe | For resume scanning | C:\tools\clamav\clamscan.exe |
| RESUME_CLAMAV_DB | Absolute path to ClamAV signatures | For resume scanning | C:\tools\clamav\database |
| AI_SEARCH_ENABLED | Enables backend AI search | Optional | false |
| AI_SEARCH_API_KEY | Provider key | For AI search | Leave empty in shared configuration |
| AI_SEARCH_MODEL | Responses API model | Optional | gpt-5.4-mini |
| AI_SEARCH_TIMEOUT_MS | Provider deadline | Optional | 18000 |
| AI_SEARCH_CACHE_SECONDS | Verified public result cache lifetime | Optional | 300 |

## Chrome extension installation

1. Open Chrome’s `chrome://extensions` page and enable **Developer mode**.
2. Select **Load unpacked** and choose the [extension](extension) folder.
3. Sign into ApplyTrack and open **Account security**. Confirm your password and authorize the Chrome extension.
4. Use **Copy token**, paste it into the popup, and select **Connect**.
5. Open a job posting, run extraction, and review the draft before selecting **Save application**.

For optional AI search, set `AI_SEARCH_ENABLED=true` and configure `AI_SEARCH_API_KEY` in the backend environment. Restart the API, reload the extension, and pair again if the new scope is needed. In the popup, enable **Allow AI search** and choose **Hybrid** or **AI Search**. Generic company-site URLs require confirmation before search. [OpenAI web search and configuration](https://developers.openai.com/api/docs/guides/tools-web-search)

## Security features

- Browser JWTs use HttpOnly cookies. Production cookie handling requires HTTPS. MongoDB stores hashed session identifiers and supports revocation.
- Bcrypt protects account passwords. Authenticated browser writes use origin and CSRF checks. Extension sessions use a separate audience and scoped bearer access.
- The API validates inputs and checks record ownership. MongoDB-backed posting identity protects against confirmed duplicates, and idempotency keys protect retried saves.
- Resume downloads require ownership, a clean scan, and a matching file hash. PDF storage is private.
- Login, registration, and AI search have rate limits. AI credentials stay in the backend. The external provider receives the normalized public posting URL and identity after consent.

## Testing and verification

Start the development MongoDB replica set before running these checks. Backend and browser suites share a separate test database, so run them sequentially. Playwright uses Microsoft Edge for web regression tests and Chromium for the unpacked extension.

```powershell
npx playwright install chromium
npm test -- --test-concurrency=1
npm run build
npm run test:browser
npm run lint
npm audit
```

For a focused extension run, use `npm run test:browser -- --project=desktop extension.spec.js`. For deterministic AI extraction tests, use `node --test backend/test/extraction.test.js`. Those tests use mocked provider responses.

Portfolio verification passed 39 backend tests and 14 applicable browser tests across runs. The two mobile tests that hit the registration rate limit passed on a fresh test server. Production build and lint passed, and the dependency audit reported zero vulnerabilities.

## Known limitations

- Extension extraction depends on the site layout, page access, and available job data. Manual entry is available.
- AI search needs a configured provider, a public source for the exact posting, and user consent. Live provider verification is pending.
- Notifications are in-app. The worker must be running to deliver reminders and process scans.
- Resume downloads require a configured, current ClamAV database. The development extension targets local ApplyTrack origins. A hosted build needs its own HTTPS origin and matching extension host permissions.

## Future improvements

- Verify a live provider search through review and save once authorized provider credentials are available.
- Expand site compatibility tests as job boards change their layouts.

## Author and license

Maintained by [amanahmed12347](https://github.com/amanahmed12347). License selection is pending.
