#!/usr/bin/env node
// luwei-alert — 璐微掉线主动提醒看门狗（容器侧常驻）
//
// 为什么需要它：2026-10-09 00:48 QQ 被其他设备登录互踢，璐微静默离线 9 小时，
// 全程无人知晓，直到用户自己发现"不回复了"。
//
// ── 可达性边界（务必理解，否则会误判这套告警的能力）────────────────────
//   · 本脚本通过 OneBot(3001) 发消息，而 3001 由 NapCat 提供。
//     → QQ 登录态正常、host 挂了 / 桥不消费：**能告警**（这是最常见的"死了"）
//     → QQ 登录态本身失效（被互踢）：**本脚本也发不出去**，因为整个 HTTP/WS
//       出口就是那个已死的 NapCat。这一层必须靠外部通道（手机 APP/邮件/异地巡检）。
//   所以本脚本解决的是"服务死了没人知道"，不是"QQ 掉线了还能用 QQ 通知你"。
// ──────────────────────────────────────────────────────────────────────
//
// 用法:
//   node luwei-alert.js                 # 常驻监控
//   node luwei-alert.js --probe         # 只探一次并打印状态，不发任何消息
//   node luwei-alert.js --test-alert    # 强制发一条测试告警（验证发信链路）
//   node luwei-alert.js --no-startup-notify
//
// 可覆盖项（测试用）: ALERT_WS_URL / ALERT_TARGET / ALERT_STATE / ALERT_LOG
//                    ALERT_INTERVAL_MS / ALERT_COOLDOWN_H / ALERT_HEARTBEAT_H

import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// ── 配置 ───────────────────────────────────────────────────────────────
const WS_URL   = process.env.ALERT_WS_URL   || 'ws://127.0.0.1:3001';
// 发信用的端点。生产环境与探测端点相同（都是 NapCat 的 3001）；
// 拆出来是为了演练时能"探测打到假服务端、发信仍走真实通道"。
const SEND_WS_URL = process.env.ALERT_SEND_WS_URL || WS_URL;
const TOKEN    = process.env.ALERT_TOKEN    || '<ADMIN_QQ>';
const TARGET   = process.env.ALERT_TARGET   || '<ADMIN_QQ>';
const HOST_LOG = process.env.ALERT_HOST_LOG || '/home/student/.dsh/qqbot-host.log';
// 被监控的 tmux 会话名。可覆盖是为了能在不碰真实 host 的前提下演练 host-down 分支。
const HOST_SESSION = process.env.ALERT_HOST_SESSION || 'dsh';
const RUN_DIR  = process.env.ALERT_STATE    || '/home/student/.dsh/luwei-alert';
const LOG_FILE = process.env.ALERT_LOG      || `${RUN_DIR}/alert.log`;
const STATE_FILE = `${RUN_DIR}/state.json`;
const INTERVAL_MS   = Number(process.env.ALERT_INTERVAL_MS   || 60_000);
// 对已死端点的补发最小重试间隔：避免每 60 秒都去撞一次墙。
const FLUSH_MIN_INTERVAL_MS = Number(process.env.ALERT_FLUSH_MIN_MS || 15 * 60_000);
// 入站静默多久算"哑巴故障"。默认 45 分钟：既不会因群里暂时没人说话而误报，
// 也不至于像 2026-10-09 那次一样静默 20 分钟才被发现（当时还是用户自己报的）。
const INBOUND_SILENT_MIN = Number(process.env.ALERT_INBOUND_SILENT_MIN || 45);
// 单条积压告警最多重试几次。超过就放弃 —— 目的是防止"无限重试"在日志里
// 制造假的"发送"行，让人误判链路在反复恢复。
const MAX_SEND_ATTEMPTS = Number(process.env.ALERT_MAX_SEND_ATTEMPTS || 3);
const COOLDOWN_H    = Number(process.env.ALERT_COOLDOWN_H    || 6);
const HEARTBEAT_H   = Number(process.env.ALERT_HEARTBEAT_H   || 6);

const QR_PATH = process.env.ALERT_QR_PATH ||
  '/home/student/Napcat/opt/QQ/resources/app/app_launcher/napcat/cache/qrcode.png';

