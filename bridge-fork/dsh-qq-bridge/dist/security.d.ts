import { MessageTargetId, OnebotMessageEvent, OnebotMessageType } from './onebot/types.js';
export interface AccessOptions {
    /** 拥有者 QQ(NapCat 模式兼容字段)。 */
    adminQq?: number;
    /** 拥有者平台身份:官方机器人模式为 adminOpenId,NapCat 模式可省略并回退 adminQq。 */
    adminId?: MessageTargetId;
    /** 额外允许的 user_id/openid */
    allowlist: MessageTargetId[];
    /** 指令前缀。空字符串表示白名单用户的所有消息都进入 router。 */
    commandPrefix: string;
    /** whitelist: 只允许 admin+allowlist;open: 任何人都能触发(仅测试用) */
    mode: 'whitelist' | 'open';
    /**
     * LOCAL FORK:私聊对所有人开放。true 时任何人给机器人发的私信都会进入
     * router(群聊仍需白名单 + @ 门控)。缺省视为 false,即上游的白名单行为;
     * 插件接线时用 config.js 的 `access.privateOpen`(默认 true)显式传入。
     */
    privateOpen?: boolean;
}
/**
 * 安全门:白名单 + 指令前缀过滤。
 */
export declare class AccessGate {
    private readonly opts;
    constructor(opts: AccessOptions);
    /** 发送者是否在 admin / allowlist 名单里(上游的判定,群聊仍在用)。 */
    isListed(evt: Pick<OnebotMessageEvent, 'user_id'>): boolean;
    /**
     * 是否允许这条消息进入 router(不分会话类型;保留给旧调用方)。
     * whitelist 模式仅放行 admin + allowlist;open 模式放行任何人。
     * 群聊默认也受白名单约束(避免陌生人在群里触发)。
     */
    allow(evt: Pick<OnebotMessageEvent, 'user_id'>): boolean;
    /**
     * LOCAL FORK:按会话类型判定。private 在 `privateOpen` 为 true 时放行任何人,
     * 否则回落到白名单;group 维持上游的白名单判定(之后还有 @ 门控)。
     */
    allowScope(scope: 'private' | 'group', evt: Pick<OnebotMessageEvent, 'user_id'>): boolean;
    /**
     * 剥离指令前缀,返回剩余有效载荷;若不以前缀开头返回 null。
     * commandPrefix 为空时返回整条消息,由白名单决定是否放行。
     */
    stripPrefix(text: string): string | null;
}
export type { OnebotMessageType };
