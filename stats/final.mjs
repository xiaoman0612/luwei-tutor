import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import path from 'node:path';

const sessions = JSON.parse(readFileSync('D:/ds workpart/luwei-stats/sessions.json', 'utf8'));
const usage = JSON.parse(readFileSync(process.env.USERPROFILE + '/.dsh/storages/usage-stats-cache.json', 'utf8'));
const ROOT = path.join(process.env.USERPROFILE, '.dsh', 'sessions', '--D-ds~0020workpart--');
const SH = 8 * 3600e3;
const pad = n => String(n).padStart(2, '0');
const fmt = ts => { const d = new Date(ts + SH); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const dayOf = ts => fmt(ts).slice(0, 10);

function eventsOf(d) {
  const dir = path.join(ROOT, d);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter(f => f.endsWith('.jsonl.zstd'));
  if (!files.length) return [];
  const b = readFileSync(path.join(dir, files.sort().pop()));
  const starts = [];
  for (let i = 0; i < b.length - 3; i++) if (b[i] === 0x28 && b[i + 1] === 0xB5 && b[i + 2] === 0x2F && b[i + 3] === 0xFD) starts.push(i);
  const out = [];
  for (const s of starts) { try { for (const l of zstdDecompressSync(b.subarray(s)).toString('utf8').split(/\r?\n/)) if (l.trim()) out.push(l); } catch {} }
  const evs = []; for (const l of out) { try { evs.push(JSON.parse(l)); } catch {} } return evs;
}
const evCache = new Map();
const getEvs = s => { if (!evCache.has(s.sessionId)) evCache.set(s.sessionId, eventsOf(s.sessionId)); return evCache.get(s.sessionId); };

const usageBySession = new Map();
for (const [k, v] of Object.entries(usage.sessions)) {
  if (!k.startsWith('qq-') || !v.days) continue;
  const sum = { input: 0, output: 0, cacheRead: 0, days: {} };
  for (const [day, d] of Object.entries(v.days)) {
    const t = d.totals || {};
    sum.input += t.inputTokens || 0; sum.output += t.outputTokens || 0; sum.cacheRead += t.cacheReadTokens || 0;
    sum.days[day] = { input: t.inputTokens || 0, output: t.outputTokens || 0, cacheRead: t.cacheReadTokens || 0 };
  }
  usageBySession.set(k, sum);
}

function isPeak(ts) {
  const d = new Date(ts + SH);
  const wd = d.getUTCDay(); const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  if (wd < 1 || wd > 5) return false;
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}
const RATE = { peak: { input: 0.44, cacheRead: 0.014, output: 1.32 }, off: { input: 0.22, cacheRead: 0.007, output: 0.66 } };

const perUser = new Map();
const perDay = new Map();
const hourMsgs = new Array(24).fill(0);
const durMs = []; const sessDur = [];
const cost = { peak: 0, off: 0 };
const tok = { peak: { input: 0, cacheRead: 0, output: 0, calls: 0 }, off: { input: 0, cacheRead: 0, output: 0, calls: 0 } };

for (const s of sessions) {
  const u0 = usageBySession.get(s.sessionId);
  s.uInput = u0 ? u0.input : s.input; s.uOutput = u0 ? u0.output : s.output; s.uCacheRead = u0 ? u0.cacheRead : s.cacheRead;
  s.days = u0 ? Object.keys(u0.days) : [];

  const u = perUser.get(s.userId) || { userId: s.userId, sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, days: new Set(), first: Infinity, last: 0, cost: 0, errors: 0 };
  u.sessions++; u.turns += s.turns || 0; u.calls += s.calls; u.toolCalls += s.toolCalls || 0;
  u.userMsgs += s.userMsgs; u.imageMsgs += s.imageMsgs; u.errors += s.errorTurns || 0;
  u.input += s.uInput; u.output += s.uOutput; u.cacheRead += s.uCacheRead;
  for (const d of s.days) u.days.add(d);
  if (s.firstTs) u.first = Math.min(u.first, s.firstTs);
  if (s.lastTs) u.last = Math.max(u.last, s.lastTs);
  for (const ms of s.turnMs || []) durMs.push(ms);
  if (s.firstTs && s.lastTs) sessDur.push(s.lastTs - s.firstTs);
  (s.msgHours || []).forEach((v, i) => hourMsgs[i] += v);

  s.cost = 0;
  for (const e of getEvs(s)) {
    if (e.type !== 'assistant/message' || !e.data?.usage || typeof e.time !== 'number') continue;
    const us = e.data.usage; const pk = isPeak(e.time); const r = pk ? RATE.peak : RATE.off;
    const c = ((us.inputTokens || 0) * r.input + (us.cacheReadTokens || 0) * r.cacheRead + (us.outputTokens || 0) * r.output) / 1e6;
    s.cost += c; u.cost += c; if (pk) cost.peak += c; else cost.off += c;
    const tb = pk ? tok.peak : tok.off;
    tb.input += us.inputTokens || 0; tb.cacheRead += us.cacheReadTokens || 0; tb.output += us.outputTokens || 0; tb.calls++;
  }

  if (u0) for (const [day, ud] of Object.entries(u0.days)) {
    const dd = perDay.get(day) || { day, sessions: 0, users: new Set(), input: 0, output: 0, cacheRead: 0, calls: 0, msgs: 0 };
    dd.sessions++; dd.users.add(s.userId); dd.input += ud.input; dd.output += ud.output; dd.cacheRead += ud.cacheRead;
    perDay.set(day, dd);
  }
  perUser.set(s.userId, u);
}

for (const s of sessions) {
  for (const e of getEvs(s)) {
    if (typeof e.time !== 'number') continue;
    const drec = perDay.get(dayOf(e.time)); if (!drec) continue;
    if (e.type === 'user/message' && e.data?.source?.kind === 'user') {
      const txt = (e.data.content || []).map(c => c.text || '').join('');
      if (txt.includes('User QQ Message:')) drec.msgs++;
    }
    if (e.type === 'assistant/message') drec.calls++;
  }
}

const users = [...perUser.values()].map(u => ({ ...u, days: [...u.days].sort(), first: u.first === Infinity ? null : u.first, last: u.last || null })).sort((a, b) => b.calls - a.calls);
const days = [...perDay.values()].map(d => ({ ...d, users: d.users.size })).sort((a, b) => a.day.localeCompare(b.day));
const totals = users.reduce((t, u) => { for (const k of ['sessions', 'turns', 'calls', 'input', 'output', 'cacheRead', 'toolCalls', 'userMsgs', 'imageMsgs', 'errors']) t[k] += u[k] || 0; t.cost += u.cost; return t; }, { sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, errors: 0, cost: 0 });
totals.cost = cost.peak + cost.off;

writeFileSync('D:/ds workpart/luwei-stats/final.json', JSON.stringify({ totals, users, days, hours: hourMsgs, durMs, sessDur, cost, tok }, null, 1));
console.log('TOTALS', JSON.stringify(totals));
console.log('TOK', JSON.stringify(tok));
console.log('COST usd', (cost.peak + cost.off).toFixed(3), 'peak', cost.peak.toFixed(3), 'off', cost.off.toFixed(3));
const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
console.log('turn dur p50/p90', (q(durMs, .5) / 1000).toFixed(1), (q(durMs, .9) / 1000).toFixed(1));
console.log('sess dur p50/p90 (min)', (q(sessDur, .5) / 60000).toFixed(0), (q(sessDur, .9) / 60000).toFixed(0));
console.log('hours', hourMsgs.join(','));
for (const u of users) console.log(u.userId, u.sessions, u.turns, u.calls, u.userMsgs, u.imageMsgs, u.input, u.output, u.cacheRead, u.cost.toFixed(3), u.days.length);
