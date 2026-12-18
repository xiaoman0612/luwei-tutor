import { readFileSync, writeFileSync } from 'node:fs';

const f = JSON.parse(readFileSync('D:/ds workpart/luwei-stats/final.json', 'utf8'));
const { users, days, hours, durMs, totals, cost, tok } = f;
const SH = 8 * 3600e3;
const pad = n => String(n).padStart(2, '0');
const fmt = ts => { const d = new Date(ts + SH); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const fdate = ts => fmt(ts).slice(0, 10);
const num = n => n.toLocaleString('en-US');
const usd = n => '$' + n.toFixed(3);
const k = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);

const real = users.filter(u => u.userId !== '5tn3j7');
const realTotals = real.reduce((t, u) => { for (const key of ['sessions', 'turns', 'calls', 'input', 'output', 'cacheRead', 'toolCalls', 'userMsgs', 'imageMsgs', 'errors']) t[key] += u[key] || 0; t.cost += u.cost; return t; }, { sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, errors: 0, cost: 0 });

const activeDays = days.length;
const peak = [...days].sort((a, b) => b.msgs - a.msgs)[0];
const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
const hoursTop = [...hours.map((v, i) => ({ h: i, v }))].sort((a, b) => b.v - a.v);
const bucket = (from, to) => hours.slice(from, to).reduce((a, b) => a + b, 0);

const metered = totals.input + totals.cacheRead + totals.output;
const cacheHit = totals.cacheRead / (totals.cacheRead + totals.input) * 100;
const cacheShare = totals.cacheRead / metered * 100;
const cacheCost = tok.peak.cacheRead * 0.014 / 1e6 + tok.off.cacheRead * 0.007 / 1e6;
const peakCalls = tok.peak.calls, offCalls = tok.off.calls;

const weeks = new Map();
for (const d of days) {
  const dt = new Date(d.day + 'T00:00:00Z');
  const dow = (dt.getUTCDay() + 6) % 7;
  const monday = new Date(dt.getTime() - dow * 86400e3).toISOString().slice(0, 10);
  const w = weeks.get(monday) || { week: monday, msgs: 0, calls: 0, users: new Set(), days: 0, input: 0, output: 0, cacheRead: 0 };
  w.msgs += d.msgs; w.calls += d.calls; w.days++; w.input += d.input; w.output += d.output; w.cacheRead += d.cacheRead;
  for (const u of users) if (u.days && u.days.includes(d.day)) w.users.add(u.userId);
  weeks.set(monday, w);
}
const weekRows = [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).map(w => ({ ...w, users: w.users.size }));

const rows = users.map(u => ({
  user: u.userId,
  tag: u.userId === '5tn3j7' ? '自测号（推断）' : '',
  sessions: u.sessions, msgs: u.userMsgs, imgs: u.imageMsgs, calls: u.calls, turns: u.turns,
  input: u.input, output: u.output, cacheRead: u.cacheRead,
  perCallIn: u.calls ? u.input / u.calls : 0, perCallOut: u.calls ? u.output / u.calls : 0,
  cost: u.cost, activeDays: u.days.length,
  first: u.first ? fdate(u.first) : '-', last: u.last ? fdate(u.last) : '-',
}));

