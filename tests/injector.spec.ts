import { describe, expect, it, vi } from 'vitest'
import {
  PROMPT_SECTION_NAME,
  PROMPT_SECTION_ORDER,
  registerLanguageInjection,
} from '../src/injector.js'
import type { AssembledPromptLike } from '../src/types.js'
import { createMockContext, type MockContext } from './helpers.js'

/** 取出注册时传入的 section spec（断言已注册后使用）。 */
function capturedSpec(ctx: ReturnType<typeof createMockContext>): { name: string; order: number; text: unknown } {
  expect(ctx.systemPrompt.section).toHaveBeenCalledTimes(1)
  return ctx.systemPrompt.section.mock.calls[0][0] as never
}

/** 取出 assemble 置顶兜底处理器。 */
function captureHoist(
  ctx: MockContext,
): (assembly: AssembledPromptLike, context: unknown, next: () => Promise<AssembledPromptLike>) => Promise<AssembledPromptLike> {
  const calls = ctx.on.mock.calls.filter((call) => call[0] === 'system-prompt/assemble')
  expect(calls).toHaveLength(1)
  return calls[0][1] as never
}

describe('registerLanguageInjection', () => {
  it('以固定 name/order 与文本提供者注册 system prompt section', () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    expect(ctx.systemPrompt.section).toHaveBeenCalledWith({
      name: PROMPT_SECTION_NAME,
      order: PROMPT_SECTION_ORDER,
      text: expect.any(Function),
      interpolate: false,
    })
  })
  it('注册时关闭宿主 {{name}} 插值：自定义文本含 {{ 不得让 assemble 抛错（回归：整会话请求失败）', () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文，用户输入是 {{user_name}}')
    const spec = capturedSpec(ctx) as { interpolate?: boolean }
    // 宿主缺省 interpolate=true；显式 false 才能让 `{{` 原样透传到模型。
    expect(spec.interpolate).toBe(false)
  })
  it('order -1000000：小于宿主最小内置段（harness 身份段 -1000），瀑布前排序稳居首位', () => {
    expect(PROMPT_SECTION_ORDER).toBe(-1000000)
  })
  it('注册的是提供者：宿主每次组装现取，设置改完即生效', () => {
    const ctx = createMockContext()
    let current = 'A'
    registerLanguageInjection(ctx, () => current)
    const spec = capturedSpec(ctx)
    expect(spec.text).toBeTypeOf('function')
    expect((spec.text as () => string)()).toBe('A')
    current = 'B'
    expect((spec.text as () => string)()).toBe('B')
  })
  it('systemPrompt 服务缺失时记 error 并降级为不注入（不抛出，不注册置顶兜底）', () => {
    const ctx = createMockContext()
    ctx.systemPrompt = { section: undefined as unknown as typeof ctx.systemPrompt.section }
    expect(() => registerLanguageInjection(ctx, () => '请用中文')).not.toThrow()
    expect(ctx.logger.error).toHaveBeenCalled()
    expect(ctx.logger.error.mock.calls[0][0]).toContain('systemPrompt 服务不可用')
    expect(ctx.on).not.toHaveBeenCalled()
  })
  it('注册失败时记 error 并降级为不注入（不抛出）', () => {
    const ctx = createMockContext()
    ctx.systemPrompt.section.mockImplementation(() => { throw new Error('duplicate section') })
    expect(() => registerLanguageInjection(ctx, () => '请用中文')).not.toThrow()
    expect(ctx.logger.error).toHaveBeenCalled()
  })
  it('返回 section 注册的 disposer', () => {
    const ctx = createMockContext()
    const disposer = vi.fn()
    ctx.systemPrompt.section.mockReturnValue(disposer)
    expect(registerLanguageInjection(ctx, () => '请用中文')).toBe(disposer)
  })
})

