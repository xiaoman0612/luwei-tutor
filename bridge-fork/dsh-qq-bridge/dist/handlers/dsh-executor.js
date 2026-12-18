import { resolveConfiguredModels, } from './model-control.js';
import path from 'node:path';
import { existsSync } from 'node:fs';
/**
 * 提取 session surface 中最后一条 assistant 消息的纯文本。
 *
 * 兼容两种事件形状:
 * - **DSH 真实形状**: `{ type, seq, data: { message: { content: [...] } }, ... }`
 *   (assistant 消息体挂在 `data.message.content`)。
 * - 简易形状(用于本地测试): `{ type: 'assistant/message', content: [...] }`。
 */
export function extractLastAssistantText(events) {
    for (let i = events.length - 1; i >= 0; i--) {
        const evt = events[i];
        if (!evt || evt.type !== 'assistant/message')
            continue;
        const blocks = evt.data?.message?.content ?? evt.content;
        if (!Array.isArray(blocks))
            continue;
        const text = blocks
            .filter((b) => {
            const blk = b;
            return !!blk && blk.type === 'text' && typeof blk.text === 'string';
        })
            .map((b) => b.text)
            .join('\n');
        if (text)
            return text;
    }
    return null;
}
/**
 * DSH 工具调用没有被运行时识别时,模型可能把 DSML 协议文本当普通 text 输出。
 * 这类内容不是有效回复,也不应透传给 QQ 用户。
 */
/**
 * 把回复里的 [CQ:image,file=...] 规范化成 NapCat 真正读得到的**本地绝对路径**。
 *
 * 2026-10-12 08:42 的真实故障(必须记住):模型发出
 *   [CQ:image,file=file:///D:/ds workpart/qq-images/y_xsin1x.png]
 * 旧实现只剥掉 `file://`,剩下 `/D:/ds workpart/...` 以斜杠开头,被 `path.isAbsolute`
 * 判成"已经是绝对路径"原样放行 → NapCat 打开 `/D:/...` 失败,**图片静默丢失**
 * (文字照常送达,所以表面上只是"图没来")。教训:不要用"看起来像绝对路径"来决定
 * 放行,要做确定性转换。
 *
 * 现在的规则:
 *   - file:// URI → 真实文件系统路径(Windows 盘符 / POSIX / UNC 都认)
 *   - %20 之类百分号转义 → 解码(cwd 里带空格:<workspace>)
 *   - 历史 bug 留下的 `/D:/...` → 修回 `D:/...`
 *   - 相对路径 → 按 agent 的 cwd 解析
 *   - http(s):// 与 base64:// → 原样保留(NapCat 自己下载/解码)
 *   - 带 url= 的码是 NapCat 自己的入站图片码(转发入站图时会出现),一律原样保留
 *   - 落地后 Windows 路径统一用正斜杠(已实测 NapCat 可读;反斜杠要穿过多层 JSON)
 *   - 文件不存在时不再静默:先按文件名在 cwd / qq-images 里找回;仍找不到就在回复里
 *     留一条可见的失败说明(可用 onMissingImage: 'note' | 'keep' | 'strip' 调整)
 */
const CQ_IMAGE_CODE = /\[CQ:image,([^\]]*)\]/g;
/** 相对路径的兜底找回目录:preset 的 image-fetch 默认把图落在 <cwd>/qq-images。 */
const IMAGE_DIR_FALLBACKS = ['qq-images'];
/** NapCat 缓存文件名的形态(十六进制哈希 + 扩展名),例如 A4E1DE70…493C.png。 */
const NAPCAT_CACHE_NAME = /^[0-9a-f]{16,}\.[a-z0-9]{2,5}$/i;
function decodePercent(value) {
    if (!value.includes('%'))
        return value;
    try {
        return decodeURIComponent(value);
    }
    catch {
        return value;
    }
}
function toPosixPath(value) {
    return value.replace(/\\/g, '/');
}
function looksLikeWindowsPath(value) {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.includes('\\');
}
function isAbsoluteAnyPlatform(value) {
    // Windows 盘符 / UNC / POSIX 绝对路径都算绝对 —— 判定不能依赖当前 host 平台,
    // 否则同一份 dist 在 Windows 上会和 Linux 上给出不同答案。
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/');
}
function basenameAnyPlatform(value) {
    const parts = value.split(/[\\/]/);
    return parts[parts.length - 1] ?? value;
}
/**
 * file:// URI → 本地路径。刻意不用 node:url 的 fileURLToPath:它按**当前 host 平台**
 * 解释,而这里要按路径自身的形态解释(file:///D:/x 与 file:///home/x 都可能出现)。
 */
