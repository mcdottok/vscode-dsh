import type { PluginPageRepository, PluginPageCandidate, PluginPageCall } from '@dsh-vscode/domain'

interface View {
  ref: string
  id: string
  repository: PluginPageRepository
  controller: AbortController
  ready: boolean
  seq: number
  pending: number
  writing: boolean
}

/** One open instance per surface. Discovery runs without a view and cannot issue data calls. */
export class PluginPages {
  private readonly views = new Map<string, View>()
  public constructor(private readonly repository: () => PluginPageRepository | undefined) {}
  public async list(locale: string, signal: AbortSignal): Promise<readonly PluginPageCandidate[]> {
    const repository = this.repository()
    const entries = await repository?.list(locale, signal)
    signal.throwIfAborted()
    return repository === this.repository() ? (entries ?? []) : []
  }
  public async source(
    surface: string,
    ref: string,
    id: string | undefined,
    signal: AbortSignal,
  ): Promise<string> {
    const repository = this.repository()
    if (!repository) throw new Error('Unavailable')
    const view =
      id === undefined
        ? undefined
        : {
            ref,
            id,
            repository,
            controller: new AbortController(),
            writing: false,
            ready: false,
            seq: 0,
            pending: 0,
          }
    if (view) {
      this.close(surface)
      this.views.set(surface, view)
    }
    try {
      const combined = view ? AbortSignal.any([signal, view.controller.signal]) : signal
      const source = await repository.source(ref, combined)
      combined.throwIfAborted()
      if (repository !== this.repository()) throw new Error('Stale backend')
      if (view) view.ready = true
      return source
    } catch (error) {
      if (view && view === this.views.get(surface)) this.close(surface)
      throw error
    }
  }
  public async invoke(
    surface: string,
    id: string,
    seq: number,
    call: PluginPageCall,
    signal: AbortSignal,
  ): Promise<string> {
    const view = this.views.get(surface)
    if (
      !view?.ready ||
      view.id !== id ||
      view.repository !== this.repository() ||
      view.seq + 1 !== seq ||
      view.pending >= 4
    )
      throw new Error('Inactive page')
    view.seq = seq
    const writing = call.method === 'collection.write'
    if (view.writing || (writing && view.pending !== 0)) throw new Error('Page busy')
    view.writing = writing
    view.pending++
    try {
      const combined = AbortSignal.any([signal, view.controller.signal])
      combined.throwIfAborted()
      const json = await view.repository.invoke(view.ref, call, combined, view.controller.signal)
      combined.throwIfAborted()
      if (view.repository !== this.repository()) throw new Error('Stale backend')
      return json
    } finally {
      view.pending--
      if (writing) view.writing = false
    }
  }
  public close(surface: string, id?: string): void {
    const view = this.views.get(surface)
    if (view && (id === undefined || id === view.id)) {
      this.views.delete(surface)
      view.controller.abort()
    }
  }
}