describe('assemble 置顶兜底', () => {
  it('section 注册成功后注册 system-prompt/assemble 末端重排', () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    expect(ctx.on).toHaveBeenCalledTimes(1)
    expect(ctx.on).toHaveBeenCalledWith('system-prompt/assemble', expect.any(Function))
  })
  it('宿主过老（ctx.on 缺失）时静默跳过：order 已提供置顶保障，不记 error', () => {
    const ctx = createMockContext()
    delete (ctx as { on?: unknown }).on
    expect(() => registerLanguageInjection(ctx, () => '请用中文')).not.toThrow()
    expect(ctx.logger.error).not.toHaveBeenCalled()
    expect(ctx.systemPrompt.section).toHaveBeenCalledTimes(1)
  })
  it('ctx.on 注册抛错时记 error，不影响 section 注册', () => {
    const ctx = createMockContext()
    ctx.on.mockImplementation(() => { throw new Error('waterfall unavailable') })
    expect(() => registerLanguageInjection(ctx, () => '请用中文')).not.toThrow()
    expect(ctx.systemPrompt.section).toHaveBeenCalledTimes(1)
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringContaining('置顶兜底失败'))
  })
  it('handler：把本插件 section 的 order 压到最小安全整数，其余段 order 不变', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const assembly: AssembledPromptLike = {
      sections: [
        { name: 'deployment:persona-prefix', order: 0 },
        { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER },
        { name: 'harness-identity', order: -1000 },
        { name: 'tool:bash', order: 1000 },
      ],
    }
    const out = await hoist(assembly, {}, async () => assembly)
    expect(out.sections?.find((s) => s.name === PROMPT_SECTION_NAME)?.order).toBe(Number.MIN_SAFE_INTEGER)
    expect(out.sections?.map((s) => s.order)).toEqual([0, Number.MIN_SAFE_INTEGER, -1000, 1000])
  })
  it('handler：宿主瀑布后的 sort 仍把本段排首位（回归：1.1.1 只挪数组位置，被宿主重排还原）', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const assembly: AssembledPromptLike = {
      sections: [
        // 更小 order 的竞争者：1.1.1 的挪位置兜底压不住它。
        { name: 'zzz-rival', order: -9999999 },
        { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER },
        { name: 'harness-identity', order: -1000 },
      ],
    }
    const out = await hoist(assembly, {}, async () => assembly)
    // 复刻宿主 assemble() 的收尾：按 order 升序、平局按 name code-unit 序。
    const sorted = [...(out.sections ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), 'en'))
    expect(sorted[0]?.name).toBe(PROMPT_SECTION_NAME)
  })
  it('handler：order 已是理论最小值时原样透传（幂等，不重建数组）', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const assembly: AssembledPromptLike = {
      sections: [{ name: PROMPT_SECTION_NAME, order: Number.MIN_SAFE_INTEGER }, { name: 'deployment:persona-prefix', order: 0 }],
    }
    const out = await hoist(assembly, {}, async () => assembly)
    expect(out).toBe(assembly)
  })
  it('handler：sections 中没有本插件 section 时原样透传', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const assembly: AssembledPromptLike = { sections: [{ name: 'deployment:persona-prefix' }] }
    const out = await hoist(assembly, {}, async () => assembly)
    expect(out).toBe(assembly)
  })
  it('handler：sections 缺失或非数组时原样透传', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const empty = {} as AssembledPromptLike
    expect(await hoist(empty, {}, async () => empty)).toBe(empty)
    const broken = { sections: 'nope' as unknown as AssembledPromptLike['sections'] }
    expect(await hoist(broken, {}, async () => broken)).toBe(broken)
  })
  it('handler：只改本段 order，next 结果的其余字段与其余段原样保留', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const assembly = {
      sections: [{ name: 'deployment:persona-prefix', order: 0 }, { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER }],
      contexts: [{ name: 'sandbox-policy', text: '...' }],
      tools: [{ name: 'read' }],
    }
    const out = await hoist(assembly, {}, async () => assembly)
    expect(out.sections?.find((s) => s.name === PROMPT_SECTION_NAME)?.order).toBe(Number.MIN_SAFE_INTEGER)
    expect(out.sections?.[0]).toBe(assembly.sections[0])
    expect(out.contexts).toBe(assembly.contexts)
    expect(out.tools).toBe(assembly.tools)
  })
  it('handler：sections 为冻结数组时正常重排且不抛错（非原地修改）', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const frozen = Object.freeze([
      { name: 'deployment:persona-prefix', order: 0 },
      { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER },
    ]) as unknown as AssembledPromptLike['sections']
    const assembly: AssembledPromptLike = { sections: frozen }
    const out = await hoist(assembly, {}, async () => assembly)
    expect(out.sections?.find((s) => s.name === PROMPT_SECTION_NAME)?.order).toBe(Number.MIN_SAFE_INTEGER)
    expect(out.sections).not.toBe(frozen)
  })
  it('handler：非原地修改——下游原数组的 order 与顺序保持不变', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const sections = [
      { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER },
      { name: 'deployment:persona-prefix', order: 0 },
      { name: 'tool:bash', order: 1000 },
    ]
    const assembly: AssembledPromptLike = { sections }
    await hoist(assembly, {}, async () => assembly)
    expect(sections.map((section) => section.order)).toEqual([PROMPT_SECTION_ORDER, 0, 1000])
  })
  it('handler：重排作用于 next 的下游结果，而非入参 assembly', async () => {
    const ctx = createMockContext()
    registerLanguageInjection(ctx, () => '请用中文')
    const hoist = captureHoist(ctx)
    const input: AssembledPromptLike = { sections: [{ name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER }, { name: 'deployment:persona-prefix', order: 0 }] }
    const downstream: AssembledPromptLike = { sections: [{ name: 'injected-by-other', order: -5 }, { name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER }] }
    const out = await hoist(input, {}, async () => downstream)
    expect(out.sections?.find((s) => s.name === PROMPT_SECTION_NAME)?.order).toBe(Number.MIN_SAFE_INTEGER)
    expect(out.sections?.map((section) => section.name)).toEqual(['injected-by-other', PROMPT_SECTION_NAME])
  })
})
