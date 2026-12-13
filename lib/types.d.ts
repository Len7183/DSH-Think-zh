/**
 * dsh-think-zh 使用的最小宿主接口。
 * 只声明本插件实际调用的形状，避免引入 DSH 子包作为构建依赖（零 runtime 依赖）。
 */
/** 注册到 host systemPrompt 服务的 section 形状。 */
export interface PromptSectionLike {
    /** 唯一名称——重复注册会抛错。 */
    readonly name: string;
    /** 组装顺序（升序拼接）；约定 persona 为 0、工具指引 1000+。 */
    readonly order: number;
    /**
     * 注入文本：字符串，或每次组装现读的提供者。
     * 宿主以 `section.text(context)` 调用提供者（忽略其入参即可）。
     */
    readonly text: string | (() => string);
    /**
     * 是否让宿主对本段做 `{{name}}` 变量插值（宿主缺省为 true）。
     * 本插件的文本是自然语言指令而非模板：自定义 `injectionText` 里出现 `{{`
     * 会让宿主在组装期抛 `unknown prompt variable`，把整条会话的请求打挂，
     * 因此注册时显式关闭。
     */
    readonly interpolate?: boolean;
}
/** agent/pre-step 瀑布（prepend）的最小结构声明——避免引入 dsh-agent 包（零 runtime 依赖）。 */
export interface PreStepPayloadLike {
    signal?: {
        aborted?: boolean;
    };
}
/** pre-step 决策的最小结构声明。 */
export interface PreStepDecisionLike {
    kind?: string;
    messages?: Array<{
        id?: string;
        role?: string;
        source?: {
            kind?: string;
            form?: string;
        };
        content?: Array<{
            type?: string;
            text?: string;
        }>;
    }>;
}
/** system-prompt/assemble 瀑布的最小结构声明——只声明本插件置顶重排所需的形状。 */
export interface AssembledSectionLike {
    readonly name?: string;
    /** 段排序值：宿主在瀑布返回后仍会按它重排，兜底必须改它而不是只挪数组位置。 */
    readonly order?: number;
}
export interface AssembledPromptLike {
    sections?: AssembledSectionLike[];
}
export interface MinimalContext {
    systemPrompt: {
        section(section: PromptSectionLike): () => void;
    };
    /**
     * host 瀑布注册面：per-turn 注入走 `agent/pre-step`（prepend），
     * 静态 section 的置顶兜底走 `system-prompt/assemble`。缺失时各自降级跳过。
     */
    on?: ((event: 'agent/pre-step', handler: (payload: PreStepPayloadLike, next: () => Promise<PreStepDecisionLike>) => Promise<PreStepDecisionLike>, opts?: {
        prepend?: boolean;
    }) => unknown) & ((event: 'system-prompt/assemble', handler: (assembly: AssembledPromptLike, context: unknown, next: () => Promise<AssembledPromptLike>) => Promise<AssembledPromptLike>, opts?: {
        prepend?: boolean;
    }) => unknown);
    logger: {
        error(...args: unknown[]): void;
        /** 宿主日志面可能只有 error；warn 需以可选调用（`warn?.()`）使用。 */
        warn?(...args: unknown[]): void;
    };
}
