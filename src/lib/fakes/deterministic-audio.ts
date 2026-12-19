import { createHash } from 'node:crypto'

function writeAscii(buffer: Buffer, offset: number, value: string): void {
  buffer.write(value, offset, value.length, 'ascii')
}

export function createDeterministicFakeWav(seed: string, sampleRate = 8_000): Uint8Array {
  const durationMs = 240
  const sampleCount = Math.floor((sampleRate * durationMs) / 1_000)
  const dataSize = sampleCount * 2
  const buffer = Buffer.alloc(44 + dataSize)
  writeAscii(buffer, 0, 'RIFF')
  buffer.writeUInt32LE(36 + dataSize, 4)
  writeAscii(buffer, 8, 'WAVE')
  writeAscii(buffer, 12, 'fmt ')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  writeAscii(buffer, 36, 'data')
  buffer.writeUInt32LE(dataSize, 40)
  const digest = createHash('sha256').update(seed).digest()
  const frequency = 320 + (digest[0] ?? 0)
  for (let index = 0; index < sampleCount; index += 1) {
    const envelope = Math.min(1, index / 80, (sampleCount - index) / 80)
    const signature = index < digest.length ? ((digest[index] ?? 128) - 128) * 8 : 0
    const sample =
      Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 4_000 * envelope) +
      signature
    buffer.writeInt16LE(sample, 44 + index * 2)
  }
  return buffer
}
