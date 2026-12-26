import { useEffect, useRef, useState, type RefObject, type ReactElement } from 'react'
import type { SidebarPage as PageEntry } from './sandbox.js'
import type { AppStore, AppState } from '../../app/store.js'
import { requestId } from '../../app/store/ids.js'
import { useI18n, type Locale } from '../../i18n.js'
import { useDismissibleLayer } from '../../components/common/useDismissibleLayer.js'
import { Icon } from '../../ui/Icon.js'
import { runPage, type OpenPage, type PageNotice, type PageSender } from './sandbox.js'
import './plugin-pages.css'

type DirectoryState = Pick<
  AppState,
  'pageDirectory' | 'connectionEpoch' | 'pluginInventoryRevision' | 'backend'
>
function generation(state: DirectoryState, locale: Locale): string | undefined {
  return state.backend.kind === 'connected'
    ? [state.connectionEpoch ?? 0, state.pluginInventoryRevision, locale].join('-')
    : undefined
}

export function usePageDirectory(
  store: AppStore,
  state: DirectoryState,
  active: boolean,
  locale: Locale,
): AppState['pageDirectory'] {
  const key = generation(state, locale)
  const directory = state.pageDirectory
  const current = key !== undefined && directory?.generation === key
  const complete = current && (directory.status ?? 'complete') === 'complete'
  useEffect(() => {
    if (!active || !key || complete) return
    const controller = new AbortController()
    const { signal } = controller
    const discover = async (): Promise<void> => {
      const list = await store.sendPage(
        { type: 'plugin.page.list', requestId: requestId(), payload: { locale } },
        signal,
      )
      if (list.kind !== 'list') return
      const entries: PageEntry[] = []
      let receivedSource = false
      const probe: PageSender = async (request, abort) => {
        const result = await store.sendPage(request, abort)
        if (result.kind === 'source' || result.kind === 'source.parts') receivedSource = true
        return result
      }
      // Probe one candidate at a time. No main component or data channel during discovery.
      for (const entry of list.entries) {
        if (signal.aborted) return
        const page = await runPage(entry, locale, probe, signal).catch(() => undefined)
        if (page && !signal.aborted) {
          entries.push(page)
          store.setPageDirectory(key, [...entries], 'probing')
        }
      }
      if (signal.aborted) return
      // Older Desktop carriers expose the graph but reject every module request.
      // Retry on the next sidebar open instead of caching an empty directory.
      if (list.entries.length > 0 && !receivedSource && !entries.length)
        store.setPageDirectory(key, [], 'unavailable')
      else store.setPageDirectory(key, entries)
    }
    void discover().catch(() => undefined)
    return () => controller.abort()
  }, [key, store, active, complete, locale])
  return current ? directory : undefined
}

export function PageIcon({ entry }: { entry: PageEntry }): ReactElement {
  if (entry.iconPath)
    return (
      <svg
        className="dsh-plugin-page-icon"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        aria-hidden="true"
      >
        <path d={entry.iconPath} />
      </svg>
    )
  return entry.icon ? (
    <img className="dsh-plugin-page-icon" src={entry.icon} alt="" />
  ) : (
    <Icon name="plugin-pinwheel" />
  )
}

