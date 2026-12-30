export function memoryZipSource(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    size: bytes.length,
    read: async (offset: number, length: number) => buffer.subarray(offset, offset + length),
  }
}
