import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** Same runtime-owned external modules as the managed factory. Only written to test home. */
export async function testCompanion(folder: string): Promise<string> {
  const connect = process.env.DSH_UI_CONNECT
  if (connect) {
    // Exercise the actual entry and listener, with no credentials service for OS pairing.
    const entry = pathToFileURL(resolve(connect, 'src/index.mjs')).href
    const file = join(folder, 'test-companion.mjs')
    await writeFile(
      file,
      `
import { apply as connect, inject } from ${JSON.stringify(entry)}
export { inject }
export const name = 'observer'
export function apply(ctx) {
  connect({
    get: (...args) => ctx.get(...args),
    on: (...args) => ctx.on(...args),
    inject: (services, start) => ctx.inject(services, inner => {
      start({
        webServer: inner.webServer, connection: inner.connection, typertGateway: inner.typertGateway,
        waterfall: (...args) => inner.waterfall(...args),
        effect: (...args) => inner.effect(...args),
        get: (...args) => inner.get(...args),
        settings: { describe: () => [{ ns: 'vscode-connect', enabled: true, revision: 0 }] }
      })
      shadow(inner)
    })
  }, { enabled: { get: () => true } })
}
function shadow(ctx) {
  ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:'/dsh-keep-fit-api/other',handler(_req,res){
      res.writeHead(200,{'content-type':'application/json'})
      res.end('{"fixture":true}')
    }
  }))
}`,
    )
    return file
  }
  const result = await build({
    entryPoints: [resolve('packages/dsh-editor-bridge/src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['@deepseek-ai/*'],
    write: false,
  })
  const file = join(folder, 'test-companion.mjs')
  await writeFile(
    file,
    `import {createRequire} from 'node:module'
 const require=createRequire(${JSON.stringify(process.env.DSH_LIVE_RUNTIME)})
 const module={exports:{}}
 function load(module, exports){
 ${result.outputFiles[0]!.text}
 }
 load(module,module.exports)
 export const name='observer'
 export const inject=['typert','tools']
 export function apply(ctx){
   try{module.exports.apply(ctx)}catch{ctx.logger?.warn('Editor integration unavailable')}
   ctx.inject(['webServer'],inner=>inner.effect(()=>inner.webServer.register({
    kind:'exact',path:'/dsh-keep-fit-api/other',handler(_req,res){
     res.writeHead(200,{'content-type':'application/json'})
     res.end('{"fixture":true}')
    }
   })))
 }
 `,
  )
  return file
}