const md = [];
md.push('# 璐微 · 用户端调用统计（2026-09-23 – 2026-12-02）\n');
md.push(`> 口径：本机（旧机）DSH 会话日志 + usage 缓存；用户标识为 \`qq-<hash>\` 脱敏串（无法还原 QQ 号）。生成于 ${fmt(Date.now())}（Asia/Shanghai）。\n`);
md.push('## 一、总体\n');
md.push('| 指标 | 数值 | 说明 |');
md.push('| --- | ---: | --- |');
md.push(`| 覆盖期 | 2026-09-23 – 2026-12-02 | 共 ${activeDays} 个活跃日 |`);
md.push(`| QQ 用户 | ${users.length} | 含 1 个自测号（5tn3j7，推断） |`);
md.push(`| 会话数 | ${totals.sessions} | 一条 DSH session = 一个 QQ 私聊会话 |`);
md.push(`| 用户提问 | ${num(totals.userMsgs)} | 其中图片提问 ${totals.imageMsgs} 条（${(totals.imageMsgs / totals.userMsgs * 100).toFixed(0)}%） |`);
md.push(`| 对话轮次 | ${num(totals.turns)} | 模型侧 turn 数 |`);
md.push(`| 模型调用 | ${num(totals.calls)} | 每次 API 请求计 1 次，平均每问 ${(totals.calls / totals.userMsgs).toFixed(1)} 次 |`);
md.push(`| 工具调用 | ${num(totals.toolCalls)} | 读文件、检索等本地工具 |`);
md.push(`| 输入 tokens | ${num(totals.input)} | 未命中缓存部分 |`);
md.push(`| 缓存读取 tokens | ${num(totals.cacheRead)} | 缓存命中率 ${cacheHit.toFixed(1)}% |`);
md.push(`| 输出 tokens | ${num(totals.output)} | 含推理与回复 |`);
md.push(`| 计量 tokens | ${num(metered)} | 输入 + 缓存读取 + 输出 |`);
md.push(`| 估算成本 | ${usd(totals.cost)} | deepseek-flash 官方峰谷价；约 ¥${(totals.cost * 7.15).toFixed(1)} |`);
md.push(`| 失败轮次 | ${totals.errors} | 全部在自测号；真实用户 0 |`);
md.push('');
md.push(`**扣除自测号 5tn3j7 后（真实用户口径）**：${real.length} 人、${realTotals.sessions} 会话、${realTotals.userMsgs} 条提问（图片 ${realTotals.imageMsgs}）、${realTotals.calls} 次调用、输入 ${num(realTotals.input)} / 缓存 ${num(realTotals.cacheRead)} / 输出 ${num(realTotals.output)}，成本 ${usd(realTotals.cost)}。\n`);

md.push('## 二、Token 调用情况\n');
md.push('### 2.1 总量与效率\n');
md.push('| 维度 | 输入（未缓存） | 缓存读取 | 输出 | 合计 |');
md.push('| --- | ---: | ---: | ---: | ---: |');
md.push(`| 总量 | ${num(totals.input)} | ${num(totals.cacheRead)} | ${num(totals.output)} | ${num(metered)} |`);
md.push(`| 占比 | ${(totals.input / metered * 100).toFixed(1)}% | ${cacheShare.toFixed(1)}% | ${(totals.output / metered * 100).toFixed(1)}% | 100% |`);
md.push(`| 平均每次调用（${num(totals.calls)} 次） | ${Math.round(totals.input / totals.calls)} | ${Math.round(totals.cacheRead / totals.calls)} | ${Math.round(totals.output / totals.calls)} | ${Math.round(metered / totals.calls)} |`);
md.push(`| 平均每条提问（${num(totals.userMsgs)} 条） | ${Math.round(totals.input / totals.userMsgs)} | ${Math.round(totals.cacheRead / totals.userMsgs)} | ${Math.round(totals.output / totals.userMsgs)} | ${Math.round(metered / totals.userMsgs)} |`);
md.push(`| 平均每轮（${num(totals.turns)} 轮） | ${Math.round(totals.input / totals.turns)} | ${Math.round(totals.cacheRead / totals.turns)} | ${Math.round(totals.output / totals.turns)} | ${Math.round(metered / totals.turns)} |`);
md.push('');
md.push(`- 缓存命中率 **${cacheHit.toFixed(1)}%**：只有 ${(100 - cacheHit).toFixed(1)}% 的输入按全价计费，缓存读取占总计量 ${cacheShare.toFixed(1)}%。`);
md.push(`- 输入:输出 = ${(totals.input / totals.output).toFixed(2)}:1；每次调用平均带 ${k(Math.round(totals.cacheRead / totals.calls))} 缓存上下文，说明多轮会话 heavily 依赖前缀缓存。`);
md.push(`- 单次调用输出中位规模约 ${Math.round(totals.output / totals.calls)} tokens（含推理），长推理与数学式渲染是主要输出源。\n`);

