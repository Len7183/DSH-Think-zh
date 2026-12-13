import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface Pkg {
  version: string
  scripts: Record<string, string | undefined>
  files: string[]
  engines: Record<string, string>
  dsh: { client: { platform: string; inject: string[] } }
}

/** package.json 契约：安装方式（git-hosted）与打包清单依赖这些字段，漂移即安装事故。 */
const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as Pkg

describe('package.json 安装契约', () => {
  it('版本为 1.1.1', () => {
    expect(pkg.version).toBe('1.1.1')
  })
  it('不含 prepare 脚本：git 安装不触发构建，pnpm 不再要求 allowBuilds 白名单（Issues #3/#4）', () => {
    expect(pkg.scripts.prepare).toBeUndefined()
    expect(pkg.scripts.prepublish).toBeUndefined()
    expect(pkg.scripts.postinstall).toBeUndefined()
  })
  it('client.js 声明为唯一副作用文件（顶层 window.__ModuleLoader__.load 注册）', () => {
    expect(pkg.sideEffects).toEqual(['./client.js'])
  })
  it('打包清单包含安装所需的全部文件', () => {
    expect(pkg.files).toEqual(expect.arrayContaining(['lib', 'client.js', 'cordis.patch.yml', 'README.md']))
  })
  it('声明 engines.dsh：否则宿主的兼容性判定只看 dsh peer，本包没有 dsh peer 就永远判兼容', () => {
    // 宿主 unmetRequirements：有 engines.dsh 就只看它，否则遍历 @deepseek-ai/dsh* peers。
    // 本包零 runtime 依赖，没有 dsh peer，缺 engines.dsh 等于没有任何版本约束。
    expect(pkg.engines.dsh).toBe('>=0.1.7')
  })
  it('dsh.client.inject 覆盖 client 半实际用到的服务提供者（slots 由 ui-renderer 提供）', () => {
    expect(pkg.dsh.client.platform).toBe('web')
    expect(pkg.dsh.client.inject).toEqual(
      expect.arrayContaining([
        '@deepseek-ai/dsh-client-ui-renderer',
        '@deepseek-ai/dsh-client-ui-settings',
        '@deepseek-ai/dsh-client-ui-settings-general',
        '@deepseek-ai/dsh-client-locale',
      ]),
    )
  })
})
