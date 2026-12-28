import { testCompanion } from './companion.js'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createImportMetaUrlPlugin } from '../../../apps/extension/esbuild-import-meta-url.mjs'
import { build } from 'esbuild'
import { it } from 'vitest'

it.skipIf(
  process.env.DSH_LIVE_SMOKE !== '1' || !process.env.DSH_UI_SAMPLE || !process.env.DSH_VSCODE_E2E_EXECUTABLE,
)(
  'renders the real page, saves and reopens in isolated VS Code',
  async () => {
    const executable = process.env.DSH_VSCODE_E2E_EXECUTABLE
    if (!executable || !process.env.DSH_LIVE_RUNTIME) throw new Error('Explicit test executables required')
    const folder = await mkdtemp(join(tmpdir(), 'dsh-ui-test-'))
    try {
      await writeFile(
        join(folder, 'package.json'),
        JSON.stringify({
          name: 'dsh-ui-test',
          publisher: 'probe',
          version: '0.0.1',
          engines: { vscode: '^1.106.0' },
        }),
      )
      const script = (name: string): string => resolve('tests/live-dsh/plugin-ui', name + '.ts')
      // Match the production sandbox. Linked renderer peers can otherwise bundle
      // a second copy of React from a different checkout and break hooks.
      const webview = createRequire(resolve('apps/webview/package.json'))
      const inner = await build({
        alias: {
          react: dirname(webview.resolve('react/package.json')),
          'react-dom': dirname(webview.resolve('react-dom/package.json')),
        },
        entryPoints: [script('frame')],
        platform: 'browser',
        bundle: true,
        minify: true,
        write: false,
      })
      await build({
        entryPoints: [script('outer')],
        define: { __DSH_PLUGIN_BOOTSTRAP__: JSON.stringify(inner.outputFiles[0]!.text) },
        bundle: true,
        minify: true,
        outdir: folder,
        platform: 'browser',
        nodePaths: [resolve('apps/webview/node_modules')],
      })
      await build({
        entryPoints: [script('suite')],
        bundle: true,
        outfile: join(folder, 'suite.js'),
        platform: 'node',
        external: ['vscode'],
        plugins: [createImportMetaUrlPlugin()],
        format: 'cjs',
      })
      const observer = await testCompanion(folder)
      await new Promise<void>((accept, reject) => {
        const child = spawn(
          executable,
          [
            '--user-data-dir=' + join(folder, 'user'),
            '--extensions-dir=' + join(folder, 'extensions'),
            '--disable-extensions',
            '--disable-updates',
            '--skip-welcome',
            '--skip-release-notes',
            '--extensionDevelopmentPath=' + folder,
            '--extensionTestsPath=' + join(folder, 'suite.js'),
          ],
          {
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 105000,
            env: { ...process.env, DSH_UI_NODE: process.execPath, DSH_TEST_OBSERVER: observer },
          },
        )
        // VS Code may print unrelated account, path and network diagnostics. Keep only a test failure code.
        let failure = 'unknown'
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8')
          stream.on('data', (chunk: string) => {
            const code = chunk.match(/DSH_PROBE_(START|WRITE|REOPEN|COMPLETE)\b/u)?.[1]
            if (code) failure = code
          })
        }
        child.on('error', reject)
        child.on('exit', (code) =>
          code === 0 ? accept() : reject(new Error('VS Code probe failed at ' + failure)),
        )
      })
      if ((await readFile(join(folder, 'complete'), 'utf8')) !== 'ok') throw new Error('Missing test result')
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 6 })
    }
  },
  120000,
)
