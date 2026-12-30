import { describe, expect, it, vi } from 'vitest'
import { isReferenceDrag, referenceDrop } from './reference-drop.js'
function transfer(data: Record<string, string>): DataTransfer {
  return {
    types: Object.keys(data),
    getData: vi.fn((type: string) => {
      if (type === 'codeeditors') throw Error('must not access editor contents')
      return data[type] ?? ''
    }),
  } as unknown as DataTransfer
}
describe('reference drops', () => {
  it('uses the full VS Code URI list without accessing embedded buffers', () => {
    const drop = transfer({
      codefiles: '[]',
      codeeditors: 'private',
      'text/uri-list': 'file:///first',
      'application/vnd.code.uri-list': 'file:///folder\r\nfile:///first\r\nfile:///first',
    })
    expect(isReferenceDrag(drop)).toBe(true)
    expect(referenceDrop(drop)).toEqual({ source: 'resources', uris: ['file:///folder', 'file:///first'] })
  })
  it('recovers Explorer paths even when the Webview loses custom URI lists', () => {
    const path = 'E:\\deepseek workspace\\build #1%.cmd'
    const expected = 'file:///E:/deepseek%20workspace/build%20%231%25.cmd'
    const plain = transfer({ 'text/plain': path })
    expect(isReferenceDrag(plain)).toBe(false)
    expect(isReferenceDrag(plain, true)).toBe(true)
    expect(referenceDrop(plain)).toEqual({ source: 'resources', uris: [expected] })
    expect(
      referenceDrop(
        transfer({ CodeFiles: JSON.stringify([path, 'E:\\other.cmd']), 'text/uri-list': expected }),
      )?.uris,
    ).toEqual([expected, 'file:///E:/other.cmd'])
    expect(referenceDrop(transfer({ ResourceURLs: JSON.stringify([expected]) }))?.uris).toEqual([expected])
    expect(referenceDrop(transfer({ 'text/plain': 'build.cmd' }))).toBeUndefined()
    expect(referenceDrop(transfer({ 'text/plain': '/project/../other' }))).toBeUndefined()
    expect(isReferenceDrag(transfer({ Files: '', 'text/plain': path }), true)).toBe(false)
  })
  it('recognizes tabs and terminal drags', () => {
    expect(referenceDrop(transfer({ codeeditors: '', 'text/uri-list': 'file:///a.vsix' }))).toEqual({
      source: 'tabs',
      uris: ['file:///a.vsix'],
    })
    expect(referenceDrop(transfer({ terminals: '["vscode-terminal:/workspace/1#Build"]' }))?.source).toBe(
      'terminals',
    )
  })
  it('rejects incomplete or unsafe payloads without falling back to uploads', () => {
    expect(referenceDrop(transfer({ terminals: 'invalid' }))).toBeUndefined()
    expect(
      referenceDrop(transfer({ 'text/uri-list': 'file:///first\nhttps://example.test' })),
    ).toBeUndefined()
    expect(isReferenceDrag(transfer({ Files: '', 'text/uri-list': 'file:///external' }))).toBe(false)
  })
})
