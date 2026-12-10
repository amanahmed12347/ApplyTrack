import { buffer } from 'node:stream/consumers'
import { PDFDocument } from 'pdf-lib'

try {
  const bytes = await buffer(process.stdin)
  const file = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false })
  if (!file.getPageCount()) process.exitCode = 1
} catch {
  process.exitCode = 1
}
