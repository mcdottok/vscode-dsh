import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import {
  readReasoningLevel,
  rememberReasoningLevel,
  type ReasoningLevel,
  type ConversationLayout,
} from './conversation-layout.js'

interface LayoutPreference {
  readonly reasoning: ReasoningLevel
  readonly setReasoning: (level: ReasoningLevel) => void
  readonly layout: ConversationLayout
}
const LayoutContext = createContext<LayoutPreference | undefined>(undefined)

export function ConversationLayoutProvider(props: {
  readonly children: ReactNode
  readonly initialLayout?: ConversationLayout
}): ReactElement {
  const layout = props.initialLayout ?? 'focused'
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const previous = root.dataset.dshConversationLayout
    // Portalled dialogs live outside App's main element but share its layout.
    root.dataset.dshConversationLayout = layout
    return () => {
      if (previous === undefined) delete root.dataset.dshConversationLayout
      else root.dataset.dshConversationLayout = previous
    }
  }, [layout])
  const [reasoning, updateReasoning] = useState(readReasoningLevel)
  const setReasoning = useCallback((level: ReasoningLevel): void => {
    rememberReasoningLevel(level)
    updateReasoning(level)
  }, [])
  const value = useMemo(() => ({ reasoning, setReasoning, layout }), [reasoning, setReasoning, layout])
  return <LayoutContext.Provider value={value}>{props.children}</LayoutContext.Provider>
}

/** Standalone legacy consumers retain their existing presentation. */
export function useConversationLayout(): LayoutPreference | undefined {
  return useContext(LayoutContext)
}
