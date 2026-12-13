import type { AssembledPromptLike, MinimalContext, PromptSectionLike } from './types.js'

export const PROMPT_SECTION_NAME = 'dsh-think-zh/language'
/**
 * DSH 官方稀疏分配约定：第三方插件可用任意有限整数，sections 按 order 升序、平局按名称
 * code-unit 序（comparePromptSections）。宿主最小的内置 section 是 harness 身份段
 * （HARNESS_IDENTITY，order -1000），persona 为 0、工具指引 1000+。取 -1000000 稳居全部
 * 内置段之前：语言要求必须最先出现，落在尾部会被大段工具指引稀释、与其他指令混淆。
 */
export const PROMPT_SECTION_ORDER = -1000000

const SECTION_SPEC: Omit<PromptSectionLike, 'text'> = {
  name: PROMPT_SECTION_NAME,
  order: PROMPT_SECTION_ORDER,
  // 文本是自然语言指令，不是模板：关掉宿主的 `{{name}}` 插值，否则自定义
  // injectionText 里任何 `{{` 都会让 assemble() 抛 unknown prompt variable，
  // 连带把该会话的每一份请求都打挂。
  interpolate: false,
}

/**
 * 向 host 的 systemPrompt 服务注册中文指令 section，并注册 assemble 置顶兜底。
 *
 * `text` 以提供者形态注册：宿主在每次组装时调用它（`section.text(context)`），
 * 因此 volatile 配置改完的下一份请求即生效，无需重挂插件或重注册 section。
 * section 注册成功后再注册 `system-prompt/assemble` 末端重排（第二重置顶保障）。
 *
 * 失败时绝不抛出，但会以 error 级别记录明确诊断：
 * - systemPrompt 服务缺失（多为宿主未加载该服务或插件缺 `inject` 声明）；
 * - section 注册抛错（如名称冲突）。
 * 两路失败都返回空函数 disposer，调用方无需区分。
 * @param ctx - 宿主上下文。
 * @param text - 每次组装现读的指令文本提供者。
 * @returns 注册的 disposer（失败时为空函数）。
 */
export function registerLanguageInjection(ctx: MinimalContext, text: () => string): () => void {
  if (typeof ctx.systemPrompt?.section !== 'function') {
    ctx.logger.error(
      `dsh-think-zh: systemPrompt 服务不可用，语言指令未注入。请确认插件声明了 inject: ["systemPrompt"] 且宿主已注册该服务。`,
    )
    return () => {}
  }
  try {
    const disposer = ctx.systemPrompt.section({ ...SECTION_SPEC, text })
    registerAssemblyHoist(ctx)
    return disposer
  } catch (error: unknown) {
    ctx.logger.error(`dsh-think-zh: 注册 system prompt section（${PROMPT_SECTION_NAME}）失败: ${String(error)}`)
    return () => {}
  }
}

/**
 * 在 `system-prompt/assemble` 瀑布末端把本插件 section 的 order 压到最小安全整数。
 *
 * 宿主 `assemble()` 在瀑布**返回之后**还会执行一次
 * `sections.sort(comparePromptSections)`（`a.order - b.order || compareNames(a.name, b.name)`），
 * 所以「只把本段挪到数组首位」会被这一行立刻还原——1.1.1 的兜底因此是死代码：
 * 任何插件用比 -1000000 更小的 order，或同 order 且名字 code-unit 序在前，
 * 都能压在语言要求之前。这里改为覆写 order 为 Number.MIN_SAFE_INTEGER，
 * 让宿主那次重排也把本段排到首位。
 *
 * 非原地重建：兼容冻结数组与共享引用；只在本段存在时返回新数组，其余段原样透传。
 * 宿主过老（无瀑布注册面）时静默跳过：order -1000000 已提供常态置顶保障。
 */
function registerAssemblyHoist(ctx: MinimalContext): void {
  if (typeof ctx.on !== 'function') return
  try {
    ctx.on('system-prompt/assemble', async (assembly, _context, next): Promise<AssembledPromptLike> => {
      const assembled = await next()
      const sections = assembled?.sections
      if (!Array.isArray(sections)) return assembled
      const index = sections.findIndex((section) => section?.name === PROMPT_SECTION_NAME)
      // 本段被其他插件抑制时不动宿主决策。
      if (index === -1) return assembled
      // 已是理论最小值：幂等，避免每轮都重建数组。
      if (sections[index]?.order === Number.MIN_SAFE_INTEGER) return assembled
      return {
        ...assembled,
        sections: sections.map((section) =>
          section?.name === PROMPT_SECTION_NAME ? { ...section, order: Number.MIN_SAFE_INTEGER } : section,
        ),
      }
    })
  } catch (error: unknown) {
    ctx.logger.error(`dsh-think-zh: 注册 system-prompt/assemble 置顶兜底失败: ${String(error)}`)
  }
}
