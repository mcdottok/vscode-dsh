import { AppError } from '@dsh-vscode/domain'
import { recordOrUndefined } from '../../repositories/shared/guards.js'
import { isNonEmptyStringArray, malformedResponse } from '../alpha/remote-mux.js'
import { Alpha402SessionRepository } from '../alpha402/session-repository.js'
import { callRpc, unavailable, unwrapRpcResultValue } from '../rc6/rpc.js'

const DELETE = 'workspace/deleteSession'

export class Alpha412SessionRepository extends Alpha402SessionRepository {
  public override async canRemoveSessions(signal?: AbortSignal): Promise<boolean> {
    const baseline = recordOrUndefined(await callRpc<unknown>(this.client, 'workspace.list', {}, signal))
    return recordOrUndefined(baseline?.capabilities)?.sessionDelete === true
  }

  public override async remove(sessionId: string, signal?: AbortSignal): Promise<void> {
    // Recheck this connection's persistence capability before the single write.
    // A failed request may already have deleted the session. Never replay it via a plugin.
    if (!(await this.canRemoveSessions(signal))) throw unavailable('permanent session deletion')
    signal?.throwIfAborted()
    let result: unknown
    try {
      result = unwrapRpcResultValue(
        await this.client.remoteRequest(DELETE, { request: { sessionId } }, signal),
        DELETE,
      )
    } catch (error) {
      signal?.throwIfAborted()
      throw new AppError({
        code: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
        message: 'DSH could not confirm session deletion.',
        retryable: false,
      })
    }
    const ids = recordOrUndefined(result)?.deletedSessionIds
    if (!isNonEmptyStringArray(ids) || ids[0] !== sessionId || new Set(ids).size !== ids.length)
      throw malformedResponse(DELETE)
  }
}
