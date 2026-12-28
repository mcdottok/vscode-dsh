import '../../../apps/webview/src/features/plugin-pages/bootstrap.js'
import { mountMain } from '../../../apps/webview/src/features/plugin-pages/compat.js'

const directFetch = window.fetch.bind(window)
const failed = (): void => parent.postMessage('failed', '*')
async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 220; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('No rendered result')
}

async function exerciseCollection(): Promise<void> {
  const buttons = (): HTMLButtonElement[] => [...document.querySelectorAll('button')]
  const label = (el: HTMLButtonElement): string =>
    [el.textContent, el.title, el.getAttribute('aria-label')].join(' ')
  const write = await new Promise<boolean>((resolve) => {
    window.addEventListener('message', ({ source, data }: MessageEvent<unknown>) => {
      if (source === parent && (data === 'create-fixture' || data === 'reopen-fixture'))
        resolve(data === 'create-fixture')
    })
    parent.postMessage('collection-ready', '*')
  })
  if (write) {
    await waitFor(() => buttons().some((el) => /新建便签/u.test(label(el))))
    const create = buttons().find((el) => /新建便签/u.test(label(el)))
    if (!create) throw new Error('Missing create')
    create.click()
  } else {
    await waitFor(
      () =>
        document.body.innerText.includes('Sandbox memo') && document.body.innerText.includes('Sample text'),
    )
    const card = [...document.querySelectorAll<HTMLElement>('#root *')].findLast(
      (el) => el.textContent === 'Sandbox memo',
    )
    if (!card) throw new Error('Missing saved card')
    card.click()
  }

  await waitFor(() => !!document.querySelector('[contenteditable=true]'))
  const title = document.querySelector<HTMLInputElement>(
    'input[placeholder*="标题"],input[placeholder*="Title"]',
  )
  if (!title) throw new Error('Missing title')
  if (write) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'Sandbox memo')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const editor = document.querySelector<HTMLElement>('[contenteditable=true]')
  if (!editor) throw new Error('Missing note body')
  editor.focus()
  if (!write) document.execCommand('selectAll', false)
  const body = write ? 'Sample text' : 'Updated text'
  document.execCommand('insertText', false, body)
  await waitFor(() => editor.textContent === body)
  const save = buttons().find((el) => /保存|Save/u.test(label(el)))
  if (!save) throw new Error('Missing save')
  save.click()

  await waitFor(
    () =>
      document.body.innerText.includes('Sandbox memo') &&
      document.body.innerText.includes(body) &&
      !save.getClientRects().length,
  )
  parent.postMessage('done', '*')
}

async function run(moduleName: string): Promise<void> {
  if (Reflect.has(window, 'acquireVsCodeApi') || Reflect.has(window, 'require') || self.origin !== 'null')
    throw new Error('Unexpected authority')
  let denied = false
  try {
    void parent.document
  } catch {
    denied = true
  }
  if (!denied) throw new Error('DOM')
  const direct = await directFetch('data:text/plain,blocked').then(
    () => true,
    () => false,
  )
  if (direct) throw new Error('CSP')

  // A transparent dialog still shows its gradient while the list bleeds through.
  const layer = document.createElement('div')
  document.body.append(layer)
  try {
    for (const name of ['layer-1', 'layer-2', 'layer-3', 'mask-1']) {
      layer.style.backgroundColor = 'var(--dsw-alias-bg-' + name + ')'
      const color = getComputedStyle(layer).backgroundColor
      if (!color || color === 'rgba(0, 0, 0, 0)' || (name !== 'mask-1' && /rgba|\//u.test(color)))
        throw new Error('Missing frame surface')
    }
  } finally {
    layer.remove()
  }

  parent.postMessage('isolated', '*')
  if (moduleName === '@zzerx/dsh-plugin-notes') return exerciseCollection()
  await waitFor(() => !!document.querySelector('.kf-field-name input'))
  const write = ![...document.querySelectorAll('.kf-card b')].some((el) => el.textContent === 'UI probe')
  const card = document.querySelector('.kf-card')
  if (!card || getComputedStyle(card).display !== 'flex' || card.getBoundingClientRect().height === 0)
    throw new Error('Style')
  if (write) {
    const input = document.querySelector('.kf-field-name input')
    const save = [...document.querySelectorAll('button')].find((button) => button.textContent === '保存计划')
    if (!(input instanceof HTMLInputElement) || !save) throw new Error('Form')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'UI probe')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    save.click()
  }
  await waitFor(() =>
    [...document.querySelectorAll('.kf-card b')].some((el) => el.textContent === 'UI probe'),
  )

  parent.postMessage('done', '*')
}
window.addEventListener(
  'message',
  ({ source, data }: MessageEvent<{ probe: boolean; moduleName: string }>) => {
    if (source !== parent || data.probe) return
    void run(data.moduleName).catch(failed)
  },
  { once: true },
)

// Exercise deliberate startup failures before the page is loaded.
function exerciseFailures(): void {
  // A failing apply must release its effects before the next registration in this realm.
  let released = false
  let rejected = false
  const error = new Error('Deliberate fixture failure')
  try {
    mountMain(
      'broken',
      (load) =>
        load({
          id: 'broken',
          factory: () => ({
            apply(ctx) {
              ctx.effect(() => () => {
                released = true
              })
              throw error
            },
          }),
        }),
      failed,
    )
  } catch (reason) {
    rejected = reason === error
  }
  if (!released || !rejected) throw new Error('Missing cleanup')
  for (const missing of ['module', 'service', 'main']) {
    let refused = false
    try {
      mountMain(
        'unsupported',
        (load) =>
          load({
            id: 'unsupported',
            factory: (require) => {
              if (missing === 'module') require('missing')
              return { inject: missing === 'service' ? ['missing'] : [], apply: () => undefined }
            },
          }),
        failed,
      )
    } catch (reason) {
      refused =
        reason instanceof Error &&
        reason.message === { module: 'Module', service: 'Service', main: 'No unique main slot' }[missing]
    }
    if (!refused) throw new Error('Unexpected support')
  }
}
exerciseFailures()