export function fileUrlToLocalPath(value) {
    let rest = value.replace(/^file:\/\//i, '');
    rest = decodePercent(rest);
    // 去掉 fragment;查询串对本地文件没有意义,一并去掉
    rest = rest.replace(/[?#].*$/, '');
    if (/^localhost\//i.test(rest))
        rest = rest.slice('localhost'.length);
    if (rest.startsWith('/')) {
        // file:///D:/x → /D:/x ;file:///home/u/x → /home/u/x ;file:////srv/share → //srv/share
        if (/^\/[A-Za-z]:[\\/]/.test(rest))
            return rest.slice(1);
        return rest;
    }
    // file://server/share/x → //server/share/x (UNC)
    const unc = rest.match(/^([^/\\]+)([/\\].*)$/);
    return unc ? `//${unc[1]}${unc[2]}` : rest;
}
/**
 * 归一化单个 file= 值。
 * @returns {{ ok: true, file: string, remote?: boolean } | { ok: false, reason: string, file: string }}
 */
export function normalizeCqImageFile(raw, cwd, opts = {}) {
    const exists = opts.exists ?? existsSync;
    const value = String(raw ?? '').trim();
    if (!value)
        return { ok: false, reason: 'empty file= value', file: '' };
    // NapCat 自己会下载/解码这两种;不要当成本地路径
    if (/^(https?|base64):\/\//i.test(value))
        return { ok: true, file: value, remote: true };
    let local = /^file:\/\//i.test(value) ? fileUrlToLocalPath(value) : decodePercent(value);
    local = local.replace(/^\/([A-Za-z]:[\\/])/, '$1'); // /D:/x → D:/x(旧 bug 的产物)
    const base = cwd && String(cwd).trim() ? String(cwd) : process.cwd();
    const absolute = isAbsoluteAnyPlatform(local);
    const resolved = absolute ? local : path.resolve(base, local);
    const normalized = looksLikeWindowsPath(resolved) ? toPosixPath(resolved) : resolved;
    if (exists(normalized))
        return { ok: true, file: normalized };
    // 兜底:模型常只写文件名,或用错了目录 —— 按文件名在常见落点找一遍
    const name = basenameAnyPlatform(normalized);
    const candidates = [path.join(base, name), ...IMAGE_DIR_FALLBACKS.map((dir) => path.join(base, dir, name))];
    for (const candidate of candidates) {
        const posix = looksLikeWindowsPath(candidate) ? toPosixPath(candidate) : candidate;
        if (exists(posix))
            return { ok: true, file: posix };
    }
    // NapCat 自己的缓存引用(32 位十六进制文件名,没有目录)不是本地路径:交给 NapCat 去解,
    // 不要替换成"找不到文件",否则会把一张本来发得出去的图变成一条失败说明。
    if (!/[\\/]/.test(local) && NAPCAT_CACHE_NAME.test(name))
        return { ok: true, file: value, remote: true };
    return { ok: false, reason: `local file not found: ${normalized}`, file: normalized };
}
/** 图片发不出去时,在回复里留下一条学生看得见、也知道该怎么办的说明。 */
export function missingImageNote(raw) {
    const name = basenameAnyPlatform(String(raw ?? '').trim()) || '(未知路径)';
    return `（图片发送失败:找不到本地文件 ${name},说一声我重新生成）`;
}
/**
 * 把回复里所有 [CQ:image,file=...] 的本地路径确定性归一化。
 * @param {string} text 回复正文
 * @param {string} [cwd] agent 的工作目录(相对路径的解析基准)
 * @param {{ exists?: (p: string) => boolean, log?: (message: string) => void, onMissingImage?: 'note'|'keep'|'strip' }} [opts]
 */
export function absolutizeCqImages(text, cwd, opts = {}) {
    if (typeof text !== 'string' || !text.includes('[CQ:image'))
        return text;
    const log = opts.log ?? ((message) => console.warn(message));
    const onMissing = opts.onMissingImage ?? 'note';
    return text.replace(CQ_IMAGE_CODE, (whole, params) => {
        const fields = params.split(',');
        const at = fields.findIndex((field) => /^file=/i.test(field));
        if (at < 0)
            return whole;
        const raw = fields[at].slice('file='.length);
        // 空的 file= 说明这不是我们认识的形态,原样放着比乱改安全
        if (!raw.trim())
            return whole;
        // 入站图片码(NapCat 生成的 file=hash.png,url=https://...):原样转发
        if (fields.some((field) => /^url=/i.test(field)))
            return whole;
        const result = normalizeCqImageFile(raw, cwd, opts);
        if (result.remote)
            return whole;
        if (result.ok) {
            if (result.file !== raw.trim())
                log(`[dsh-qq-bridge] CQ 图片路径已规范化: ${raw.trim()} → ${result.file}`);
            fields[at] = `file=${result.file}`;
            return `[CQ:image,${fields.join(',')}]`;
        }
        log(`[dsh-qq-bridge] CQ 图片发不出去:${result.reason}(cwd=${cwd ?? process.cwd()})`);
        if (onMissing === 'keep')
            return whole;
        if (onMissing === 'strip')
            return '';
        return missingImageNote(raw);
    });
}
export function isUnexecutedDsmlToolCall(text) {
    return text.includes('<｜｜DSML｜｜tool_calls>')
        || text.includes('<||DSML||tool_calls>')
        || /<tool_calls>\s*(?:<tool_calls>\s*)?<invoke\s+name=/i.test(text);
}
/**
 * A 内置 handler 的 DSH 实现 —— 多轮上下文版本。
 *
 * - 每个 QQ sessionKey 持有一个常驻 live agent:首次创建、之后复用 → 保留多轮上下文。
 * - 同一 sessionKey 的并发消息串行排队,避免并发驱动同一会话。
 * - disposeAll() 在插件 teardown 时释放全部 live agent。
 * - disposeSession() 可主动丢弃某个会话(如错误恢复、会话上限)。
 */
export class DshAgentExecutor {
    dsh;
    opts;
    agents = new Map();
    sessions = new Map(); // sessionKey -> sessionId
    sessionCwds = new Map();
    sessionVersions = new Map();
    sessionSelections = new Map();
    selectionRefs = new Map();
    queues = new Map();
    /**
     * 本 executor 实例(即一次插件挂载/一次 host boot)唯一的后缀。
     * 避免跨 host 重启复用固定 sessionId 时,与磁盘上残留的旧会话发生 id collision。
     * 同一 boot 内多轮上下文仍通过 sessionKey→sessionId 映射保持。
     */
    bootSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    constructor(dsh, opts = {}) {
        this.dsh = dsh;
        this.opts = opts;
    }
    async run(sessionKey, payload, onChunk) {
        return await this.enqueue(sessionKey, () => this.runNow(sessionKey, payload, onChunk));
    }
    async runNow(sessionKey, payload, onChunk) {
        const { agent, sessionId } = await this.getOrCreateSessionAgent(sessionKey);
        // LOCAL FORK: 流式分段也必须走图片路径规范化。
        // 非流式路线在整轮结束后对完整文本调 absolutizeCqImages(见本方法末尾),而流式分段
        // 是"边生成边回发"的,绕过了那一步 —— 相对路径的 [CQ:image,file=...] 会静默发不出去
        // (与 2026-10-12 08:42「文字到了、图没到」是同一类失败)。
        // 调用方(agent.js 的流式过滤)保证交出来的每一段 CQ 码都是闭合的。
        const sink = onChunk
            ? (chunk, kind) => onChunk(kind === 'text' ? absolutizeCqImages(chunk, this.getCwd(sessionKey)) : chunk, kind)
            : undefined;
        const beforeEvents = await this.readEvents(agent, sessionId).catch(() => []);
        const beforeCount = beforeEvents.length;
        const beforeText = extractLastAssistantText(beforeEvents);
        await this.dsh.deliver(agent, payload, sink);
        let events = await this.readEvents(agent, sessionId);
        let text = extractLastAssistantText(events);
        // 空转自愈(LOCAL FORK):DSH 侧某些状态下 live agent 会静默丢弃新的 followup
        // ——消息被 ack,但整轮不产生任何事件,于是下面的 extractLastAssistantText
        // 会把**上一条** assistant 文本原样当成回复发出去(表现为「每次回复都一样」)。
        // 检测到这种空转就丢弃该 live agent、换一个新会话重试一次,仍失败则明确报错。
        if (text !== null && text === beforeText && events.length <= beforeCount) {
            console.warn('[dsh-qq-bridge] turn produced no new events (stale reply detected); resetting the session agent and retrying once');
            this.sessionVersions.set(sessionKey, this.getSessionVersion(sessionKey) + 1);
            const stale = this.agents.get(sessionKey);
            if (stale) {
                this.agents.delete(sessionKey);
                try {
                    await stale.dispose();
                }
                catch { /* noop */ }
            }
            this.sessions.delete(sessionKey);
            const retry = await this.getOrCreateSessionAgent(sessionKey);
            await this.dsh.deliver(retry.agent, payload, sink);
            events = await this.readEvents(retry.agent, retry.sessionId);
            text = extractLastAssistantText(events);
            if (text === null) {
                return '（我这边的会话卡住了，已自动重置。请把刚才的内容再发一次 🙏）';
            }
        }
        // 本地图片路径规范化(file:// / 相对路径 / 找不到文件都在这里被确定性地处理)。
        // 基准目录用**本会话的 cwd**,不是全局默认值:用户可能用 /dir 切过工作区。
        text = absolutizeCqImages(text, this.getCwd(sessionKey));
        if (text !== null && isUnexecutedDsmlToolCall(text)) {
            return [
                'agent 生成了一个未被 DSH 执行的工具调用,已拦截原始协议文本。',
                '这通常是当前模型/工具调用模式不匹配导致的。请换用支持 native tool calling 的模型,或调整 DSH_TOOLS_MODE 后重试。',
            ].join('\n');
        }
        if (text === null) {
            // 调试图:提取不到文本时无条件落盘(写到 workspace 内,host 与开发侧都能访问)。
            try {
                const fs = await import('node:fs');
                const dir = '/home/student/luwei-workspace';
                fs.writeFileSync(`${dir}/.debug-surface.json`, JSON.stringify(events, null, 2));
                try {
                    const persisted = await this.dsh.readSurface(sessionId);
                    fs.writeFileSync(`${dir}/.debug-persisted.json`, JSON.stringify(persisted, null, 2));
                }
                catch { /* noop */ }
            }
            catch { /* noop */ }
        }
        return text ?? '(agent produced no text)';
    }
    async runPermissionCommand(sessionKey, preset) {
        return await this.enqueue(sessionKey, async () => {
            if (!this.opts.executeCommand)
                return '当前 host 不支持权限切换。';
            const { agent } = await this.getOrCreateSessionAgent(sessionKey);
            const line = preset?.trim() ? `/permission ${preset.trim()}` : '/permission';
            const text = await this.opts.executeCommand(agent._commandAgent ?? agent, line);
            return text ?? '当前 host 不支持权限切换。';
        });
    }
    /** 优先读 live agent 的实时会话日志,缺省则退回持久化 surface。 */
    async readEvents(agent, sessionId) {
        if (typeof agent.readSurface === 'function') {
            const live = await agent.readSurface();
            if (live && live.length)
                return live;
        }
        return this.dsh.readSurface(sessionId);
    }
    /** 主动丢弃某个会话的 live agent。 */
    async disposeSession(sessionKey) {
        const agent = this.agents.get(sessionKey);
        if (agent) {
            this.agents.delete(sessionKey);
            await agent.dispose();
        }
        this.sessions.delete(sessionKey);
        this.queues.delete(sessionKey);
    }
    async startNewSession(sessionKey) {
        this.sessionVersions.set(sessionKey, this.getSessionVersion(sessionKey) + 1);
        await this.disposeSession(sessionKey);
    }
    getSessionVersion(sessionKey) {
        return this.sessionVersions.get(sessionKey) ?? 0;
    }
    getModelSelection(sessionKey) {
        return this.selectionRef(sessionKey).current;
    }
    async selectModel(sessionKey, model) {
        const current = this.getModelSelection(sessionKey);
        const selected = await this.resolveSelection({
            provider: current.provider,
            model,
        });
        this.setSelection(sessionKey, selected);
        return selected;
    }
    async selectReasoningEffort(sessionKey, effort) {
        const current = this.getModelSelection(sessionKey);
        const selected = await this.resolveSelection({
            provider: current.provider,
            model: current.model,
            reasoningEffort: effort,
        });
        this.setSelection(sessionKey, selected);
        return selected;
    }
    async listModels(sessionKey) {
        const provider = this.getModelSelection(sessionKey).provider;
        if (this.opts.listModels) {
            const models = await this.opts.listModels(provider);
            if (models.length > 0)
                return models;
        }
        return resolveConfiguredModels(this.opts.defaultModel ?? 'deepseek-v4-flash', this.opts.models)
            .map(id => ({ provider, id, name: id }));
    }
    /** 切换某个 QQ 来源的工作目录;下一轮会创建新的 DSH session。 */
    async setCwd(sessionKey, cwd) {
        this.sessionCwds.set(sessionKey, cwd);
        await this.startNewSession(sessionKey);
    }
    /** 当前 QQ 来源的工作目录;未切换时返回配置默认目录或 host cwd。 */
    getCwd(sessionKey) {
        return this.sessionCwds.get(sessionKey) ?? this.opts.defaultCwd ?? process.cwd();
    }
    /** 释放全部 live agent(插件 teardown 时调用)。 */
    async disposeAll() {
        const agents = [...this.agents.values()];
        this.agents.clear();
        this.sessions.clear();
        this.sessionCwds.clear();
        this.sessionVersions.clear();
        this.sessionSelections.clear();
        this.selectionRefs.clear();
        this.queues.clear();
        await Promise.all(agents.map((a) => a.dispose()));
    }
    get liveSessionCount() {
        return this.agents.size;
    }
    async enqueue(sessionKey, task) {
        const prev = this.queues.get(sessionKey) ?? Promise.resolve();
        const next = prev.then(task);
        // 吞掉队列尾部错误,避免串行链断掉后续消息
        this.queues.set(sessionKey, next.then(() => undefined, () => undefined));
        return await next;
    }
    async getOrCreateSessionAgent(sessionKey) {
        const sessionIdExists = this.sessions.get(sessionKey);
        const sessionId = sessionIdExists ?? this.createSessionId(sessionKey);
        this.sessions.set(sessionKey, sessionId);
        let agent = this.agents.get(sessionKey);
        if (!agent) {
            agent = await this.dsh.getOrCreate({
                sessionKey,
                sessionId,
                cwd: this.sessionCwds.get(sessionKey) ?? this.opts.defaultCwd,
                modelSelection: this.selectionRef(sessionKey),
            });
            this.agents.set(sessionKey, agent);
        }
        return { agent, sessionId };
    }
    createSessionId(sessionKey) {
        const version = this.sessionVersions.get(sessionKey) ?? 0;
        return `qq-${hashKey(sessionKey)}-${this.bootSuffix}-${version}`;
    }
    selectionRef(sessionKey) {
        const existing = this.selectionRefs.get(sessionKey);
        if (existing)
            return existing;
        const ref = {
            current: this.sessionSelections.get(sessionKey) ?? this.defaultSelection(),
        };
        this.selectionRefs.set(sessionKey, ref);
        return ref;
    }
    setSelection(sessionKey, selection) {
        this.sessionSelections.set(sessionKey, selection);
        this.selectionRef(sessionKey).current = selection;
    }
    async resolveSelection(selection) {
        if (this.opts.resolveModelSelection)
            return await this.opts.resolveModelSelection(selection);
        return selection;
    }
    defaultSelection() {
        const selection = {
            provider: this.opts.defaultProvider ?? 'deepseek-official',
            model: this.opts.defaultModel ?? 'deepseek-v4-flash',
        };
        // LOCAL FORK: 未显式配置推理等级时**不要**塞一个值进来 —— DSH 自己会取默认(high),
        // 显式传 undefined 会被 plugin.js 的 spread 判成"没设置",两边语义一致。
        // 配置了就让每一轮都带上它(QQ `/reasoning <level>` 仍可覆盖单个会话)。
        if (this.opts.defaultReasoningEffort)
            selection.reasoningEffort = this.opts.defaultReasoningEffort;
        return selection;
    }
}
/** 确定性哈希,把任意 sessionKey 映射到固定长度可用的 session id。 */
export function hashKey(input) {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
}
