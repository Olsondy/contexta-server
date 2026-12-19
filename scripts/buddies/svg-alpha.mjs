// Raster checks are offline only; sharp is already a repository dependency.
import sharp from 'sharp'

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const alpha = await sharp(Buffer.concat(chunks)).ensureAlpha().extractChannel(3).raw().toBuffer()
process.stdout.write(alpha)
