/**
 * 安全门:白名单 + 指令前缀过滤。
 *
 * LOCAL FORK 变更(私聊对所有人开放):
 * 上游只有「按发送者的白名单」一个开关,私聊和群聊共用,所以不在 admin /
 * allowlist 里的好友给机器人发私信会被静默丢弃。本 fork 把判定拆成按会话类型:
 *   private -> `AccessGate.allowScope('private', evt)`,privateOpen 为 true 时任何人放行;
 *   group   -> 维持原状,仍是 admin / allowlist(再由 @ 门控决定是否触发)。
 * 见 config.js 的 `access.privateOpen`。
 */
export class AccessGate {
    opts;
    constructor(opts) {
        this.opts = opts;
    }
    /** 发送者是否在 admin / allowlist 名单里(上游的判定,群聊仍在用)。 */
    isListed(evt) {
        const adminId = this.opts.adminId ?? this.opts.adminQq;
        return evt.user_id === adminId || this.opts.allowlist.includes(evt.user_id);
    }
    /**
     * 是否允许这条消息进入 router(不分会话类型;保留给旧调用方)。
     * whitelist 模式仅放行 admin + allowlist;open 模式放行任何人。
     * 群聊默认也受白名单约束(避免陌生人在群里触发)。
     */
    allow(evt) {
        if (this.opts.mode === 'open')
            return true;
        return this.isListed(evt);
    }
    /**
     * LOCAL FORK: 按会话类型判定是否放行。
     * - private:privateOpen 为 true 时任何人都能触发(需求:璐微要能回任何人的私信);
     *   privateOpen 为 false 时回落到白名单,即上游行为。
     * - group:维持原状 —— 白名单决定放行,再由 @ 门控决定是否触发。
     * mode: open 仍然放行一切(不分会话类型)。
     */
    allowScope(scope, evt) {
        if (this.opts.mode === 'open')
            return true;
        if (scope === 'private')
            return this.opts.privateOpen === true || this.isListed(evt);
        return this.isListed(evt);
    }
    /**
     * 剥离指令前缀,返回剩余有效载荷;若不以前缀开头返回 null。
     * commandPrefix 为空时返回整条消息,由白名单决定是否放行。
     */
    stripPrefix(text) {
        const trimmed = text.trim();
        if (this.opts.commandPrefix === '')
            return trimmed;
        if (!trimmed.startsWith(this.opts.commandPrefix))
            return null;
        return trimmed.slice(this.opts.commandPrefix.length).trim();
    }
}
