/**
 * C 骨架:消息分发器。注册 handler,按前缀 + 匹配路由。
 *
 * LOCAL FORK ADDITION: an optional group @-mention gate. Upstream only filters
 * by sender, so every message from an allowlisted member triggered the agent in
 * any group. When `groupMentionGate` is true (default) a group message must
 * address the bot, and the mention is stripped before the agent sees the text.
 * See ./at-gate.js.
 *
 * LOCAL FORK ADDITION 2: the sender whitelist is now scope-aware. Private
 * messages are answered for ANYONE (`access.privateOpen`, default true, see
 * ./security.js `allowScope`); group messages keep the upstream whitelist and
 * then the @-mention gate. Nothing else about group triggering changed.
 */
import { createMentionGate } from './at-gate.js';
import { parseReplyId, stripReplyMarkers, composePayloadWithQuote } from './reply-context.js';
export class MessageRouter {
    gate;
    outbound;
    pendingReply;
    handlers = new Map();
    /** Bot's own QQ; enables the @-mention gate. Set via setMentionGate(). */
    botQq;
    /** Group messages must address the bot when true. */
    groupMentionGate = false;
    /** Stateful gate: remembers a bare `@bot` so the next message may follow it. */
    mentionGate;
    /** Fetches a quoted message so its content can be folded into the payload. */
    replyResolver;
    constructor(gate, outbound, pendingReply) {
        this.gate = gate;
        this.outbound = outbound;
        this.pendingReply = pendingReply;
    }
    /**
     * Install the quoted-message resolver. Upstream forwards only the user's own
     * text, so quoting an image produced a dangling `[CQ:reply,id=…]` the model
     * could not act on. See ./reply-context.js.
     */
    setReplyResolver(resolver) {
        this.replyResolver = resolver;
    }
    /**
     * Turn an accepted raw payload into what the agent should read: remove the
     * reply marker and, when the user actually wrote something, prepend the
     * quoted content. A quote with no accompanying words is left alone — there
     * is no question to attach context to, so it costs no lookup.
     */
    async preparePayload(raw, replyId) {
        const words = stripReplyMarkers(raw);
        if (process.env.DSH_QQ_BRIDGE_DEBUG === '1' || process.env.DSH_QQ_BRIDGE_DEBUG === 'true') {
            console.log(`[dsh-qq-bridge:route] raw=${JSON.stringify(raw)} replyId=${replyId ?? '-'} words=${JSON.stringify(words)}`);
        }
        // Resolve whenever something is quoted, even with no words of the user's
        // own: quoting an image and @-ing the bot IS the request — the picture is
        // the question. (An earlier version bailed out on empty `words` and so
        // silently ignored exactly that case.)
        if (replyId === undefined)
            return words;
        const imageUrls = [];
        try {
            const res = await this.replyResolver?.resolve(raw);
            if (process.env.DSH_QQ_BRIDGE_DEBUG === '1' || process.env.DSH_QQ_BRIDGE_DEBUG === 'true') {
                console.log(`[dsh-qq-bridge:route] resolved=${res ? `text=${JSON.stringify(res.quoted.text).slice(0, 60)} images=${res.quoted.images.length}` : 'none'}`);
            }
            if (res?.quoted) {
                const composed = composePayloadWithQuote(words, res.quoted);
                for (const img of res.quoted.images ?? [])
                    imageUrls.push(img.url);
                return { text: composed, imageUrls };
            }
        }
        catch (err) {
            console.warn(`[dsh-qq-bridge] reply resolution failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        return words;
    }
    /**
     * Enable the group @-mention gate. Called by the plugin right after
     * construction, so the constructor stays compatible with upstream.
     * @param botQq the logged-in QQ number
     * @param enabled whether group messages must mention the bot
     * @param options.ttlMs how long a bare mention opens the follow-up window
     */
    setMentionGate(botQq, enabled, options = {}) {
        this.botQq = botQq;
        this.groupMentionGate = enabled === true && Number(botQq) > 0;
        this.mentionGate = this.groupMentionGate
            ? createMentionGate({ ttlMs: options.ttlMs, aliases: options.aliases })
            : undefined;
    }
    register(handler) {
        this.handlers.set(handler.name, handler);
        return () => this.handlers.delete(handler.name);
    }
    /**
     * 处理一条入站消息:
     * 1. 门控过滤(私聊:任何人均可;群聊:白名单)
     * 2. 群聊 @ 门控(本 fork 新增)
     * 3. 前缀剥离
     * 4. 按注册顺序匹配 handler。
     * 返回是否被消费(被 router 处理且至少一个 handler 匹配)。
     */
    async route(evt) {
        const scope = evt.message_type === 'private' ? 'private' : 'group';
        // LOCAL FORK: 门控按会话类型分开判定 —— 私聊默认对所有人开放(需求:
        // 璐微要能回任何人的私信),群聊维持白名单 + @ 门控。老版本 gate 没有
        // allowScope 时回落到 allow(),行为与上游一致。
        const allowed = typeof this.gate.allowScope === 'function'
            ? this.gate.allowScope(scope, evt)
            : this.gate.allow(evt);
        if (!allowed)
            return false;
        let rawMessage = evt.raw_message;
        if (scope === 'group' && this.groupMentionGate) {
            const decision = this.mentionGate?.decide(evt, this.botQq) ?? { action: 'drop', reason: 'gate-missing' };
            if (decision.action !== 'pass')
                return false;
            rawMessage = decision.payload;
        }
        const stripped = this.gate.stripPrefix(rawMessage);
        if (stripped === null)
            return false;
        // Fold in the quoted message when the user quoted something. This is
        // async (one get_msg round trip) and runs only on a reply payload.
        let payload = stripped;
        try {
            const prepared = await this.preparePayload(stripped, parseReplyId(stripped));
            payload = typeof prepared === 'string' ? prepared : prepared.text;
        }
        catch (err) {
            console.warn(`[dsh-qq-bridge] payload preparation failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (payload === '')
            return false;
        const targetId = scope === 'private' ? evt.user_id : evt.group_id;
        // LOCAL FORK: 群临时会话(NapCat 送上来的形状是 message_type=private、
        // sub_type=group、并带 group_id)。给非好友回私信时必须回带来源群号,
        // 否则 NapCat 会拒投。普通好友私聊没有这个字段,行为不变。
        const originGroupId = scope === 'private' && (evt.sub_type === 'group' || evt.sub_type === 'temp')
            ? evt.group_id
            : undefined;
        const respond = async (text) => {
            try {
                await this.outbound(scope, targetId, text, evt.reply_target, originGroupId);
            }
            catch (err) {
                console.warn(`[dsh-qq-bridge] failed to send ${scope} message to ${targetId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        };
        // LOCAL FORK: image-aware progress ping. A vision turn measured 50s
        // while plain text turns took 2-4s, and nothing is sent during that
        // gap (streamReasoning is off). Flag the picture so the agent handler
        // can say "got the image" before the long silence starts.
        const hasImage = Array.isArray(evt.message)
            ? evt.message.some((seg) => seg?.type === 'image')
            : /\[CQ:image[,\]]/.test(String(evt.raw_message ?? ''));
        const ctx = {
            userId: evt.user_id,
            scope,
            groupId: evt.group_id,
            payload,
            hasImage,
            respond,
        };
        if (await this.pendingReply?.handle(ctx))
            return true;
        let consumed = false;
        for (const handler of this.handlers.values()) {
            if (handler.test(payload)) {
                consumed = true;
                await handler.run(ctx);
                if (!handler.continueAfterRun)
                    return true;
            }
        }
        return consumed;
    }
}
