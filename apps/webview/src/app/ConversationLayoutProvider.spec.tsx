// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ConversationLayoutProvider } from './ConversationLayoutProvider.js'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  delete document.documentElement.dataset.dshConversationLayout
})

describe('conversation layout for portalled surfaces', () => {
  it.each([undefined, 'classic'])('restores the prior root preference %s after disposal', (previous) => {
    if (previous !== undefined) document.documentElement.dataset.dshConversationLayout = previous
    localStorage.setItem('dsh-webview-conversation-layout', 'classic')
    const view = render(
      <ConversationLayoutProvider>
        <div />
      </ConversationLayoutProvider>,
    )
    expect(document.documentElement.dataset.dshConversationLayout).toBe('focused')

    view.unmount()
    expect(document.documentElement.dataset.dshConversationLayout).toBe(previous)
  })
})
