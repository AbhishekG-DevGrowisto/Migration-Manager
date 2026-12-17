export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      // JSON bodies only; FormData must keep the browser-generated multipart boundary.
      headers: typeof init?.body === 'string' ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the local server. Is it running?')
  }
  if (res.status === 204) return undefined as T
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const details = json?.error?.details
    const extra = Array.isArray(details) ? details.map((d: { message: string }) => d.message).join(', ') : ''
    throw new ApiError(res.status, [json?.error?.message ?? res.statusText, extra].filter(Boolean).join(': '))
  }
  return json.data as T
}
