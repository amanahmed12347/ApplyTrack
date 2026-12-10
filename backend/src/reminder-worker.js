import mongoose from 'mongoose'
import { readConfig } from './config.js'
import { User } from './auth/models.js'
import { initApplications } from './applications/models.js'
import { initScheduling } from './scheduling/models.js'
import { startReminderWorker } from './scheduling/worker.js'
import { Note } from './notes/model.js'
import { Resume } from './resumes/model.js'
import { runtimeStorage } from './resumes/storage.js'
import { clamScanner, startResumeWorker } from './resumes/worker.js'

try {
  const config = readConfig()
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), initApplications(), initScheduling(), Note.init(), Resume.init()])
  const stop = startReminderWorker()
  const stopResumes = startResumeWorker(runtimeStorage(mongoose.connection.name), clamScanner())
  console.log('ApplyTrack reminder worker running (15-second poll).')
  async function shutdown() {
    await Promise.all([stop(), stopResumes()])
    await mongoose.disconnect()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
} catch (error) {
  console.error('Reminder worker startup failed:', error.name)
  process.exitCode = 1
  await mongoose.disconnect()
}
