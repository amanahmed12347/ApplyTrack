import mongoose from 'mongoose'
import { readConfig } from './config.js'
import { User } from './auth/models.js'
import { initApplications } from './applications/models.js'
import { initScheduling } from './scheduling/models.js'
import { startReminderWorker } from './scheduling/worker.js'

try {
  const config = readConfig()
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), initApplications(), initScheduling()])
  const stop = startReminderWorker()
  console.log('ApplyTrack reminder worker running (15-second poll).')
  async function shutdown() {
    await stop()
    await mongoose.disconnect()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
} catch (error) {
  console.error('Reminder worker startup failed:', error.name)
  process.exitCode = 1
  await mongoose.disconnect()
}