md.push('### 2.2 峰谷拆分（DeepSeek 计费时段）\n');
md.push('| 时段 | 调用 | 输入 | 缓存读取 | 输出 | 成本 | 占比 |');
md.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
md.push(`| 高峰（工作日 09–12、14–18） | ${peakCalls} | ${num(tok.peak.input)} | ${num(tok.peak.cacheRead)} | ${num(tok.peak.output)} | ${usd(cost.peak)} | ${(cost.peak / totals.cost * 100).toFixed(0)}% |`);
md.push(`| 低谷（其余时段） | ${offCalls} | ${num(tok.off.input)} | ${num(tok.off.cacheRead)} | ${num(tok.off.output)} | ${usd(cost.off)} | ${(cost.off / totals.cost * 100).toFixed(0)}% |`);
md.push(`| 合计 | ${totals.calls} | ${num(totals.input)} | ${num(totals.cacheRead)} | ${num(totals.output)} | ${usd(totals.cost)} | 100% |`);
md.push('');
md.push(`- 高峰只占 ${(peakCalls / totals.calls * 100).toFixed(0)}% 的调用，但单价是低谷 2 倍，贡献 ${(cost.peak / totals.cost * 100).toFixed(0)}% 成本；QQ 端主要活跃在晚间低谷时段，天然省了一半钱。`);
md.push(`- 缓存读取成本 ${usd(cacheCost)}，占总成本 ${(cacheCost / totals.cost * 100).toFixed(1)}%——量最大但最便宜，是长上下文能跑起来的关键。\n`);

md.push('### 2.3 按日 token\n');
md.push('| 日期 | 提问 | 调用 | 输入 | 缓存读取 | 输出 | 计量合计 |');
md.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const d of days) md.push(`| ${d.day} | ${d.msgs} | ${d.calls} | ${num(d.input)} | ${num(d.cacheRead)} | ${num(d.output)} | ${num(d.input + d.cacheRead + d.output)} |`);
md.push('');

md.push('## 三、用户榜（按模型调用降序）\n');
md.push('| 用户（脱敏） | 标记 | 会话 | 提问 | 图片 | 调用 | 输入 | 缓存读取 | 输出 | 输入/次 | 输出/次 | 成本 | 活跃日 |');
md.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const r of rows) md.push(`| ${r.user} | ${r.tag} | ${r.sessions} | ${r.msgs} | ${r.imgs} | ${r.calls} | ${num(r.input)} | ${num(r.cacheRead)} | ${num(r.output)} | ${Math.round(r.perCallIn)} | ${Math.round(r.perCallOut)} | ${usd(r.cost)} | ${r.activeDays} |`);
md.push('');
md.push('> 5tn3j7 判定为自测号：上线首日连开 6 个会话，多为 ping/hello/图片测试，标题多为「QQ 会话临时回复风格」，并夹带 求积分 1/(1+x²)、arcsinx 图像 的验收题。属推断，非实名结论。\n');

md.push('## 四、时间分布\n');
md.push('### 按周\n');
md.push('| 周起始 | 提问 | 调用 | 输入 | 缓存读取 | 输出 | 活跃用户 | 活跃天 |');
md.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const w of weekRows) md.push(`| ${w.week} | ${w.msgs} | ${w.calls} | ${num(w.input)} | ${num(w.cacheRead)} | ${num(w.output)} | ${w.users} | ${w.days} |`);
md.push('');
md.push('### 时段（用户消息）\n');
md.push('| 时段 | 提问数 |');
md.push('| --- | ---: |');
for (const h of hoursTop.slice(0, 6)) md.push(`| ${pad(h.h)}:00–${pad(h.h + 1)}:00 | ${h.v} |`);
md.push('');
md.push(`20–22 点 ${bucket(20, 23)} 条（${(bucket(20, 23) / totals.userMsgs * 100).toFixed(0)}%）；8–10 点 ${bucket(8, 11)} 条；13–15 点 ${bucket(13, 16)} 条。峰值日 ${peak.day}：${peak.msgs} 条提问、${peak.calls} 次调用。\n`);

md.push('## 五、使用深度与响应\n');
md.push(`- 人均 ${(totals.sessions / users.length).toFixed(1)} 会话 / ${(totals.userMsgs / users.length).toFixed(1)} 提问；真实用户 ${(realTotals.sessions / real.length).toFixed(1)} 会话 / ${(realTotals.userMsgs / real.length).toFixed(1)} 提问。`);
md.push(`- 单会话平均 ${(totals.userMsgs / totals.sessions).toFixed(1)} 条提问、${(totals.calls / totals.sessions).toFixed(1)} 次调用；中位会话时长 ${(q(f.sessDur, .5) / 60000).toFixed(0)} 分钟。`);
md.push(`- 轮次响应：中位 ${(q(durMs, .5) / 1000).toFixed(1)} 秒，P90 ${(q(durMs, .9) / 1000).toFixed(1)} 秒（含推理与工具调用）。`);
md.push(`- 集中度：5tn3j7 占 ${(users[0].calls / totals.calls * 100).toFixed(0)}% 调用；真实用户中 1sx1i3v 占 ${(users[1].calls / realTotals.calls * 100).toFixed(0)}%。`);
md.push('- 断点：10-28 后骤降，11-15 20:02 停服，12-02 为迁机前回归测试，12-03 起在新机。\n');

