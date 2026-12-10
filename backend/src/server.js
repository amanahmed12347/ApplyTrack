import mongoose from 'mongoose'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { Session, User } from './auth/models.js'
import { initApplications } from './applications/models.js'
import { startDeletionWorker } from './applications/deletions.js'
import { initScheduling } from './scheduling/models.js'
import { Note } from './notes/model.js'
import { Resume } from './resumes/model.js'

async function start() {
  const config = readConfig()
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), Session.init(), initApplications(), initScheduling(), Note.init(), Resume.init()])
  const stopWorker = startDeletionWorker()
  const server = createApp(config).listen(config.port, '127.0.0.1', () => {
    console.log('ApplyTrack API listening on http://localhost:' + config.port)
  })
  server.on('error', async error => {
    console.error('API listener failed:', error.code)
    process.exitCode = 1
    await stopWorker()
    await mongoose.disconnect()
  })
  function shutdown() {
    server.close(async () => {
      await stopWorker()
      await mongoose.disconnect()
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

start().catch(async error => {
  console.error('Startup failed:', error.name === 'Error' ? error.message : error.name)
  process.exitCode = 1
  await mongoose.disconnect()
})
