import { transferPartBytes } from './import-contracts'

export async function fingerprintTransferFile(file: Blob, signal?: AbortSignal) {
  const hashes = new Uint8Array(Math.ceil(file.size / transferPartBytes) * 32)
  for (let offset = 0; offset < file.size; offset += transferPartBytes) {
    signal?.throwIfAborted()
    const bytes = await file.slice(offset, offset + transferPartBytes).arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    hashes.set(new Uint8Array(hash), (offset / transferPartBytes) * 32)
  }
  const digest = await crypto.subtle.digest('SHA-256', hashes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function uploadMissingTransferParts(
  file: Blob,
  received: readonly number[],
  sign: (part: number) => Promise<string>,
  progress: (sent: number) => void,
  signal?: AbortSignal,
  partTimeoutMs?: number,
) {
  const finished = new Set(received)
  const partCount = Math.ceil(file.size / transferPartBytes)
  let sent = received.reduce(
    (sum, part) => sum + Math.min(transferPartBytes, file.size - (part - 1) * transferPartBytes),
    0,
  )
  progress(sent)
  for (let part = 1; part <= partCount; part++) {
    if (finished.has(part)) continue
    signal?.throwIfAborted()
    const url = await sign(part)
    const start = (part - 1) * transferPartBytes
    const body = file.slice(start, start + transferPartBytes)
    const partTimeout = partTimeoutMs ? AbortSignal.timeout(partTimeoutMs) : undefined
    const response = await fetch(url, {
      method: 'PUT',
      body,
      signal:
        signal && partTimeout ? AbortSignal.any([signal, partTimeout]) : (signal ?? partTimeout),
      credentials: 'omit',
      redirect: 'error',
    })
    if (!response.ok) throw new Error('分块上传失败，可以继续传输。')
    sent += body.size
    progress(sent)
  }
}
