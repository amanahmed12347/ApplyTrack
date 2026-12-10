# ApplyTrack

ApplyTrack is a private job-search workspace. The first release includes registration, sign-in, sign-out, a protected workspace, password changes, and browser session management.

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

## Technical decisions

- Use one Express API and serve the Vite build from Express for a same-origin deployment. Run `npm run build` then `npm start` to try the combined server. For production set `NODE_ENV=production`, use an HTTPS `WEB_ORIGIN`, and configure TLS at the reverse proxy.
- Authentication uses 24-hour signed JWTs in HttpOnly cookies. Production uses Secure, SameSite=Lax, host-only cookies. MongoDB stores hashed session identifiers and checks session and password versions on every authenticated request.
- Unsafe auth requests require the configured origin and a signed CSRF token in `X-CSRF-Token`. Request the token using the same browser cookie jar before the write.
- A normalized unique email index prevents duplicate registrations. Bcrypt uses cost 12 in development and production. Password changes run in a transaction and invalidate all previous sessions. Session revocation uses an atomic owner-and-active-state filter and requires no version header.
- Rate limits run in memory for a single API process. A multi-instance deployment would need a shared limiter and a trusted proxy configuration for client IPs.
- The ZIPs are preserved locally as reference material. Git ignores them, the local database, credentials, build output, logs, and dependencies.
