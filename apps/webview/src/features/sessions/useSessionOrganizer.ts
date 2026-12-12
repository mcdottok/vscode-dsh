import { useEffect, useState } from 'react'
import type { AppStore } from '../../app/store.js'
import { object } from '../../app/store/unknown-record.js'

export type SessionAction =
  'favoriteSession' | 'unfavoriteSession' | 'pinSession' | 'unpinSession' | 'relocateSession' | 'fork'
export interface Destination {
  readonly id: string
  readonly name: string
}
export interface RowActions {
  readonly pinned?: boolean
  readonly favorite?: boolean
  readonly targets: readonly Destination[]
  readonly canFork: boolean
  readonly run: (action: SessionAction, target?: string) => void
}
interface Catalog {
  readonly pins: ReadonlyMap<string, number> | undefined
  readonly favorites: ReadonlySet<string> | undefined
  readonly targets: readonly Destination[]
}

function ids(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : undefined
}
function catalog(value: unknown): Catalog {
  const result = object(value)
  const pinned = ids(result?.pinned)
  const favorites = ids(result?.favorites)
  const targets: Destination[] = []
  if (Array.isArray(result?.targets))
    for (const entry of result.targets) {
      const item = object(entry)
      if (typeof item?.id === 'string' && item.id !== '' && typeof item.name === 'string')
        targets.push({ id: item.id, name: item.name })
    }
  return {
    pins: pinned && new Map(pinned.map((id, index) => [id, index])),
    favorites: favorites && new Set(favorites),
    targets,
  }
}
export function useSessionOrganizer(
  open: boolean,
  request: AppStore['workspaceBrowser'] | undefined,
  key: string | undefined,
  revision: number,
): Catalog | undefined {
  const [state, setState] = useState<{ key: string | undefined; data: Catalog }>()
  useEffect(() => {
    if (!open || !request) return
    const controller = new AbortController()
    void request('sessionActions', undefined, undefined, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ key, data: catalog(result) })
      })
      .catch(() => {
        if (!controller.signal.aborted) setState(undefined)
      })
    return () => controller.abort()
  }, [open, request, key, revision])
  return state?.key === key ? state?.data : undefined
}