export function PluginPageDrawer({
  store,
  page,
  state,
  fallbackFocus,
}: {
  fallbackFocus?: RefObject<HTMLButtonElement | null>
  store: AppStore
  page: OpenPage
  state: DirectoryState
}): ReactElement {
  const { locale, t } = useI18n()
  const dialog = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const close = (): void => store.setDrawer(undefined)
  useDismissibleLayer({ open: true, refs: [dialog], trapFocus: true, onDismiss: close })
  const { entry, view } = page
  const [notice, setNotice] = useState<{ view: string; kind: PageNotice }>()
  const [approval, setApproval] = useState<{
    view: string
    deleteId?: string
    finish: (allow: boolean) => void
  }>()
  const cancelApproval = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (approval?.view === view) cancelApproval.current?.focus()
  }, [approval, view])
  const key = generation(state, locale)
  const active = page.generation === key
  const replacement =
    key && state.pageDirectory?.generation === key
      ? state.pageDirectory.entries.find((row) => row.moduleName === entry.moduleName)
      : undefined
  const status = active ? page.status : 'failed'
  const name = entry.title || entry.moduleName
  useEffect(() => {
    const focus = document.activeElement
    const fallback = fallbackFocus?.current
    closeButton.current?.focus()
    return () => {
      if (focus instanceof HTMLElement && focus !== document.body && focus.isConnected) focus.focus()
      else fallback?.focus()
    }
  }, [fallbackFocus])
  useEffect(() => {
    if (!active || !content.current) return
    const controller = new AbortController()
    let reported = false
    void runPage(entry, locale, store.sendPage, controller.signal, {
      container: content.current,
      view,
      dismiss: () => store.setDrawer(undefined),
      confirmWrite: (change, signal) =>
        new Promise<boolean>((resolve) => {
          const cancel = (): void => finish(false)
          const timer = window.setTimeout(cancel, 60000)
          const finish = (allow: boolean): void => {
            window.clearTimeout(timer)
            signal.removeEventListener('abort', cancel)
            setApproval((current) => (current?.finish === finish ? undefined : current))
            resolve(allow && !signal.aborted)
          }
          signal.addEventListener('abort', cancel, { once: true })
          setApproval({ view, finish, ...(change.operation === 'delete' ? { deleteId: change.id } : {}) })
        }),
      notice: (kind) => setNotice(kind ? { view, kind } : undefined),
      status: (value) => {
        reported = true
        store.updatePluginPage(view, value)
      },
    }).catch(() => {
      if (!reported && !controller.signal.aborted) store.updatePluginPage(view, 'failed')
    })
    return () => controller.abort()
  }, [active, entry, locale, store, view])
  return (
    <div className="dsh-schedule-drawer__backdrop">
      <div
        className="dsh-schedule-drawer dsh-plugin-page"
        role="dialog"
        aria-modal="true"
        aria-label={name}
        ref={dialog}
      >
        <header>
          <PageIcon entry={entry} />
          <strong title={name}>{name}</strong>
          <button
            type="button"
            ref={closeButton}
            onClick={close}
            className="dsh-icon-button"
            aria-label={t('pluginPages.close')}
          >
            <Icon name="close" />
          </button>
        </header>
        {status === 'ready' && approval?.view === view ? (
          <div role="alert" className="dsh-plugin-page-approval">
            <p>
              {approval.deleteId
                ? t('pluginPages.confirmDelete', { module: entry.moduleName, id: approval.deleteId })
                : t('pluginPages.confirmEdit', { module: entry.moduleName })}
            </p>
            <button
              type="button"
              ref={cancelApproval}
              className="dsh-button"
              onClick={() => approval.finish(false)}
            >
              {t('pluginPages.cancel')}
            </button>
            <button type="button" className="dsh-button" onClick={() => approval.finish(true)}>
              {approval.deleteId ? t('pluginPages.delete') : t('pluginPages.allow')}
            </button>
          </div>
        ) : status === 'ready' && notice?.view === view ? (
          <div role="status">
            {notice.kind === 'standalone'
              ? t('pluginPages.standalone')
              : notice.kind === 'private'
                ? t('pluginPages.private')
                : notice.kind === 'readonly'
                  ? t('pluginPages.readonly')
                  : t('pluginPages.limited')}
          </div>
        ) : null}
        <div className="dsh-plugin-page__body" ref={content} hidden={status !== 'ready'} />
        {status === 'loading' ? (
          <p role="status">{t('pluginPages.loading')}</p>
        ) : status !== 'ready' ? (
          <div role="alert">
            <p>
              {status === 'denied'
                ? t('pluginPages.denied')
                : status === 'unsupported'
                  ? t('pluginPages.unsupported')
                  : t('pluginPages.failed')}
            </p>
            <button
              type="button"
              className="dsh-button"
              onClick={() => {
                if (replacement) store.openPluginPage(replacement)
                else if (state.backend.kind !== 'connected') void store.reconnect().catch(() => undefined)
                else store.setDrawer('sessions')
              }}
            >
              {replacement
                ? t('pluginPages.retry')
                : state.backend.kind !== 'connected'
                  ? t('pluginPages.reconnect')
                  : t('pluginPages.back')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
