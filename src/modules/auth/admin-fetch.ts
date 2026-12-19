/** Use only for same-origin admin endpoints, not signed storage/provider URLs. */
export async function adminFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init)
  if (response.status === 401) {
    window.location.replace('/login')
    // Stop callers from showing an error or consuming a download while navigation starts.
    return new Promise<Response>(() => {})
  }
  return response
}
