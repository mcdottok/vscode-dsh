// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppErrorBoundary } from './AppErrorBoundary.js'
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it.each(['message', 'plugins'] as const)('isolates %s rendering failures and retries locally', (section) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  let broken = true
  function Entry(): ReactElement {
    if (broken) throw new Error('private content')
    return <span>recovered</span>
  }
  const view = render(
    <AppErrorBoundary>
      <input aria-label="draft" />
      <AppErrorBoundary section={section}>
        <Entry />
      </AppErrorBoundary>
    </AppErrorBoundary>,
  )
  const draft = view.getByRole('textbox')
  expect(view.getByRole('alert').textContent).not.toContain('private content')
  broken = false
  fireEvent.click(view.getByRole('button'))
  expect(view.getByText('recovered')).toBeTruthy()
  expect(view.getByRole('textbox')).toBe(draft)
})
