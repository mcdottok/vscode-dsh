import type { ConfirmPluginPageWrite } from '@dsh-vscode/application'
import * as vscode from 'vscode'

/** Host-owned confirmation for third-party page writes; the iframe cannot approve or dismiss it. */
export const confirmPluginPageWrite: ConfirmPluginPageWrite = async ({ namespace, change }, signal) => {
  signal.throwIfAborted()
  const zh = vscode.env.language.startsWith('zh')
  const deletion = change.operation === 'delete'
  const proceed = zh ? (deletion ? '确认删除' : '允许编辑') : deletion ? 'Delete' : 'Allow editing'
  const message = zh
    ? deletion
      ? '允许此第三方插件从 DSH 删除这条记录吗？'
      : '允许此第三方插件在本次页面打开期间修改 DSH 中的记录吗？'
    : deletion
      ? 'Allow this third-party plugin to delete this record from DSH?'
      : 'Allow this third-party plugin to edit records in DSH while this page is open?'
  const detail = zh
    ? '插件可通过此入口写入其展示的数据；删除需要每次确认，其他修改在本页面打开期间只需确认一次。\n集合：' +
      namespace
    : 'The plugin may write its displayed data through this entry. Deletions always need confirmation; other edits need it once per open page.\nCollection: ' +
      namespace
  const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, proceed)
  signal.throwIfAborted()
  return choice === proceed
}
