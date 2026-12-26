import { z } from 'zod'
import { malformedResponse } from '../alpha/remote-mux.js'
import { Alpha401SessionRepository } from '../alpha401/session-repository.js'

const method = 'session/searchStream'
const frameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('matches'),
    items: z
      .array(
        z.object({
          sessionId: z.string().trim().min(1),
          field: z.enum(['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result']),
          snippet: z.string(),
          highlights: z.array(
            z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }),
          ),
        }),
      )
      .min(1)
      .max(20),
  }),
  z.object({ type: z.literal('done'), available: z.boolean(), complete: z.boolean(), hasMore: z.boolean() }),
])

export class Alpha402SessionRepository extends Alpha401SessionRepository {
  protected override async searchSessions(
    searchText: string,
    archived: boolean | undefined,
    signal?: AbortSignal,
  ): Promise<{ readonly allowed: ReadonlySet<string>; readonly hasMore: boolean }> {
    const request = {
      query: searchText,
      archived: archived === undefined ? 'include' : archived ? 'only' : 'exclude',
    }
    const allowed = new Set<string>()
    signal?.throwIfAborted()
    for await (const raw of this.client.openRemoteStream(method, { request }, signal)) {
      signal?.throwIfAborted()
      const parsed = frameSchema.safeParse(raw)
      if (!parsed.success) throw malformedResponse(method)
      const frame = parsed.data
      if (frame.type === 'done') {
        if (!frame.available && (allowed.size !== 0 || frame.hasMore)) throw malformedResponse(method)
        return { allowed, hasMore: frame.hasMore }
      }
      // Only IDs cross into the existing workspace-filtered list. Excerpts may contain private tool output.
      for (const item of frame.items) {
        if (allowed.size >= 20 || allowed.has(item.sessionId)) throw malformedResponse(method)
        allowed.add(item.sessionId)
      }
    }
    signal?.throwIfAborted()
    throw malformedResponse(method)
  }
}
