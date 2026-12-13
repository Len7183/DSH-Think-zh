/**
 * dsh-think-zh per-turn 用户消息注入（高显著通道）。
 *
 * 动机（2026-09-10 实证，kimi k3-256k）：部分模型对静态 system
 * prompt section 的服从弱（实证 = kimi k3-256k，默认 effort 档、思考已开，
 * 仍从第一步起用英文）；而对话 steering（用户消息通道）可靠重新锚定。因此把同一指令
 * 以用户消息形态每轮前置，作为可选加强（injectPerTurn: true）。
 *
 * 机制 = agent/pre-step 瀑布（prepend）——与宿主事件顺序约定一致：
 * prepend 注册者先于后续处理者看到决策，注入发生在消息进入模型前。
 * 文本由提供者现读，因此设置页改完的下一轮即生效。
 * 失败不抛出：与 injector.ts 同款降级（error 日志，静默跳过）。
 */
import type { MinimalContext, PreStepDecisionLike } from './types.js'

export const PRETURN_MARK = 'dsh-think-zh/preturn'

/**
 * 承载「用户可见输入」的 source.kind 白名单。
 *
 * 宿主 `MessageSourceMap` 是 merge-extensible 联合类型，每个生产者声明自己的 kind，
 * 没有统一 catch-all。1.1.1 只认 `user`，导致这些轮次一条不注入：
 * - `goal`：goal 自动续轮（dsh-goal-round-driver）
 * - `schedule`：定时任务触发的轮次（dsh-schedule）
 * - `agent-message`：其他 agent 发来的消息（dsh-subagent，form: relay）
 * - `runtime-context` 之外的其余用户可见输入
 *
 * 这些消息 `role` 都是 `user`、都进模型，只是 kind 不是 `user`。
 * 排除的是宿主注入的运行时上下文（`runtime-context`：每次组装重发的快照，
 * 往里塞指令会随快照反复叠加）和 `system-prompt` 来源。
 */
const INJECTABLE_SOURCE_KINDS: readonly string[] = ['user', 'goal', 'schedule', 'agent-message', 'command', 'subagent']

/** 明确不注入的来源：宿主自己重发的运行时快照与系统提示。 */
const EXCLUDED_SOURCE_KINDS: readonly string[] = ['runtime-context', 'system-prompt', 'model', 'tool', 'skill-catalog']

/**
 * 判定一条消息是否为「该前置语言指令的模型可见输入」。
 *
 * 判定顺序：排除名单优先（宿主重发内容绝不叠加），其次白名单；source 存在但 kind
 * 不在两者之内时**不注入**——宿主文档明确「consumers fall through unknown kinds」，
 * 未知来源按跳过处理，不臆测成用户输入。只有 source 整体缺省时才按 `role === 'user'`
 * 回退，与 1.1.1 行为一致。
 * @param msg - 一条 pre-step 决策消息。
 * @returns 是否注入。
 */
function isInjectableMessage(msg: { role?: string; source?: { kind?: string } } | undefined): boolean {
  if (!msg) return false
  const kind = msg.source?.kind
  if (typeof kind === 'string') {
    return INJECTABLE_SOURCE_KINDS.includes(kind) && !EXCLUDED_SOURCE_KINDS.includes(kind)
  }
  return msg.role === 'user'
}

/**
 * 注册 per-turn 语言注入：把指令文本前置到每轮第一条用户消息的首个文本块。
 *
 * 只考虑数组中第一条用户可见输入消息，绝不向后顺延：该消息首个文本块已带幂等标记前缀
 * （PRETURN_MARK）时整条决策原样返回。此前按「首个未标记文本块」顺延的实现会让
 * 多 pre-step 调用把标记扩散到同消息后续文本块乃至后续用户消息，幂等守卫形同虚设。
 * @param ctx - 宿主上下文。
 * @param text - 每轮现读的指令文本提供者。
 * @returns 无（ctx.on 的返回值与上游 cordis 语义无关，调用方忽略）。
 */
export function registerPerTurnNudge(ctx: MinimalContext, text: () => string): void {
  if (typeof ctx.on !== 'function') {
    ctx.logger.error('dsh-think-zh: agent/pre-step 瀑布不可用，per-turn 语言指令未注册。宿主可能不提供该瀑布。')
    return
  }
  try {
    ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecisionLike> => {
      // 瀑布契约要求处理器调用 next() 传递决策，不得短路；aborted 只跳过指令改写，
      // 链路行为（含中止语义）交由宿主自查。
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages) || decision.messages.length === 0) {
        return decision
      }
      if (payload?.signal?.aborted) {
        return decision
      }
      const index = decision.messages.findIndex(isInjectableMessage)
      if (index === -1) {
        return decision
      }
      const msg = decision.messages[index]
      if (!msg || !Array.isArray(msg.content)) {
        return decision
      }
      const isText = (block: { type?: string; text?: string } | undefined): block is { type: 'text'; text: string } =>
        !!block && block.type === 'text' && typeof block.text === 'string'
      const blockIndex = msg.content.findIndex(isText)
      if (blockIndex === -1) {
        return decision
      }
      // 幂等判定必须查**注入位置本身**（首个文本块），而不是 content[0]。
      // 首块是图片等非文本时，content[0] 永远不是带标记的文本，判定恒为「未注入」，
      // 多 pre-step 调用就会把标记反复叠加到同一文本块上（1.1.1 的回归）。
      // 同时仍按前缀而非全文子串判定：用户正文恰好出现标记字样（如粘贴本插件 README）
      // 不得被误判为已注入。
      const target = msg.content[blockIndex]
      if (isText(target) && target.text.startsWith(`[${PRETURN_MARK}] `)) {
        return decision
      }
      const messages = decision.messages.slice()
      messages[index] = {
        ...msg,
        content: msg.content.map((block, i) => {
          if (i !== blockIndex || !isText(block)) return block
          return { ...block, text: `[${PRETURN_MARK}] ${text()}\n\n${block.text}` }
        }),
      }
      return { ...decision, messages }
    }, { prepend: true })
  } catch (error: unknown) {
    ctx.logger.error(`dsh-think-zh: 注册 agent/pre-step 失败: ${String(error)}`)
  }
}
