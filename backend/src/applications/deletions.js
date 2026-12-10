import mongoose from 'mongoose'
import { Application, ApplicationActivity, DeletionTask } from './models.js'
import { deleteChildrenBatch } from '../scheduling/notifications.js'

const batchSize = 250

export async function processDeletionTasks({ now = new Date() } = {}) {
  const tasks = await DeletionTask.find({ nextAttemptAt: { $lte: now } }).sort('nextAttemptAt _id').limit(10).lean()
  for (const task of tasks) {
    try {
      await mongoose.connection.transaction(async session => {
        // Taking a write lock on the task serializes workers and makes each batch restart-safe.
        const current = await DeletionTask.findOneAndUpdate(
          { _id: task._id, nextAttemptAt: { $lte: now } },
          { $set: { nextAttemptAt: new Date(now.getTime() + 1000), attempts: 0 } },
          { session, returnDocument: 'after' },
        )
        if (!current) return
        const { ownerId, applicationId } = current
        const children = { ownerId, applicationId }
        const activities = await ApplicationActivity.find(children).select('_id').limit(batchSize).session(session).lean()
        if (activities.length) {
          await ApplicationActivity.deleteMany({ ...children, _id: { $in: activities.map(item => item._id) } }, { session })
        }
        if (activities.length === batchSize) return
        if (!await deleteChildrenBatch(ownerId, applicationId, session, batchSize)) return
        await Application.deleteOne({ _id: applicationId, ownerId, deletedAt: { $ne: null } }, { session })
        await DeletionTask.deleteOne({ _id: task._id }, { session })
      })
    } catch (error) {
      const delay = Math.min(300000, 1000 * 2 ** Math.min(task.attempts, 8))
      await DeletionTask.updateOne({ _id: task._id, nextAttemptAt: task.nextAttemptAt }, {
        $set: { nextAttemptAt: new Date(now.getTime() + delay) }, $inc: { attempts: 1 },
      })
      console.error({ task: 'application deletion', category: error.name })
    }
  }
}

export function startDeletionWorker() {
  let stopped = false
  let timer
  let pending
  const poll = () => {
    pending = processDeletionTasks().catch(error => console.error({ task: 'deletion polling', category: error.name }))
      .finally(() => {
        if (!stopped) timer = setTimeout(poll, 2000)
      })
  }
  poll()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await pending
  }
}
