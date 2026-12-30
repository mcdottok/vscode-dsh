import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import type { FeatureRequest } from '@dsh-vscode/webview-protocol'
import { requestId } from './store/ids.js'

type Preferences = { contextMenu: boolean; dragDrop: boolean }
type Change = { key: keyof Preferences; enabled: boolean }
type Drop = Extract<FeatureRequest, { type: 'editor.references.drop' }>['payload']
interface ReferenceControls extends Preferences {
  saving: boolean
  failed: boolean
  change?: (value: Change) => void
  drop?: (payload: Drop) => Promise<void>
}
const defaults = { contextMenu: true, dragDrop: true }
const References = createContext<ReferenceControls>({ ...defaults, saving: false, failed: false })
export function useChatReferences(): ReferenceControls {
  return useContext(References)
}

export function ChatReferences({
  request,
  children,
}: {
  request: <T>(request: FeatureRequest) => Promise<T>
  children: ReactNode
}): ReactElement {
  const [prefs, setPrefs] = useState(defaults)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const generation = useRef(0)
  const update = useCallback(
    async (change?: Change): Promise<void> => {
      const id = ++generation.current
      setSaving(true)
      try {
        const result = await request<Preferences>({
          type: 'editor.references.preferences',
          requestId: requestId(),
          payload: change ? { change } : {},
        })
        if (
          id === generation.current &&
          typeof result?.dragDrop === 'boolean' &&
          typeof result.contextMenu === 'boolean'
        ) {
          setPrefs(result)
          setFailed(false)
        }
      } catch {
        if (id === generation.current) setFailed(true)
      } finally {
        if (id === generation.current) setSaving(false)
      }
    },
    [request],
  )
  useEffect(() => {
    const refresh = (): void => {
      void update()
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
    }
  }, [update])
  const drop = useCallback(
    async (payload: Drop): Promise<void> => {
      await request({ type: 'editor.references.drop', requestId: requestId(), payload })
    },
    [request],
  )
  return (
    <References.Provider value={{ ...prefs, saving, failed, change: (value) => void update(value), drop }}>
      {children}
    </References.Provider>
  )
}
