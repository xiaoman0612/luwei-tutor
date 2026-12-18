import { parseQqControlBlocks } from './control.js';
export const DEFAULT_QQ_REPLY_STYLE_SKILL_NAME = 'qq-session-reply-style';
const QQ_REPLY_STYLE_SKILL_REPEAT_INTERVAL = 30;
export function sessionKeyOf(ctx) {
    return `${ctx.scope}:${ctx.scope === 'private' ? ctx.userId : ctx.groupId}`;
}
/**
 * 若把 rest 切在 cut(含)处会把一个 [CQ:...] 码劈成两半,返回该码的起始下标;否则 -1。
 *
 * 为什么要单独管:CQ 码被拆进两条消息后,NapCat 两条都解析不出图片,图静默消失
 * —— 与 2026-10-12 08:42 那次"文字到了、图没到"是同一类失败,只是触发点不同。
 */
function cqCodeSplitAt(rest, cut) {
    const open = rest.lastIndexOf('[CQ:', cut);
    if (open < 0)
        return -1;
    const close = rest.indexOf(']', open);
    return close < 0 || close > cut ? open : -1;
}
/**
 * 把文本按最大长度切分为多条,保证每条不超过 maxLen。
 * 优先在换行/标点附近切(保持可读),实在没有边界则硬切。
 * 唯一例外:CQ 码(图片等)必须整码留在同一条消息里。
 */
export function splitText(text, maxLen) {
    if (maxLen <= 0 || text.length <= maxLen)
        return text === '' ? [] : [text];
    const parts = [];
    let rest = text;
    while (rest.length > maxLen) {
        // 在 maxLen-1 往前找最近的换行或标点作为切点(留一位容纳标点)
        const searchTo = maxLen - 1;
        let cut = rest.lastIndexOf('\n', searchTo);
        if (cut <= 0)
            cut = Math.max(rest.lastIndexOf('。', searchTo), rest.lastIndexOf('！', searchTo), rest.lastIndexOf('？', searchTo), rest.lastIndexOf('.', searchTo), rest.lastIndexOf('，', searchTo), rest.lastIndexOf(',', searchTo));
        if (cut <= 0)
            cut = searchTo; // 无边界,硬切(maxLen-1,保证 <= maxLen)
        // 别把 CQ 码切开:切点若落在码里,挪到码前;码就在开头且装得下,就挪到码后。
        const splitAt = cqCodeSplitAt(rest, cut);
        if (splitAt > 0) {
            cut = splitAt - 1;
        }
        else if (splitAt === 0) {
            const close = rest.indexOf(']');
            cut = close > 0 && close < maxLen ? close : searchTo; // 码本身超长:只能硬切
        }
        parts.push(rest.slice(0, cut + 1).trimStart());
        rest = rest.slice(cut + 1);
    }
    if (rest.trim())
        parts.push(rest.trimStart());
    return parts.filter((p) => p.length > 0);
}
/** 私有控制块的起止标记(协议定义见 handlers/control.js 的 QQ_CONTROL_BLOCK_TAG)。 */
const CONTROL_BLOCK_OPEN = '<dsh-qq-bridge-control>';
const CONTROL_BLOCK_CLOSE = '</dsh-qq-bridge-control>';
/** 未闭合的控制块最多攒这么多字符:畸形输出不能让内存无限涨。 */
const CONTROL_HOLD_LIMIT = 16_384;
/** 去掉全部空白后比较,用于判断"这段正文是否已经边生成边发过了"。 */
function stripSpaces(text) {
    return text.replace(/\s+/g, '');
}
/** text 结尾是否是 tag 的一段前缀(标记被 delta 切开);是则返回该前缀长度,否则 0。 */
function partialTagTail(text, tag) {
    const max = Math.min(tag.length - 1, text.length);
    for (let n = max; n > 0; n -= 1) {
        if (text.endsWith(tag.slice(0, n)))
            return n;
    }
    return 0;
}
/**
 * 流式回发的"安全切分器"(LOCAL FORK)。
 *
 * 边生成边回发的前提是:交出去的每一段都必须是**完整的、可以给用户看的**文本。
 * 上游干脆把流式关掉正是因为做不到这点
 * (`const canStreamText = this.opts.streamText && !this.opts.controlDispatcher`,
 * 而 plugin.js 永远会传 controlDispatcher → 流式是死代码),代价是 ack 之后整轮静默:
 * 2026-10-13 实测图片回合在「收到，正在处理...」之后静默整整 5 分钟。
 * 这里补上两件事,让流式与遥控语义共存:
 *   1. 控制块 `<dsh-qq-bridge-control>…</dsh-qq-bridge-control>` 的内容一个字都不回发
 *      ——它是给插件执行的遥控指令,不是给学生的回复。注意只是"不回发":整轮结束后的
 *      最终文本仍会原样交给 controlDispatcher 解析执行,set_cwd / save_memo 照旧生效。
 *   2. `[CQ:…]` 码必须整码留在同一段里,未闭合就压住等后续 delta。同一个事故来源:
 *      2026-10-12 08:42 被拆开的 CQ 码让 NapCat 两条都解析不出图片,「文字到了、图没到」。
 * 标记本身被 delta 切开时同样不能先发出去(否则用户会看到半截 `<dsh-qq-bridge-co`)。
 */
