import type { SampleBackend } from './runtime.js'

/** Only for the disposable sample. This cannot establish ownership on a user's running DSH. */
function boundedJson(text: string, limit: number): Record<string, unknown> {
  if (Buffer.byteLength(text) > limit) throw new Error('Fixture size')
  const visit = (value: unknown, depth: number): void => {
    if (depth > 12 || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('Fixture value')
    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (
          /^(?:__proto__|prototype|constructor|cookie|authorization|token|secret|password|apiKey|dataFile|dataDir)$/iu.test(
            key,
          )
        )
          throw new Error('Private field')
        visit(child, depth + 1)
      }
    }
  }
  const result: unknown = JSON.parse(text)
  if (result === null || typeof result !== 'object' || Array.isArray(result))
    throw new Error('Expected an object')
  visit(result, 0)
  return result as Record<string, unknown>
}

export function planCount(json: string): number {
  const { ok, data } = boundedJson(json, 256 * 1024)
  if (ok !== true || !data || typeof data !== 'object' || !('plans' in data) || !Array.isArray(data.plans))
    throw new Error('Invalid plan state')
  return data.plans.filter(
    (plan: unknown) =>
      typeof plan === 'object' && plan !== null && 'name' in plan && plan.name === 'UI probe',
  ).length
}

export class SampleGate {
  private seq = 0
  private saved = false
  private reads = 0
  private info = false
  private closed = false
  constructor(
    private readonly backend: SampleBackend,
    private readonly write: boolean,
  ) {}
  close(): void {
    this.closed = true
  }
  complete(): boolean {
    return !this.closed && this.saved === this.write && this.reads === (this.write ? 2 : 1)
  }
  async request(message: unknown): Promise<{ seq: number; json: string }> {
    if (
      this.closed ||
      typeof message !== 'object' ||
      message === null ||
      !('seq' in message) ||
      !('path' in message) ||
      !('body' in message) ||
      !('method' in message) ||
      Object.keys(message).length !== 4 ||
      message.seq !== this.seq + 1
    )
      throw new Error('Invalid fixture message')
    const { method, path, body, seq } = message
    let json: string
    if (
      method === 'GET' &&
      path === '/dsh-keep-fit-api/state' &&
      body === null &&
      this.reads === (this.saved ? 1 : 0)
    ) {
      this.seq++
      this.reads++
      json = await this.backend.state()
    } else if (!this.info && method === 'GET' && path === '/dsh-keep-fit-api/plugin.info' && body === null) {
      this.seq++
      this.info = true
      json = await this.backend.info()
    } else if (
      this.write &&
      !this.saved &&
      this.reads === 1 &&
      method === 'POST' &&
      path === '/dsh-keep-fit-api/plan.save' &&
      typeof body === 'string'
    ) {
      const payload = boundedJson(body, 8192)
      const { plan } = payload
      if (
        Object.keys(payload).length !== 1 ||
        typeof plan !== 'object' ||
        plan === null ||
        !('name' in plan) ||
        plan.name !== 'UI probe'
      )
        throw new Error('Unexpected test write')
      this.seq++
      this.saved = true
      json = await this.backend.save(body)
    } else throw new Error('Denied fixture request')
    if (this.closed || boundedJson(json, 256 * 1024).ok !== true) throw new Error('Invalid fixture response')
    return { seq, json }
  }
}
