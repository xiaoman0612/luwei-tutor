import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import path from 'node:path';

const home = process.env.USERPROFILE;
const ROOT = path.join(home, '.dsh', 'sessions', '--D-ds~0020workpart--');
const CACHE = path.join(home, '.dsh', 'storages', 'session_projcache', 'sessions');

function readSessionFile(file) {
  const b = readFileSync(file);
  const starts = [];
  for (let i = 0; i < b.length - 3; i++) if (b[i] === 0x28 && b[i + 1] === 0xB5 && b[i + 2] === 0x2F && b[i + 3] === 0xFD) starts.push(i);
  const out = [];
  for (const s of starts) {
    try { for (const l of zstdDecompressSync(b.subarray(s)).toString('utf8').split(/\r?\n/)) if (l.trim()) out.push(l); } catch {}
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
  const evs = readSessionFile(path.join(dir, files.sort().pop()));
  if (!evs.length) continue;
  const header = evs.find(e => e.type === 'session') || {};
  const rec = { sessionId: d, userId: d.split('-')[1], createdAt: header.createdAt, title: '',
    turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, toolCalls: 0,
    userMsgs: 0, imageMsgs: 0, chars: 0, firstTs: null, lastTs: null, errorTurns: 0,
    msgHours: new Array(24).fill(0), turnMs: [], turnsWithText: 0, questions: [] };
  const seen = new Set(); const openTurns = new Map();
  for (const e of evs) {
    if (typeof e.time === 'number') {
      if (rec.firstTs === null || e.time < rec.firstTs) rec.firstTs = e.time;
      if (rec.lastTs === null || e.time > rec.lastTs) rec.lastTs = e.time;
    }
    if (e.type === 'turn/start') { rec.turns++; openTurns.set(e.data?.turn, e.time); }
    if (e.type === 'turn/end') {
      const st = openTurns.get(e.data?.turn);
      if (st && e.time > st) rec.turnMs.push(e.time - st);
      const k = e.data?.reason?.kind; if (k && k !== 'completed') rec.errorTurns++;
    }
    if (e.type === 'assistant/message') {
      rec.calls++; const u = e.data?.usage;
      if (u) { rec.input += u.inputTokens || 0; rec.output += u.outputTokens || 0; rec.cacheRead += u.cacheReadTokens || 0; rec.cacheWrite += u.cacheWriteTokens || 0; }
    }
    if (e.type === 'tool/call') rec.toolCalls++;
    if (e.type === 'session/title') rec.title = e.data?.title || rec.title;
    if (e.type === 'user/message' && e.data?.source?.kind === 'user' && e.data?.id && !seen.has(e.data.id)) {
      seen.add(e.data.id);
      const txt = (e.data.content || []).map(c => c.text || '').join('');
      const i = txt.indexOf('User QQ Message:');
      if (i >= 0) {
        const msg = txt.slice(i + 'User QQ Message:'.length).trim();
        if (msg) {
          rec.userMsgs++; rec.chars += msg.length; rec.turnsWithText++;
          if (/\[CQ:image/.test(msg)) rec.imageMsgs++;
          if (typeof e.time === 'number') rec.msgHours[new Date(e.time + 8 * 3600e3).getUTCHours()]++;
          if (rec.questions.length < 8) rec.questions.push(msg.slice(0, 160));
        }
      }
    }
  }
  try {
    const c = JSON.parse(readFileSync(path.join(CACHE, d + '.json'), 'utf8'));
    const r = c.record || {};
    rec.cacheTitle = r.rows?.title?.val || '';
    rec.cacheUsage = r.rows?.tokenUsage?.val?.totals || null;
    rec.lastTurn = r.rows?.turnBoundary?.val?.lastTurn ?? null;
  } catch {}
  sessions.push(rec);
}
const have = new Set(sessions.map(s => s.sessionId));
for (const f of readdirSync(CACHE).filter(f => f.startsWith('qq-'))) {
  const id = f.slice(0, -5);
  if (have.has(id)) continue;
  const c = JSON.parse(readFileSync(path.join(CACHE, f), 'utf8'));
  const r = c.record || {};
  const u = r.rows?.tokenUsage?.val?.totals || {};
  sessions.push({ sessionId: id, userId: id.split('-')[1], createdAt: r.identity?.createdAt, title: r.rows?.title?.val || '',
    cacheOnly: true, turns: r.rows?.turnBoundary?.val?.lastTurn ?? 0, calls: 0,
    input: u.uncachedInputTokens || 0, output: u.outputTokens || 0, cacheRead: u.cacheReadTokens || 0, cacheWrite: u.cacheWriteTokens || 0,
    toolCalls: 0, userMsgs: 0, imageMsgs: 0, chars: 0, firstTs: r.identity?.createdAt ?? null, lastTs: null,
    errorTurns: 0, msgHours: new Array(24).fill(0), turnMs: [], questions: [] });
}
sessions.sort((a, b) => (a.firstTs || 0) - (b.firstTs || 0));
writeFileSync('D:/ds workpart/luwei-stats/sessions.json', JSON.stringify(sessions, null, 1));
const t = sessions.reduce((a, s) => { a.sessions++; a.turns += s.turns || 0; a.calls += s.calls; a.input += s.input; a.output += s.output; a.cacheRead += s.cacheRead; a.toolCalls += s.toolCalls; a.userMsgs += s.userMsgs; a.imageMsgs += s.imageMsgs; a.errors += s.errorTurns || 0; return a; }, { sessions: 0, turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, toolCalls: 0, userMsgs: 0, imageMsgs: 0, errors: 0 });
console.log(JSON.stringify(t));
const allDur = sessions.flatMap(s => s.turnMs).sort((a, b) => a - b);
const p = q => allDur[Math.floor(allDur.length * q)];
console.log('turn dur p50/p90/p99', p(0.5), p(0.9), p(0.99), 'n', allDur.length);
const hours = new Array(24).fill(0); for (const s of sessions) s.msgHours.forEach((v, i) => hours[i] += v);
console.log('msgHours', hours.join(','));