md.push('## 六、结论\n');
md.push('1. **规模仍是小范围灰度**：真实外测 11 人、124 条提问，多数只问 1–2 次，尚未形成留存。');
md.push('2. **使用高度集中**：真实用户里 1sx1i3v 一人 75 轮（高数 + C 语言），长尾极浅。');
md.push('3. **图片是刚需**：29% 提问带图（74/255），图片链路可用性直接影响三成使用。');
md.push('4. **token 经济性很好**：98.4% 输入走缓存，两半月 55.9M 计量 tokens 只花 US$1.16；真实用户约 $0.43。');
md.push('5. **质量侧干净**：用户侧 0 失败；P90 响应 43 秒偏慢，QQ 端可考虑分段反馈。');
md.push('6. **迁移后数据断档**：新机（<HOST>）12-03 起的会话不在本机，后续统计需在新机跑同一脚本（aggregate2.mjs + final.mjs）。\n');

md.push('## 七、方法与可复现\n');
md.push('- 解压：会话日志为多帧 zstd 拼接，Node 内置解压只解首帧，脚本按 `0x28B52FFD` 逐帧解压（`aggregate2.mjs`）。');
md.push('- 提问：`user/message`（`source.kind === "user"`），取 `User QQ Message:` 后正文，按消息 id 去重。');
md.push('- token：`~/.dsh/storages/usage-stats-cache.json` 按日 totals；与逐条 `assistant/message.usage` 求和差 < 0.1%。');
md.push('- 计价：按每次调用时间戳判峰谷（Asia/Shanghai 工作日 09–12、14–18 为高峰）。');
md.push('- 用户标识：`qq-<hash>` = FNV-1a(`private:<QQ>`) base36 前 6 位（bridge-fork/dsh-qq-bridge/dist/handlers/dsh-executor.js）。');
md.push('- 产物：`sessions.json`、`final.json`、`users.csv`、`daily.csv`、`ui.json`。\n');
md.push('---\n');
md.push(`生成时间：${fmt(Date.now())}（Asia/Shanghai）`);

writeFileSync('D:/ds workpart/luwei-stats/璐微用户端调用统计-2026-12-05.md', md.join('\n'), 'utf8');

const ucsv = ['用户,标记,会话,轮次,提问,图片,模型调用,工具调用,输入tokens,缓存读取tokens,输出tokens,输入每调用,输出每调用,估算成本USD,活跃日,首次,末次'];
for (const r of rows) ucsv.push([r.user, r.tag, r.sessions, r.turns, r.msgs, r.imgs, r.calls, users.find(u => u.userId === r.user).toolCalls, r.input, r.cacheRead, r.output, Math.round(r.perCallIn), Math.round(r.perCallOut), r.cost.toFixed(4), r.activeDays, r.first, r.last].join(','));
writeFileSync('D:/ds workpart/luwei-stats/users.csv', ucsv.join('\n'), 'utf8');

const dcsv = ['日期,提问,模型调用,输入tokens,缓存读取tokens,输出tokens,活跃会话,活跃用户'];
for (const d of days) dcsv.push([d.day, d.msgs, d.calls, d.input, d.cacheRead, d.output, d.sessions, d.users].join(','));
writeFileSync('D:/ds workpart/luwei-stats/daily.csv', dcsv.join('\n'), 'utf8');

writeFileSync('D:/ds workpart/luwei-stats/ui.json', JSON.stringify({ totals, realTotals, users: rows, days, hours, weeks: weekRows, activeDays, peak, cost, tok, cacheHit, metered }, null, 1));

console.log('report written');
console.log('metered', metered, 'cacheHit', cacheHit.toFixed(2), 'cacheCost', cacheCost.toFixed(4));
console.log('peak', peakCalls, cost.peak.toFixed(3), 'off', offCalls, cost.off.toFixed(3));
console.log('real', JSON.stringify(realTotals));
