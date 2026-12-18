import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import path from 'node:path';

const home = process.env.USERPROFILE;
const ROOT = path.join(home, '.dsh', 'sessions', '--D-ds~0020workpart--');
const CACHE = path.join(home, '.dsh', 'storages', 'session_projcache', 'sessions');

function readSessionFile(file) {
  const b = readFileSync(file);
  const starts = [];
  for (let i = 0; i < b.length - 3; i++) {
    if (b[i] === 0x28 && b[i + 1] === 0xB5 && b[i + 2] === 0x2F && b[i + 3] === 0xFD) starts.push(i);
  }
  const out = [];
  for (const s of starts) {
    try {
      const t = zstdDecompressSync(b.subarray(s)).toString('utf8');
      for (const l of t.split(/\r?\n/)) if (l.trim()) out.push(l);
    } catch { /* false magic or truncated frame */ }
  }
  const evs = [];
  for (const l of out) { try { evs.push(JSON.parse(l)); } catch {} }
  return evs;
}

const sessions = [];
for (const d of readdirSync(ROOT)) {
  if (!d.startsWith('qq-')) continue;
  const dir = path.join(ROOT, d);
  const files = readdirSync(dir).filter(f => f.endsWith('.jsonl.zstd'));
  if (!files.length) continue;
  const file = path.join(dir, files.sort().pop());
  const evs = readSessionFile(file);
  if (!evs.length) { console.error('EMPTY', d); continue; }
  const header = evs.find(e => e.type === 'session') || {};
  const userId = d.split('-')[1];
  const rec = {
    sessionId: d, userId, version: header.version, createdAt: header.createdAt,
    agentPreset: header.agentPreset, title: '', turns: 0, calls: 0,
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
    toolCalls: 0, userMsgs: 0, imageMsgs: 0, chars: 0,
    firstTs: null, lastTs: null, errorTurns: 0, turnEnds: 0, types: {}
  };
  const seenUser = new Set();
  for (const e of evs) {
    rec.types[e.type] = (rec.types[e.type] || 0) + 1;
    if (typeof e.time === 'number') {
      if (rec.firstTs === null || e.time < rec.firstTs) rec.firstTs = e.time;
      if (rec.lastTs === null || e.time > rec.lastTs) rec.lastTs = e.time;
    }
    if (e.type === 'turn/start') rec.turns++;
    if (e.type === 'turn/end') { rec.turnEnds++; const k = e.data?.reason?.kind; if (k && k !== 'completed') rec.errorTurns++; }
    if (e.type === 'assistant/message') {
      rec.calls++;
      const u = e.data?.usage;
      if (u) {
        rec.input += u.inputTokens || 0; rec.output += u.outputTokens || 0;
        rec.cacheRead += u.cacheReadTokens || 0; rec.cacheWrite += u.cacheWriteTokens || 0;
      }
    }
    if (e.type === 'tool/call') rec.toolCalls++;
    if (e.type === 'session/title') rec.title = e.data?.title || rec.title;
    if (e.type === 'user/message' && e.data?.source?.kind === 'user' && e.data?.id && !seenUser.has(e.data.id)) {
      seenUser.add(e.data.id);
      const txt = (e.data.content || []).map(c => c.text || '').join('');
      const idx = txt.indexOf('User QQ Message:');
      if (idx >= 0) {
        let msg = txt.slice(idx + 'User QQ Message:'.length).trim();
        if (msg) {
          rec.userMsgs++;
          rec.chars += msg.length;
          if (/\[CQ:image/.test(msg)) rec.imageMsgs++;
          if (!rec.questionSamples) rec.questionSamples = [];
          if (rec.questionSamples.length < 3) rec.questionSamples.push(msg.slice(0, 120));
        }
      }
    }
  }
  // cache metadata fallback
  const cacheFile = path.join(CACHE, d + '.json');
  try {
    const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
    const r = c.record || {};
    rec.cacheCreatedAt = r.identity?.createdAt;
    rec.cacheTitle = r.rows?.title?.val || '';
    rec.cacheUsage = r.rows?.tokenUsage?.val?.totals || null;
    rec.lastTurn = r.rows?.turnBoundary?.val?.lastTurn ?? null;
  } catch {}
  sessions.push(rec);
}

// cache-only sessions (no log dir)
const have = new Set(sessions.map(s => s.sessionId));
for (const f of readdirSync(CACHE).filter(f => f.startsWith('qq-') && f.endsWith('.json'))) {
  const id = f.slice(0, -5);
  if (have.has(id)) continue;
  try {
    const c = JSON.parse(readFileSync(path.join(CACHE, f), 'utf8'));
    const r = c.record || {};
    sessions.push({
      sessionId: id, userId: id.split('-')[1], createdAt: r.identity?.createdAt,
      title: r.rows?.title?.val || '', cacheOnly: true, turns: r.rows?.turnBoundary?.val?.lastTurn ?? null,
      calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, toolCalls: 0,
      userMsgs: 0, imageMsgs: 0, chars: 0, firstTs: r.identity?.createdAt ?? null, lastTs: null,
      cacheUsage: r.rows?.tokenUsage?.val?.totals || null
    });
  } catch {}
}

sessions.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
writeFileSync(path.join('D:/ds workpart/luwei-stats', 'sessions.json'), JSON.stringify(sessions, null, 1));

// aggregates
const perUser = new Map();
const perDay = new Map();
const perHour = new Map();
const fmtDate = (ts) => new Date(ts + 8 * 3600e3).toISOString().slice(0, 10);
for (const s of sessions) {
  const u = perUser.get(s.userId) || { userId: s.userId, sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, chars: 0, firstTs: Infinity, lastTs: 0, cacheOnly: 0, errors: 0 };
  u.sessions++; u.turns += s.turns || 0; u.calls += s.calls; u.input += s.input; u.output += s.output;
  u.cacheRead += s.cacheRead; u.cacheWrite += s.cacheWrite; u.toolCalls += s.toolCalls;
  u.userMsgs += s.userMsgs; u.imageMsgs += s.imageMsgs; u.chars += s.chars; u.errors += s.errorTurns || 0;
  if (s.cacheOnly) u.cacheOnly++;
  if (s.firstTs) u.firstTs = Math.min(u.firstTs, s.firstTs);
  if (s.lastTs) u.lastTs = Math.max(u.lastTs, s.lastTs);
  perUser.set(s.userId, u);
  const day = s.firstTs ? fmtDate(s.firstTs) : 'unknown';
  const d = perDay.get(day) || { day, sessions: 0, users: new Set(), turns: 0, calls: 0, input: 0, output: 0, userMsgs: 0 };
  d.sessions++; d.users.add(s.userId); d.turns += s.turns || 0; d.calls += s.calls; d.input += s.input; d.output += s.output; d.userMsgs += s.userMsgs;
  perDay.set(day, d);
  if (s.firstTs) {
    // distribute calls by hour of first event (approximation only for "preferred hours")
    const h = new Date(s.firstTs + 8 * 3600e3).getUTCHours();
    const hh = perHour.get(h) || { hour: h, sessions: 0, turns: 0 };
    hh.sessions++; hh.turns += s.turns || 0; perHour.set(h, hh);
  }
}
const users = [...perUser.values()].map(u => ({ ...u, first: u.firstTs === Infinity ? null : u.firstTs, last: u.lastTs || null })).sort((a, b) => (b.calls - a.calls) || (b.userMsgs - a.userMsgs));
const days = [...perDay.values()].map(d => ({ ...d, users: d.users.size })).sort((a, b) => a.day.localeCompare(b.day));
const hours = [...perHour.values()].sort((a, b) => a.hour - b.hour);

const totals = users.reduce((t, u) => {
  t.sessions += u.sessions; t.turns += u.turns; t.calls += u.calls; t.input += u.input; t.output += u.output;
  t.cacheRead += u.cacheRead; t.cacheWrite += u.cacheWrite; t.toolCalls += u.toolCalls; t.userMsgs += u.userMsgs;
  t.imageMsgs += u.imageMsgs; t.chars += u.chars; t.errors += u.errors; return t;
}, { sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, chars: 0, errors: 0 });

writeFileSync(path.join('D:/ds workpart/luwei-stats', 'agg.json'), JSON.stringify({ totals, users, days, hours, sessions }, null, 1));
console.log('sessions', sessions.length, 'users', users.length, 'totals', JSON.stringify(totals));
console.log('date range', days[0]?.day, '->', days[days.length - 1]?.day);
