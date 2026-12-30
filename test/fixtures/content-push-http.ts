import { createServer } from 'node:http'

/** Exercise the real route and signing client over loopback, with a controllable pause before signing part 2. */
export async function contentPushHttpFixture() {
  type Route = typeof import('@/app/api/content-transfer/[...operation]/route')
  let route: Route | undefined
  let pausePart: { entered: () => void; release: Promise<void> } | undefined
  let resumePart: (() => void) | undefined
  let origin: string
  const errors: unknown[] = []
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', origin)
      const method = incoming.method
      const handler = method === 'GET' ? route?.GET : method === 'POST' ? route?.POST : undefined
      const prefix = '/api/content-transfer/'
      if (!handler || !url.pathname.startsWith(prefix)) {
        outgoing.writeHead(404).end()
        return
      }
      const chunks = []
      for await (const chunk of incoming) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const pause = pausePart
      if (pause && url.pathname.endsWith('/part') && body.toString() === '{"part":2}') {
        pause.entered()
        await pause.release
      }
      const request = new Request(url, {
        method,
        headers: new Headers(
          Object.entries(incoming.headers).flatMap<[string, string]>(([name, value]) =>
            value ? [[name, Array.isArray(value) ? value.join(', ') : value]] : [],
          ),
        ),
        ...(body.length ? { body } : {}),
      })
      const response = await handler(request, {
        params: Promise.resolve({ operation: url.pathname.slice(prefix.length).split('/') }),
      })
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      errors.push(error)
      outgoing.destroy()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Push fixture failed to bind')
  origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    errors,
    use(handler: Route) {
      route = handler
    },
    pauseSecondPart() {
      const release = new Promise<void>((resolve) => {
        resumePart = resolve
      })
      return new Promise<void>((entered) => {
        pausePart = { entered, release }
      })
    },
    resumeParts() {
      resumePart?.()
      pausePart = undefined
    },
    close() {
      resumePart?.()
      return new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      })
    },
  }
}