export class StreamingTextFilter {
    pending = '';
    /** 收下一段 delta,返回"现在就可以回发"的文本(可能是空串)。 */
    push(chunk) {
        this.pending += chunk;
        return this.drain(false);
    }
    /** 本轮结束:把压住的正文放出来;未闭合的控制块丢弃(半截遥控指令不该发出去)。 */
    flush() {
        return this.drain(true);
    }
    drain(final) {
        let out = '';
        for (;;) {
            const openAt = this.pending.indexOf(CONTROL_BLOCK_OPEN);
            if (openAt >= 0) {
                out += this.pending.slice(0, openAt);
                const rest = this.pending.slice(openAt);
                const closeAt = rest.indexOf(CONTROL_BLOCK_CLOSE);
                if (closeAt < 0) {
                    this.pending = final || rest.length > CONTROL_HOLD_LIMIT ? '' : rest;
                    return out;
                }
                this.pending = rest.slice(closeAt + CONTROL_BLOCK_CLOSE.length);
                continue;
            }
            if (final) {
                const tagTail = partialTagTail(this.pending, CONTROL_BLOCK_OPEN);
                if (tagTail > 0)
                    this.pending = this.pending.slice(0, this.pending.length - tagTail);
                out += this.pending;
                this.pending = '';
                return out;
            }
            // 未闭合的 CQ 码:压到 ']' 到来为止(码里不会有 ']',所以这样判够用)。
            const cqOpen = this.pending.lastIndexOf('[CQ:');
            if (cqOpen >= 0 && this.pending.indexOf(']', cqOpen) < 0) {
                out += this.pending.slice(0, cqOpen);
                this.pending = this.pending.slice(cqOpen);
                return out;
            }
            const hold = Math.max(partialTagTail(this.pending, CONTROL_BLOCK_OPEN), partialTagTail(this.pending, '[CQ:'));
            if (hold > 0) {
                out += this.pending.slice(0, this.pending.length - hold);
                this.pending = this.pending.slice(this.pending.length - hold);
                return out;
            }
            out += this.pending;
            this.pending = '';
            return out;
        }
    }
}
/**
 * A 内置 handler:QQ 消息 → 遥控 DSH Agent → 回发。
 */
