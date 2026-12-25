import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** Same runtime-owned external modules as the managed factory. Only written to test home. */
export async function testCompanion(folder: string): Promise<string> {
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
