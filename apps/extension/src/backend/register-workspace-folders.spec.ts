import { describe, expect, it } from 'vitest'
import type { WorkspaceSummary } from '@dsh-vscode/domain'
import { matchedWorkspaceFolders } from './register-workspace-folders.js'

const workspace = (path: string): WorkspaceSummary => ({
  id: path,
  path,
  name: path,
  createdAt: '',
  updatedAt: '',
  sessionCount: 0,
})
const samePath = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

describe('workspace folder registration', () => {
  it('never creates missing or deleted roots on refresh', () => {
    const existing = workspace('/one')
    const result = matchedWorkspaceFolders(['/ONE', '/two'], [existing, workspace('/outside')], samePath)
    expect(result).toEqual([existing])
  })
})
