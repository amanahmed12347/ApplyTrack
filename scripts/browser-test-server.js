import mongoose from 'mongoose'
import { createApp } from '../backend/src/app.js'
import { readConfig } from '../backend/src/config.js'
import { Session, User } from '../backend/src/auth/models.js'
import { initApplications } from '../backend/src/applications/models.js'
import { startDeletionWorker } from '../backend/src/applications/deletions.js'
import { initScheduling } from '../backend/src/scheduling/models.js'
import { startReminderWorker } from '../backend/src/scheduling/worker.js'

const mongoUri = new URL(process.env.TEST_MONGO_URI)
if (mongoUri.pathname !== '/applytrack_test' || mongoUri.pathname === new URL(process.env.MONGO_URI).pathname) {
  throw new Error('Browser tests require a separate applytrack_test database.')
}
const config = readConfig({
  ...process.env, NODE_ENV: 'test', MONGO_URI: mongoUri.href, WEB_ORIGIN: 'http://localhost:5174', PORT: '5174',
})
await mongoose.connect(config.mongoUri, { dbName: 'applytrack_test', serverSelectionTimeoutMS: 5000 })
await Promise.all([User.init(), Session.init(), initApplications(), initScheduling()])
startDeletionWorker()
startReminderWorker({ intervalMs: 1000 })
createApp(config, { bcryptCost: 4 }).listen(config.port, 'localhost')
