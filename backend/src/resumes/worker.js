import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { Resume } from './model.js'
import { hashFile } from './storage.js'

const execute = promisify(execFile)
const retry = 60000

export function clamScanner(executable = process.env.RESUME_CLAMSCAN_EXE, database = process.env.RESUME_CLAMAV_DB) {
  return async path => {
    if (!executable || !database || !isAbsolute(executable) || !isAbsolute(database)) return 'unavailable'
    try {
      const { stdout } = await execute(executable, [
        '--no-summary', '--database=' + database, '--fail-if-cvd-older-than=7',
        '--alert-exceeds-max=yes', '--max-filesize=5M', '--max-scansize=50M', path,
      ], { timeout: 45000, maxBuffer: 65536, windowsHide: true })
      return /: OK\s*$/.test(stdout) ? 'clean' : 'unavailable'
    } catch (error) {
      return error.code === 1 ? 'detected' : 'unavailable'
    }
  }
}

async function verify(row, storage) {
  const bytes = await storage.read(row.storageKey)
  return bytes.length === row.sizeBytes && hashFile(bytes) === row.sha256
}

export async function processResumeBatch(storage, scan, { now = new Date(), ownerId } = {}) {
  for (let i = 0; i < 5; i++) {
    const token = randomUUID()
    const row = await Resume.findOneAndUpdate({
      ...(ownerId && { ownerId }), state: { $in: ['uploading', 'quarantined', 'deleting'] }, nextAttemptAt: { $lte: now },
    }, { $set: { leaseToken: token, nextAttemptAt: new Date(now.getTime() + 120000) } },
    { sort: { nextAttemptAt: 1, _id: 1 }, timestamps: false, returnDocument: 'after' }).lean()
    if (!row) return
    const filter = { _id: row._id, state: row.state, leaseToken: token }
    try {
      if (row.state === 'deleting') {
        await storage.remove(row.storageKey)
        await Resume.deleteOne(filter)
        continue
      }
      let state = 'quarantined'
      let scanResultCode = null
      if (!await verify(row, storage)) {
        state = 'failed'
        scanResultCode = 'FILE_UNAVAILABLE'
      } else if (row.state === 'quarantined') {
        const result = await scan(await storage.path(row.storageKey))
        if (result === 'detected') {
          state = 'failed'
          scanResultCode = 'SCAN_REJECTED'
        } else if (result === 'clean' && await verify(row, storage)) {
          state = 'ready'
        } else {
          scanResultCode = 'SCAN_UNAVAILABLE'
        }
      }
      await Resume.updateOne(filter, { $set: {
        state, scanResultCode, leaseToken: null,
        nextAttemptAt: new Date(now.getTime() + (row.state === 'uploading' && state === 'quarantined' ? 0 : retry)),
      }, $inc: { version: Number(state !== row.state || scanResultCode !== row.scanResultCode) } })
    } catch (error) {
      const missing = error.code === 'ENOENT' && row.state !== 'deleting'
      await Resume.updateOne(filter, { $set: {
        leaseToken: null, nextAttemptAt: new Date(now.getTime() + retry),
        ...(missing && { state: 'failed', scanResultCode: row.state === 'uploading' ? 'UPLOAD_INCOMPLETE' : 'FILE_UNAVAILABLE' }),
      }, ...(missing && { $inc: { version: 1 } }) })
    }
  }
}

export async function removeOrphanFiles(storage, now = new Date()) {
  for await (const file of storage.entries()) {
    if (now - file.modifiedAt < 86400000 || await Resume.exists({ storageKey: file.key })) continue
    await storage.remove(file.key)
  }
}

export function startResumeWorker(storage, scan, interval = 15000) {
  let stopped = false
  let timer
  let running
  let sweepAt = 0
  function poll() {
    running = (async () => {
      await processResumeBatch(storage, scan)
      if (Date.now() >= sweepAt) {
        await removeOrphanFiles(storage)
        sweepAt = Date.now() + 3600000
      }
    })().catch(error => console.error({ task: 'resume maintenance', category: error.name })).finally(() => {
      if (!stopped) timer = setTimeout(poll, interval)
    })
  }
  poll()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await running
  }
}
