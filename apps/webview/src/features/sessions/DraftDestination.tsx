import { SelectMenu } from '../../components/common/SelectMenu.js'
import { useState, type ReactElement } from 'react'
import type { AppStore, AppState } from '../../app/store.js'
import { useI18n } from '../../i18n.js'
import { Icon } from '../../ui/Icon.js'
export function DraftDestination({
  state,
  store,
}: {
  state: Pick<AppState, 'targets' | 'pendingSession' | 'workspaces'>
  store: AppStore
}): ReactElement {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const id = state.pendingSession?.workspaceId
  const target = state.targets?.find((item) => item.id === id)
  const workspace = state.workspaces.find((item) => item.id === id)
  const managed = target?.kind === 'managed'
  const folder = target?.kind === 'folder'
  const missing = !target && !workspace
  const run = (): void => {
    setBusy(true)
    setFailed(false)
    void (managed ? store.workspaceBrowser('choose') : store.registerDraftFolder())
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }
  return (
    <>
      <p>
        {managed
          ? t('sessions.target.managed')
          : folder
            ? t('sessions.target.folder')
            : missing
              ? t('sessions.target.select')
              : t('app.newChat.description')}
      </p>
      <div className="dsh-new-chat__workspace">
        <Icon name="folder" />
        {state.targets && (state.targets.length > 1 || missing) && !workspace?.pinnedFolder ? (
          <SelectMenu
            label={target?.name || t('sessions.target.select')}
            ariaLabel={t('sessions.target.select')}
            title={t('sessions.target.select')}
            disabled={busy || !!state.pendingSession?.createdSessionId}
            value={target?.id ?? ''}
            options={state.targets.map((item) => ({
              value: item.id,
              label: item.name || t('sessions.ungrouped'),
            }))}
            onChange={(value) => {
              setFailed(false)
              store.selectDraftTarget(value)
            }}
          />
        ) : (
          workspace?.name || target?.name || t('sessions.ungrouped')
        )}
      </div>
      {(folder || managed) && (
        <button
          type="button"
          className="dsh-button dsh-button--primary"
          disabled={busy || !!state.pendingSession?.createdSessionId}
          onClick={run}
        >
          {managed ? t('sessions.browser.openFolder') : t('sessions.target.register')}
        </button>
      )}
      {failed && (
        <p role="alert">{managed ? t('sessions.browser.openFailed') : t('sessions.target.failed')}</p>
      )}
    </>
  )
}
