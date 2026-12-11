import mongoose from 'mongoose'
import { createApp } from '../backend/src/app.js'
import { readConfig } from '../backend/src/config.js'
import { Session, User } from '../backend/src/auth/models.js'
import { initApplications } from '../backend/src/applications/models.js'
import { startDeletionWorker } from '../backend/src/applications/deletions.js'
import { initScheduling } from '../backend/src/scheduling/models.js'
import { startReminderWorker } from '../backend/src/scheduling/worker.js'
import { Note } from '../backend/src/notes/model.js'
import { Resume } from '../backend/src/resumes/model.js'
import { localStorage } from '../backend/src/resumes/storage.js'
import { clamScanner, startResumeWorker } from '../backend/src/resumes/worker.js'

const mongoUri = new URL(process.env.TEST_MONGO_URI)
if (mongoUri.pathname !== '/applytrack_test' || mongoUri.pathname === new URL(process.env.MONGO_URI).pathname) {
  throw new Error('Browser tests require a separate applytrack_test database.')
}
const config = readConfig({
  ...process.env, NODE_ENV: 'test', MONGO_URI: mongoUri.href, WEB_ORIGIN: 'http://localhost:5174', PORT: '5174',
  AI_SEARCH_ENABLED: 'false', AI_SEARCH_API_KEY: '',
})
await mongoose.connect(config.mongoUri, { dbName: 'applytrack_test', serverSelectionTimeoutMS: 5000 })
await Promise.all([User.init(), Session.init(), initApplications(), initScheduling(), Note.init(), Resume.init()])
startDeletionWorker()
startReminderWorker({ intervalMs: 1000 })
const resumeStorage = localStorage('.local/resumes/browser-tests')
// This entry point is restricted to the test database. Use the real scanner when configured.
const scan = process.env.RESUME_CLAMSCAN_EXE && process.env.RESUME_CLAMAV_DB ? clamScanner() : async () => 'clean'
startResumeWorker(resumeStorage, scan, 1000)
createApp(config, { bcryptCost: 4, resumeStorage }).listen(config.port, 'localhost')
