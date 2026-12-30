import { ChatReferences } from './app/ChatReferences.js'
import type { ReactElement } from 'react'
import { useAppController } from './AppController.js'
import { AppView } from './AppView.js'

export function App(): ReactElement {
  const view = useAppController()
  return (
    <ChatReferences request={view.store.featureRequest}>
      <AppView {...view} />
    </ChatReferences>
  )
}