export class AgentRpcHandler {
    executor;
    opts;
    name = 'agent';
    qqStyleSkillTurnCounts = new Map();
    constructor(executor, opts = {}) {
        this.executor = executor;
        this.opts = opts;
    }
    test(payload) {
        if (this.opts.reservedCommands?.some((command) => payload === command || payload.startsWith(`${command} `))) {
            return false;
        }
        // 默认所有有效载荷都交给 Agent(可扩展:保留特定子命令给其它 handler)。
        // 若不希望 Agent 吞掉所有指令,可改成匹配某前缀,例如 payload 以 `ask ` 开头。
        return true;
    }
    /** 把一段文本按 maxLen 切分后逐条回发。 */
    async respondChunk(ctx, chunk) {
        const maxLen = this.opts.maxMessageLength ?? 4500;
        const parts = splitText(chunk, maxLen);
        for (const part of parts)
            await ctx.respond(part);
    }
    /**
     * 流式收尾(LOCAL FORK)。
     *
     * 与 respondAgentOutput 的唯一区别是:正文可能已经"边生成边发"出去了,不能再发一遍。
     * 控制块的 errors / actions 必须照旧执行 —— 它们在流里被压住、没给用户看过,
     * 但遥控语义不能丢(set_cwd / save_memo / set_reasoning_effort 都靠这里生效)。
     *
     * 判断"是否已经发过"用去空白后的 `endsWith`,不用逐字相等:
     *  - 多步回合里中间步骤的旁白也会被流式发出去,最终文本只是最后一条 assistant 消息,
     *    逐字相等永远不成立 → 会把整段回复发第二遍(比慢更糟)。
     *  - 但也不能只因为"发过东西"就不补发:如果最终正文根本没进过流(例如 DSH 没为这段
     *    发 text-delta),不补发就等于丢回复。endsWith 两个坑都避开了:发过 → 命中,不重发;
     *    没发过 → 不命中,补发。
     */
    async respondStreamedFinal(ctx, sessionKey, result, streamed) {
        const dispatcher = this.opts.controlDispatcher;
        const strip = (text) => stripSpaces(text);
        if (!dispatcher) {
            if (!strip(streamed).endsWith(strip(result)))
                await this.respondChunk(ctx, result);
            return;
        }
        const parsed = parseQqControlBlocks(result);
        for (const error of parsed.errors)
            await this.respondChunk(ctx, error);
        for (const action of parsed.actions) {
            const message = await dispatcher.dispatch(action, { sessionKey, source: ctx });
            if (message)
                await this.respondChunk(ctx, message);
        }
        const visible = (parsed.visibleText ?? '').trim() ? parsed.visibleText : '';
        if (!visible)
            return;
        if (strip(streamed).endsWith(strip(visible)))
            return;
        await this.respondChunk(ctx, visible);
    }
    async run(ctx) {
        const sessionKey = sessionKeyOf(ctx);
        const styleSkill = this.nextQqStyleSkillInjection(sessionKey);
        const payload = formatQqReplyStyleSkillPrompt(ctx.payload, styleSkill);
        const gate = this.opts.webActivityGate;
        if (gate?.isBusy()) {
            await this.respondChunk(ctx, this.opts.webBusyMessage ?? '当前 Web 会话正在运行，请稍后...');
            await gate.enqueueWhenIdle(() => this.runAgentTurn(ctx, sessionKey, payload));
            return;
        }
        await this.runAgentTurn(ctx, sessionKey, payload);
    }
    async runAgentTurn(ctx, sessionKey, payload) {
        const ackMessage = this.opts.ackMessage ?? '收到，正在处理...';
        const timeoutMs = this.opts.timeoutMs;
        const timeoutMessage = this.opts.timeoutMessage ?? 'agent 无响应，请稍后重试。';
        let active = true;
        try {
            if (ackMessage)
                await this.respondChunk(ctx, ackMessage);
            // LOCAL FORK: a picture turn spends tens of seconds downloading,
            // reading and reasoning before the first token. Say so once, so the
            // user knows the image landed instead of staring at the ack.
            if (ctx.hasImage)
                await this.respondChunk(ctx, '图片收到啦，我先读一遍题，马上给你反馈～');
            // LOCAL FORK: 上游此处是 `this.opts.streamText && !this.opts.controlDispatcher`,
            // 而 plugin.js 永远会传 controlDispatcher → 流式分支是死代码。后果不是"少了个可选功能":
            // 一个回合里 agent 会跑几十步工具、写好几分钟,期间除了 ack 一个字都不发,
            // 用户看到的就是卡死(2026-10-13 实测图片回合静默 5 分钟、30-77 步)。
            // 遥控语义与流式的冲突已经在 StreamingTextFilter 里解决(控制块不回发、最终仍执行),
            // 所以这里可以放心让两者共存。
            const canStreamText = this.opts.streamText;
            if (!canStreamText) {
                // AgentExecutor.run resolve 即本轮完成标志:DSH executor 在内部等待 agent.whenIdle()。
                const result = await withTimeout(this.executor.run(sessionKey, payload), timeoutMs);
                active = false;
                await this.respondAgentOutput(ctx, sessionKey, result || '(no output)');
                return;
            }
            const streamedText = [];
            const filter = new StreamingTextFilter();
            // 分段返回:agent 边产出边回发,用户不必等整轮结束。
            // 默认只回发「思考结果」(kind='text');思考过程(reasoning)默认忽略,
            // 避免逐 token 的思考增量在聊天框刷屏。可用 streamReasoning 开启。
            const result = await withTimeout(this.executor.run(sessionKey, payload, (chunk, kind) => {
                if (!active)
                    return;
                if (kind === 'reasoning') {
                    if (this.opts.streamReasoning)
                        void this.respondChunk(ctx, chunk);
                    return;
                }
                // 控制块与未闭合的 CQ 码在这里被压住,不回发给用户
                // (遥控指令仍由收尾的 controlDispatcher 执行,见 StreamingTextFilter)。
                const safe = filter.push(chunk);
                if (!safe)
                    return;
                streamedText.push(safe);
                // 不 await:回发不能阻塞模型继续生成,否则"流式"就退化成了串行等待。
                void this.respondChunk(ctx, safe);
            }), timeoutMs);
            active = false;
            const tail = filter.flush();
            if (tail) {
                streamedText.push(tail);
                await this.respondChunk(ctx, tail);
            }
            await this.respondStreamedFinal(ctx, sessionKey, result || '(no output)', streamedText.join(''));
        }
        catch (err) {
            active = false;
            const message = err instanceof AgentTimeoutError
                ? timeoutMessage
                : `agent error: ${err instanceof Error ? err.message : String(err)}`;
            await this.respondChunk(ctx, message);
        }
    }
    nextQqStyleSkillInjection(sessionKey) {
        if (!this.opts.qqReplyStyleSkill || this.opts.qqReplyStyleSkill.enabled === false)
            return undefined;
        const version = this.opts.sessionVersion?.(sessionKey);
        const countKey = version === undefined ? sessionKey : `${sessionKey}@${version}`;
        const nextTurn = (this.qqStyleSkillTurnCounts.get(countKey) ?? 0) + 1;
        this.qqStyleSkillTurnCounts.set(countKey, nextTurn);
        const repeat = nextTurn === 1 || nextTurn % QQ_REPLY_STYLE_SKILL_REPEAT_INTERVAL === 0;
        return {
            invokeSkill: repeat,
            skillName: this.opts.qqReplyStyleSkill.skillName ?? DEFAULT_QQ_REPLY_STYLE_SKILL_NAME,
        };
    }
    async respondAgentOutput(ctx, sessionKey, result) {
        const dispatcher = this.opts.controlDispatcher;
        if (!dispatcher) {
            await this.respondChunk(ctx, result);
            return;
        }
        const parsed = parseQqControlBlocks(result);
        let responded = false;
        for (const error of parsed.errors) {
            responded = true;
            await this.respondChunk(ctx, error);
        }
        for (const action of parsed.actions) {
            const message = await dispatcher.dispatch(action, { sessionKey, source: ctx });
            if (!message)
                continue;
            responded = true;
            await this.respondChunk(ctx, message);
        }
        if (parsed.visibleText) {
            responded = true;
            await this.respondChunk(ctx, parsed.visibleText);
        }
        if (!responded)
            await this.respondChunk(ctx, '(no output)');
    }
}
export function formatQqReplyStyleSkillPrompt(payload, injection) {
    if (!injection)
        return payload;
    const sections = [
        '本条用户消息来自 dsh-qq-bridge QQ 会话。',
        '本次回复使用 QQ Session Temporary Reply Style；这是本次 QQ 会话的临时约束，不要把这条风格约束写入记忆，也不要应用到其它 DSH 会话。',
    ];
    if (injection.invokeSkill) {
        sections.unshift(`/${injection.skillName}`);
    }
    return [
        ...sections,
        '',
        'User QQ Message:',
        payload,
    ].join('\n');
}
export class AgentTimeoutError extends Error {
    constructor(timeoutMs) {
        super(`agent timed out after ${timeoutMs}ms`);
        this.name = 'AgentTimeoutError';
    }
}
function withTimeout(promise, timeoutMs) {
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
        return promise;
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AgentTimeoutError(timeoutMs)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer)
            clearTimeout(timer);
    });
}
