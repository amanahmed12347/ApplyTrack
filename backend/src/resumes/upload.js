import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import Busboy from 'busboy'
import { z } from 'zod'
import { HttpError, validate } from '../http.js'
import { maxBytes } from './storage.js'

const invalid = () => new HttpError(415, 'INVALID_PDF', 'Upload a valid, unencrypted PDF.')
const tooLarge = () => new HttpError(413, 'FILE_TOO_LARGE', 'The PDF must be 5 MiB or smaller.')
const badForm = () => new HttpError(422, 'INVALID_UPLOAD', 'Supply a resume name, version label and one PDF file.')
const metadata = z.strictObject({
  name: z.string().trim().min(1).max(100), versionLabel: z.string().trim().min(1).max(100),
})

function parseMultipart(req) {
  if (!req.is('multipart/form-data')) throw badForm()
  if (Number(req.get('Content-Length')) > maxBytes + 32768) throw tooLarge()
  return new Promise((resolve, reject) => {
    let parser
    try {
      parser = Busboy({ headers: req.headers, defParamCharset: 'utf8', limits: {
        fileSize: maxBytes + 1, files: 1, fields: 2, fieldSize: 1024, parts: 4,
      } })
    } catch {
      reject(badForm())
      return
    }
    const chunks = []
    const fields = Object.create(null)
    let filename
    let violation
    let size = 0
    const timeout = setTimeout(() => fail(new HttpError(408, 'UPLOAD_TIMEOUT', 'The upload took too long. Try again.')), 30000)
    function fail(error) {
      clearTimeout(timeout)
      req.off('aborted', abort)
      req.unpipe(parser)
      parser.destroy()
      req.resume()
      reject(error)
    }
    function abort() { fail(badForm()) }
    req.once('aborted', abort)
    parser.on('file', (name, stream, info) => {
      const base = info.filename?.split(/[\\/]/).at(-1) ?? ''
      filename = Array.from(base).filter(character => character.codePointAt(0) >= 32 && character.codePointAt(0) !== 127)
        .join('').trim().slice(-255)
      if (name !== 'file' || !filename || !/\.pdf$/i.test(filename) || info.mimeType !== 'application/pdf') violation ??= invalid()
      stream.on('data', chunk => {
        size += chunk.length
        if (size <= maxBytes && !violation) chunks.push(chunk)
      })
      stream.on('limit', () => { violation = tooLarge() })
      stream.on('error', () => fail(badForm()))
    })
    parser.on('field', (name, value, info) => {
      if (!['name', 'versionLabel'].includes(name) || name in fields || info.valueTruncated) violation ??= badForm()
      else fields[name] = value
    })
    for (const event of ['partsLimit', 'fieldsLimit', 'filesLimit']) parser.on(event, () => { violation ??= badForm() })
    parser.on('error', () => fail(badForm()))
    parser.on('close', () => {
      clearTimeout(timeout)
      req.off('aborted', abort)
      if (violation || !filename || !size || size > maxBytes) {
        reject(violation ?? (size > maxBytes ? tooLarge() : invalid()))
      } else {
        resolve({ fields, filename, bytes: Buffer.concat(chunks, size) })
      }
    })
    req.pipe(parser)
  })
}

function structurallyValid(bytes) {
  const path = fileURLToPath(new URL('./pdf-check.js', import.meta.url))
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--max-old-space-size=96', path], {
      windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000,
    })
    child.once('error', () => resolve(false))
    child.once('close', code => resolve(code === 0))
    child.stdin.on('error', () => {})
    child.stdin.end(bytes)
  })
}

let active = 0
export async function receivePdf(req, accept) {
  if (active >= 4) throw new HttpError(429, 'UPLOAD_BUSY', 'Too many uploads are in progress. Try again shortly.')
  active++
  try {
    const { fields, filename, bytes } = await parseMultipart(req)
    const description = validate(metadata, fields)
    if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(bytes.subarray(0, 16).toString('latin1')) ||
        !/startxref\s+(\d+)\s+%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1')) ||
        !await structurallyValid(bytes)) throw invalid()
    return await accept({ ...description, filename, bytes })
  } finally {
    active--
  }
}