const WS_CANDIDATES = [
  '/home/student/Napcat/opt/QQ/resources/app/app_launcher/napcat/node_modules/ws',
  '/home/student/.dsh/profiles/qqbot/node_modules/ws',
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/ws',
  'ws',
];
const WebSocket = (() => {
  for (const p of WS_CANDIDATES) {
    try { return require(p).WebSocket ?? require(p); } catch { /* next */ }
  }
  throw new Error('找不到 ws 模块');
})();

const argv = new Set(process.argv.slice(2));

// ── 工具 ───────────────────────────────────────────────────────────────
function log(msg) {
  const line = `${stamp()} ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch { /* 日志失败不影响主流程 */ }
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function writeState(o) {
  try {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(o, null, 2));
  } catch (e) { log(`写状态失败: ${e.message}`); }
}
function tmuxSession(name) {
  try {
    execSync(`tmux has-session -t ${name} 2>/dev/null`);
    return true;
  } catch { return false; }
}

// ── OneBot 通信 ────────────────────────────────────────────────────────
function onebotRpc(action, params, timeoutMs = 8000, urlOverride) {
  return new Promise((resolve) => {
    let ws;
    const base = urlOverride || WS_URL;
    const url = `${base}/?access_token=${TOKEN}`;
    const done = (result) => {
      try { ws?.close(); } catch { /* noop */ }
      resolve(result);
    };
    try {
      ws = new WebSocket(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
    } catch (e) {
      return resolve({ ok: false, error: `构造失败: ${e.message}` });
    }
    const echo = `alert_${Date.now()}`;
    const timer = setTimeout(() => done({ ok: false, error: '超时' }), timeoutMs);
    ws.on('open', () => {
      ws.send(JSON.stringify({ action, params, echo }));
    });
    ws.on('message', (d) => {
      let j;
      try { j = JSON.parse(String(d)); } catch { return; }
      if (j.echo !== echo) return;
      clearTimeout(timer);
      // 判"成功"不能只看 retcode：实测 NapCat 发私聊成功时也可能返回
      // retcode=1200（并伴随一条 EventChecker 噪音），但 data.message_id 有值。
      // 反之真正的失败是 retcode=0 但 message_id 为 null。
      const hasMsgId = j?.data && j.data.message_id != null;
      const failed = String(j.status) === 'failed';
      done({ ok: !failed && (hasMsgId || j.retcode === 0), hasMsgId, raw: j });
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, error: e.message });
    });
  });
}

async function probeQq() {
  const r = await onebotRpc('get_login_info', {});
  if (!r.ok) return { up: false, error: r.error || JSON.stringify(r.raw) };
  const d = r.raw?.data ?? {};
  const uid = String(d.user_id ?? '');
  if (!uid) return { up: false, error: 'get_login_info 无 user_id' };
  return { up: true, userId: uid, nickname: d.nickname };
}

function probeLogAge() {
  try {
    const st = fs.statSync(HOST_LOG);
    return { exists: true, size: st.size, ageMin: (Date.now() - st.mtimeMs) / 60000 };
  } catch {
    return { exists: false, ageMin: Infinity };
  }
}

// ── 入站静默探针（新增，本次故障的教训）──────────────────────────────
// 2026-10-09 15:52–16:12 的真实故障证明：登录态 ok、3001 listening、心跳正常，
// 但 QQNT 的消息通道半死（CLOSE-WAIT + EventChecker "网络连接异常" 1006514），
// 入站消息一条都进不来。旧的三项探针全绿 —— 看门狗谎报"正常"整整 20 分钟。
// 唯一能反映"璐微到底能不能回话"的指标是：host 日志最近有没有被写入。
function probeInboundSilence() {
  try {
    const st = fs.statSync(HOST_LOG);
    return { known: true, silentMin: (Date.now() - st.mtimeMs) / 60000 };
  } catch {
    return { known: false, silentMin: Infinity };
  }
}

// ── 状态判定 ───────────────────────────────────────────────────────────
async function assess() {
  const hostUp = tmuxSession(HOST_SESSION);
  const qq = await probeQq();
  const lg = probeLogAge();
  const inb = probeInboundSilence();
  const silentMin = inb.known ? Math.round(inb.silentMin) : -1;

  let state, reason;
  if (!hostUp)     { state = 'host-down';  reason = 'tmux 会话 dsh 不存在（host 已退出）'; }
  else if (!qq.up) { state = 'qq-down';    reason = `QQ 登录态失效：${qq.error}`; }
  // 关键新增：登录态正常、但长时间零入站 —— 正是"能登录却回不了话"的哑巴故障。
  else if (inb.known && inb.silentMin >= INBOUND_SILENT_MIN) {
    state = 'inbound-dead';
    reason = `登录态正常，但 host 日志已 ${silentMin} 分钟没有新入站` +
             `（阈值 ${INBOUND_SILENT_MIN} 分钟）—— 疑似 QQNT 消息通道半死，` +
             `需要重启 NapCat（bash /home/student/show-qr.sh）`;
  }
  else             { state = 'healthy';    reason = `QQ=${qq.nickname}(${qq.userId}) host=running 入站静默=${silentMin}min`; }

  return { at: stamp(), ts: Date.now(), state, reason, hostUp, qq,
           logAgeMin: Math.round(lg.ageMin), silentMin };
}

// ── 告警文案与投递 ─────────────────────────────────────────────────────
// 待发队列里的 alertState 记住"原始状态"，用来渲染正文与选择处理动作；
// 延迟送达只体现为标题后缀（a.delayed）。
function composeAlert(a) {
  const suffix = a.delayed ? '（延迟送达）' : '';
  const head = {
    'qq-down':     `🚨 璐微掉线告警：QQ 登录态失效${suffix}`,
    'host-down':   `🚨 璐微掉线告警：DSH host 已退出${suffix}`,
    'inbound-dead':`🚨 璐微告警：登录正常但收不到消息${suffix}`,
    'all-down':    `🚨 璐微掉线告警：整条链路不可用${suffix}`,
    'recovered':   `✅ 璐微已恢复在线${suffix}`,
    'test':        '🔧 璐微告警通道测试',
  }[a.state] || `⚠️ 璐微状态异常（${a.state}）`;

  const lines = [head, '', `时间：${a.at}`, `详情：${a.reason}`, ''];

  // 哑巴故障的处置和掉线完全不同：账号是好的，要重启的是 NapCat。
  if (a.state === 'inbound-dead') {
    lines.push(
      '账号和 host 都是好的，但**入站消息进不来** —— 别人发消息璐微不会回。',
      '',
      '已知原因：QQNT 的消息服务长连接半死（日志里会有',
      '  EventChecker Failed ... "errMsg": "网络连接异常!" (result 1006514)',
      '以及一条 CLOSE-WAIT 的僵尸连接）。登录态、出站、心跳全都正常，',
      '所以只查登录态的监控发现不了它。',
      '',
      '处理（会需要重新扫码，请准备手机）：',
      '  1. bash /home/student/show-qr.sh',
      '  2. 手机 QQ 扫码 + 手机上点确认',
      '  3. 扫完确认手机上那个号已退出登录',
      '',
      '⚠️ 不要用 restart-luwei.sh —— 重启 host 修不了这个，问题在 NapCat 侧。',
    );
  } else if (a.state === 'qq-down') {
    lines.push(
      '原因几乎总是：**这个 QQ 号在别处登录了**（手机 QQ / 电脑 / 另一台 NapCat），',
      '腾讯单点登录把容器里的会话踢掉了。',
      '',
      '处理：',
      '  1. 手机扫码重新登录：bash /home/student/show-qr.sh',
      '  2. 注意：扫完手机 QQ 上要点「确认登录」',
      '  3. 想彻底避免，就别在别处登这个号',
    );
  } else if (a.state === 'host-down') {
    lines.push(
      'QQ 是好的，只是 DSH host 没在跑（跑 turn 的进程死了）。',
      '',
      '处理：',
      '  1. bash /home/student/start-luwei.sh      # 幂等，会拉起缺的部分',
      '  2. 切勿用 restart-luwei.sh（它在 ~/ 下不存在，只有 _research 里那份）',
    );
  } else if (a.state === 'all-down') {
    lines.push(
      '两边都不可用，多半是容器被重建 / 重启过（tmux 活不过重建）。',
      '',
      '处理：',
      '  1. bash /home/student/start-luwei.sh',
      '  2. 它若报"需要扫码"，就 bash /home/student/show-qr.sh',
    );
  } else if (a.state === 'recovered') {
    lines.push('璐微已恢复应答，无需处理。');
  }
  lines.push('', '（本消息由容器内看门狗自动发出，不必回复）');
  return lines.join('\n');
}

// 只给 qq-down 附带二维码：host-down 不是扫码能解决的。
async function pushQrOnAlert() {
  if (!fs.existsSync(QR_PATH)) return;
  const note =
    '📷 上面这张二维码就是当前登录用的，用手机 QQ 扫它即可让璐微恢复。\n' +
    '注意：二维码约 2 分钟过期。若提示已过期，去服务器执行一次：\n' +
    '  bash /home/student/show-qr.sh\n' +
    '（或等看门狗下一次重复告警，它会附上当时最新的一张。）';
  const img = await onebotRpc('send_private_msg', {
    user_id: TARGET,
    message: `[CQ:image,file=${QR_PATH}]\n${note}`,
  }, 15000, SEND_WS_URL);
  log(img.ok ? '登录二维码已随告警推送' : `二维码推送失败(不影响告警): ${img.error || JSON.stringify(img.raw)}`);
}

// 发送失败不再"扔掉了事"—— 登记进待发队列，等传输恢复补发。
// 这是修掉 2026-10-09 11:20 那次真实事故的关键：当时 NapCat 退出导致 3001 消失，
// 告警发不出去，而旧逻辑要等整整 6 小时冷却才重试。
async function sendAlert(a) {
  const r = await onebotRpc('send_private_msg', {
    user_id: TARGET, message: composeAlert(a),
  }, 10000, SEND_WS_URL);

  if (!r.ok) {
    const why = r.error || JSON.stringify(r.raw);
    if (a.state !== 'test') {
      STATE.pendingAlerts = STATE.pendingAlerts || [];
      STATE.pendingAlerts.push({ alertState: a.state, at: a.at, reason: a.reason });
      if (!STATE.pendingSince) STATE.pendingSince = a.at;
      writeState(STATE);
      log(`告警发送失败，已入待发队列 [${a.state}]: ${why}`);
      return { delivered: false, queued: true };
    }
    log(`告警发送失败 [${a.state}]: ${why}`);
    return { delivered: false, queued: false };
  }

  log(`已发送告警 -> ${TARGET} [${a.state}]`);
  if (a.state === 'qq-down') await pushQrOnAlert();
  return { delivered: true, queued: false };
}

// 传输恢复后补发积压告警。
async function flushPending() {
  if (!STATE.pendingAlerts?.length) return;
  const queued = STATE.pendingAlerts;
  // 恢复通知要引用"最早那条发不出去的告警"的时间，而不是 pendingSince
  // （它是上一次 flush 时被清成 undefined 的），否则文案会印出 undefined。
  const since = STATE.pendingSince || queued[0]?.at;
  STATE.pendingAlerts = [];
  log(`传输已恢复，补发 ${queued.length} 条积压告警（原定 ${since} 投递失败）`);

  for (const item of queued) {
    // 重试上限：一条告警反复发不出去时不能无限重试 —— 每次重试都会在 NapCat
    // 日志里留下新的 `发送 ->` 行，让人误以为链路在反复恢复（2026-10-09 17:00
    // 那次就是这样：用户每 5 分钟收到一条实际没送达的"已恢复在线"。
    // 注意 NapCat 会把"尝试发送"也打成 `发送 ->`，即使 retcode=1200 发送失败）。
    if ((item.attempts || 0) >= MAX_SEND_ATTEMPTS) {
      log(`延迟告警放弃投递（已试 ${item.attempts} 次）[${item.alertState}] @ ${item.at}`);
      continue;
    }
    // 必须按原始状态渲染正文（要显示"QQ 失效扫码"还是"host 退出"），
    // 队列种类只用来给标题加「延迟送达」后缀。
    const r = await onebotRpc('send_private_msg', {
      user_id: TARGET,
      message: composeAlert({
        at: `${stamp()}（原定 ${item.at} 投递失败）`,
        state: item.alertState,
        delayed: true,
        reason: item.reason,
      }),
    }, 10000, SEND_WS_URL);
    if (r.ok) log(`已补发延迟告警 [${item.alertState}]`);
    else {
      item.attempts = (item.attempts || 0) + 1;
      log(`延迟告警补发失败 [${item.alertState}] 第 ${item.attempts}/${MAX_SEND_ATTEMPTS} 次`);
      STATE.pendingAlerts.push(item);
    }
  }
  STATE.pendingSince = STATE.pendingAlerts.length ? since : undefined;
  STATE.lastFlushAttemptTs = Date.now();
  writeState(STATE);
}

// ── 主流程 ─────────────────────────────────────────────────────────────
let STATE = {};

async function tick(s, a) {
  const prev = s.prevState;
  s.lastProbe = a.at;

  const unhealthy = a.state !== 'healthy';
  // 两种含义要分开：
  //  · alive            —— 发信端点此刻是否可用（决定要不要反复重试补发）
  //  · canAttemptSend   —— 此刻值不值得尝试投递
  // inbound-dead（哑巴故障）的特点恰恰是"能发不能收"，所以它必须算 canAttemptSend，
  // 否则会在最需要告警的时候把告警卡在队列里（第一版就犯了这个错）。
  const alive = a.state === 'healthy' || a.state === 'host-down';
  const canAttemptSend = alive || a.state === 'inbound-dead';
  const changed = prev !== a.state;
  const lastAlertMs = s.lastAlertTs || 0;
  const sinceAlertH = (Date.now() - lastAlertMs) / 3_600_000;
  const cooldownH = unhealthy ? COOLDOWN_H : 0;

  s.pendingAlerts = s.pendingAlerts || [];

  if (changed) {
    log(`状态变化: ${prev ?? '(首次)'} -> ${a.state}  ${a.reason}`);
    s.prevState = a.state;
    if (unhealthy) {
      // 入队与状态一起落盘：即使随后投递失败（甚至进程被杀），告警也不会丢。
      s.lastAlertTs = Date.now();
      s.pendingAlerts.push({
        alertState: a.state, at: a.at, reason: a.reason,
        ts: Date.now(), queuedWhileDead: !alive,
      });
      if (!s.pendingSince) s.pendingSince = a.at;
    } else if (prev && prev !== 'healthy') {
      s.lastAlertTs = Date.now();
      s.pendingAlerts.push({
        alertState: 'recovered', at: a.at, reason: a.reason,
        ts: Date.now(), queuedWhileDead: !alive,
      });
    }
    writeState(s);
  }

  // 补发条件只看两件事：有没有积压、此刻传输通不通。
  // 早期版本依赖 `transportWasDead` 跨 tick 传递，但那个字段是在 tick 末尾
  // 赋值的，进程一旦被杀/重启，磁盘上留下的永远是最后一次的 false，
  // 于是"上一轮传输是死的"这个信息在跨进程时丢失，补发永远不触发 ——
  // 而真实场景（NapCat 重启、host 被杀）恰恰都会重启进程。
  // 改成在入队时把 `queuedWhileDead` 记进队列项，就不再依赖瞬时状态。
  if (s.pendingAlerts.length && canAttemptSend) {
    const triedAgoSec = Math.round((Date.now() - (s.lastFlushAttemptTs || 0)) / 1000);
    const recentlyTried = Date.now() - (s.lastFlushAttemptTs || 0) < FLUSH_MIN_INTERVAL_MS;
    if (!recentlyTried) {
      log(`补发尝试：${s.pendingAlerts.length} 条积压，距上次尝试 ${triedAgoSec}s`);
      await flushPending();
    } else {
      log(`补发节流中：距上次尝试 ${triedAgoSec}s（阈值 ${Math.round(FLUSH_MIN_INTERVAL_MS / 1000)}s）`);
    }
  }

  // 冷却到期仍未恢复 -> 重复提醒（队列里已有则不重复入队）
  if (!changed && unhealthy && !s.pendingAlerts.length && sinceAlertH >= cooldownH) {
    log(`仍未恢复(${a.state})，超过冷却 ${cooldownH}h，重复告警`);
    s.lastAlertTs = Date.now();
    s.pendingAlerts.push({ alertState: a.state, at: a.at, reason: a.reason, ts: Date.now(), queuedWhileDead: true });
    writeState(s);
    await flushPending();
  }

  writeState(s);
  // 坏状态下也要有可见性：旧版只在"正常"时打日志，导致 qq-down 期间看门狗
  // 变成黑盒（2026-10-09 19:04 之后连续 2 小时一条日志都没有，无法判断它在干什么）。
  if (!unhealthy) {
    log(`正常: ${a.reason}`);
  } else {
    log(`仍异常(${a.state}) 待发=${s.pendingAlerts.length} 可尝试发送=${canAttemptSend} ` +
        `距冷却结束=${Math.max(0, cooldownH - sinceAlertH).toFixed(1)}h`);
  }

  // 心跳：确认整条管线可用，同时让你在 QQ 里看得见它的存在。
  // 注意 lastHeartbeatTs 未初始化时不能用 `|| 0` —— 那会让 (now - 0) 变成
  // 50 万小时，首次 tick 就立刻发心跳，把配置的间隔整个跳过。
  if (HEARTBEAT_H > 0) {
    const baseline = s.lastHeartbeatTs || s.startedTs || Date.now();
    const sinceBeatH = (Date.now() - baseline) / 3_600_000;
    if (!unhealthy && sinceBeatH >= HEARTBEAT_H) {
      const r = await onebotRpc('send_private_msg', {
        user_id: TARGET,
        message: `💚 璐微心跳 ${a.at}\nQQ=${a.qq?.nickname}(${a.qq?.userId}) host=running\n（看门狗每 ${HEARTBEAT_H}h 报一次平安，收到即代表链路正常）`,
      }, 10000, SEND_WS_URL);
      if (r.ok) { s.lastHeartbeatTs = Date.now(); writeState(s); log('心跳已发送'); }
      else log(`心跳发送失败: ${r.error}`);
    }
  }
}

async function main() {
  fs.mkdirSync(RUN_DIR, { recursive: true });

  if (argv.has('--probe')) {
    const a = await assess();
    console.log(JSON.stringify(a, null, 2));
    return;
  }
  if (argv.has('--test-alert')) {
    const a = await assess();
    await sendAlert({
      at: a.at,
      state: 'test',
      reason: '这是一条测试消息，用于验证告警通道是否真的能送达。',
    });
    return;
  }

  const s = readState();
  STATE = s;
  s.startedAt = s.startedAt || stamp();
  s.startedTs = s.startedTs || Date.now();
  s.pendingAlerts = s.pendingAlerts || [];

  // 启动时丢弃过期积压：一条几分钟前的"已恢复在线"在服务都已恢复后再翻出来发，
  // 只会误导用户（2026-10-09 17:00 那次积压了一条 16:59 的恢复通知，被反复重试）。
  const STALE_MIN = Number(process.env.ALERT_PENDING_STALE_MIN || 10);
  const fresh = [];
  for (const p of s.pendingAlerts) {
    const ageMin = p.ts ? (Date.now() - p.ts) / 60000 : Infinity;
    if (ageMin <= STALE_MIN) fresh.push(p);
    else log(`丢弃过期积压告警 [${p.alertState}] @ ${p.at}（已 ${Math.round(ageMin)} 分钟）`);
  }
  s.pendingAlerts = fresh;
  if (!fresh.length) s.pendingSince = undefined;

  log(`看门狗启动 pid=${process.pid} 目标=${TARGET} 间隔=${INTERVAL_MS / 1000}s ` +
      `冷却=${COOLDOWN_H}h 心跳=${HEARTBEAT_H}h 待发=${s.pendingAlerts.length}条`);

  if (!argv.has('--no-startup-notify') && !s.startupNotified) {
    const a = await assess();
    if (a.state === 'healthy') {
      const r = await onebotRpc('send_private_msg', {
        user_id: TARGET,
        message: `🟢 璐微掉线提醒看门狗已上线\n时间：${a.at}\n当前状态：正常\nQQ=${a.qq?.nickname}(${a.qq?.userId})  host=running\n\n` +
                 `以后它一旦掉线（QQ 被互踢 / host 退出），会主动在这里告诉你。\n` +
                 `注意：如果 QQ 登录态本身失效，这条通道也发不出来，那种情况需要你扫码。`,
      }, 10000);
      if (r.ok) { s.startupNotified = true; s.lastHeartbeatTs = Date.now(); writeState(s); log('上线通知已发送'); }
      else log(`上线通知发送失败: ${r.error}`);
    } else {
      log(`启动时状态非正常(${a.state})，跳过上线通知`);
    }
  }

  for (;;) {
    try {
      let a = await assess();
      // host 已死时，QQ 探测失败只是连带的（NapCat 可能仍在跑，也可能没有）。
      // 用户不可能在手机 QQ 上凭空"重新登录"一个已退出的 host，
      // 所以这种情况下先报 host-down，把他引向正确的处置动作。
      if (a.state === 'all-down' && (s.prevState === 'host-down' || s.prevState === 'all-down')) {
        a = { ...a, state: 'host-down', reason: 'DSH host 未运行；OneBot 也不可用（NapCat 可能已随之退出）' };
      }
      await tick(s, a);
    } catch (e) { log(`tick 异常: ${e.stack || e.message}`); }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}

main().catch((e) => { log(`致命错误: ${e.stack || e.message}`); process.exit(1); });
