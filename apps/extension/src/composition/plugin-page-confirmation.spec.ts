import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginPageWritePrompt } from '@dsh-vscode/application'
import { confirmPluginPageWrite } from './plugin-page-confirmation.js'

const native = vi.hoisted(() => ({
  env: { language: 'zh-cn' },
  showWarningMessage: vi.fn(),
}))
vi.mock('vscode', () => ({ env: native.env, window: { showWarningMessage: native.showWarningMessage } }))

const update: PluginPageWritePrompt = {
  namespace: 'fixture-items',
  change: { operation: 'update', id: 'row', fields: { title: 'edited' } },
}
const deletion: PluginPageWritePrompt = {
  namespace: 'fixture-items',
  change: { operation: 'delete', id: 'row' },
}
const signal = new AbortController().signal

beforeEach(() => {
  vi.resetAllMocks()
  native.env.language = 'zh-cn'
})

describe('native confirmation for third-party plugin page writes', () => {
  it.each([
    [
      'zh-cn',
      '允许编辑',
      '允许此第三方插件在本次页面打开期间修改 DSH 中的记录吗？',
      '插件可通过此入口写入其展示的数据；删除需要每次确认，其他修改在本页面打开期间只需确认一次。\n集合：fixture-items',
    ],
    [
      'zh-cn',
      '确认删除',
      '允许此第三方插件从 DSH 删除这条记录吗？',
      '插件可通过此入口写入其展示的数据；删除需要每次确认，其他修改在本页面打开期间只需确认一次。\n集合：fixture-items',
    ],
  ])('asks in Chinese with a modal warning (%s)', async (language, button, message, detail) => {
    native.env.language = language
    native.showWarningMessage.mockResolvedValue(button)
    const prompt = button === '确认删除' ? deletion : update
    await expect(confirmPluginPageWrite(prompt, signal)).resolves.toBe(true)
    expect(native.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      message,
      { modal: true, detail },
      button,
    )
  })
  it.each([
    [
      'en-US',
      'Allow editing',
      update,
      'Allow this third-party plugin to edit records in DSH while this page is open?',
      'The plugin may write its displayed data through this entry. Deletions always need confirmation; other edits need it once per open page.\nCollection: fixture-items',
    ],
    [
      'fr',
      'Delete',
      deletion,
      'Allow this third-party plugin to delete this record from DSH?',
      'The plugin may write its displayed data through this entry. Deletions always need confirmation; other edits need it once per open page.\nCollection: fixture-items',
    ],
  ])('asks in English with a modal warning (%s)', async (language, button, prompt, message, detail) => {
    native.env.language = language
    native.showWarningMessage.mockResolvedValue(button)
    await expect(confirmPluginPageWrite(prompt, signal)).resolves.toBe(true)
    expect(native.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      message,
      { modal: true, detail },
      button,
    )
  })
  it.each([undefined, 'Cancel', 'Allow editing'])(
    'returns false unless the exact proceed button is chosen (%s)',
    async (choice) => {
      native.showWarningMessage.mockResolvedValue(choice)
      await expect(confirmPluginPageWrite(update, signal)).resolves.toBe(false)
    },
  )
  it('does not open a modal for an already cancelled request', async () => {
    const request = new AbortController()
    request.abort()
    await expect(confirmPluginPageWrite(update, request.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(native.showWarningMessage).not.toHaveBeenCalled()
  })
  it('never approves a choice that arrived after the page or request closed', async () => {
    const request = new AbortController()
    native.showWarningMessage.mockImplementation(() => {
      request.abort()
      return Promise.resolve('Allow editing')
    })
    await expect(confirmPluginPageWrite(update, request.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('propagates a failed modal without approving', async () => {
    const failure = new Error('dialog failed')
    native.showWarningMessage.mockRejectedValue(failure)
    await expect(confirmPluginPageWrite(deletion, signal)).rejects.toBe(failure)
  })
})
