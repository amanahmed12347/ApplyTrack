import { createHash } from 'node:crypto'
import { mkdir, lstat, open, opendir, realpath, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const maxBytes = 5 * 1024 * 1024
export const hashFile = bytes => createHash('sha256').update(bytes).digest('hex')
const keyPattern = /^[a-f0-9]{48}\.pdf$/
const workspace = fileURLToPath(new URL('../../../', import.meta.url))
const isInside = (parent, child) => {
  const position = relative(parent, child)
  return !position || (!isAbsolute(position) && position !== '..' && !position.startsWith('..' + sep))
}

export function runtimeStorage(database = 'unconfigured') {
  if (!/^[a-z0-9_-]+$/i.test(database)) throw new Error('Invalid database name for resume storage.')
  const base = process.env.RESUME_STORAGE_DIR || join(process.env.LOCALAPPDATA || homedir(), 'ApplyTrack', 'resumes')
  return localStorage(join(base, database))
}

export function localStorage(location) {
  const base = resolve(location)
  const safe = directory => {
    if (isInside(workspace, directory) && !isInside(join(workspace, '.local', 'resumes'), directory)) {
      throw new Error('Resume storage must be outside the repository or under .local/resumes.')
    }
    return directory
  }
  safe(base)
  let initialized
  function root() {
    initialized ??= (async () => {
      await mkdir(base, { recursive: true, mode: 0o700 })
      return safe(await realpath(base))
    })().catch(error => {
      initialized = undefined
      throw error
    })
    return initialized
  }
  async function file(key) {
    if (!keyPattern.test(key)) throw new Error('Invalid file identifier')
    return join(await root(), key)
  }
  async function read(key) {
    const path = await file(key)
    const info = await lstat(path)
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid stored file')
    const handle = await open(path, 'r')
    try {
      const bytes = Buffer.alloc(info.size + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== info.size) throw new Error('Stored file size changed')
      return bytes.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }
  return {
    async write(key, bytes) { await writeFile(await file(key), bytes, { flag: 'wx', mode: 0o600, flush: true }) },
    read,
    path: file,
    async remove(key) {
      try { await unlink(await file(key)) } catch (error) { if (error.code !== 'ENOENT') throw error }
    },
    async *entries() {
      const directory = await opendir(await root())
      for await (const item of directory) {
        if (item.isFile() && keyPattern.test(item.name)) {
          const info = await lstat(await file(item.name)).catch(error => {
            if (error.code !== 'ENOENT') throw error
          })
          if (info) yield { key: item.name, modifiedAt: info.mtime }
        }
      }
    },
  }
}
