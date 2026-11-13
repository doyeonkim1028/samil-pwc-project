'use strict';
// W07 판매장려금 운영 시스템 서버 — Node 내장 모듈만 사용
const http = require('http');
const fs = require('fs');
const path = require('path');

// 로컬 .env 읽기 (배포에서는 axhub 비밀 환경변수 사용)
(function loadEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}());

const C = require('./src/config');
const E = require('./src/engine');
const V = require('./src/view');
const AI = require('./src/ai');
const M = require('./src/mocks');
const store = require('./src/store');
const scenarios = require('./src/scenarios');
const { loadBase } = require('./src/data');

const base = loadBase();
let events = store.load();
try { E.replay(base, events); } catch (e) { console.error('저장된 사건을 다시 적용하지 못해 비웠어요:', e.message); events = []; }

function view() {
  const s = E.replay(base, events);
  const v = V.buildView(s, base, AI.status());
  v.tasks = V.tasksFor(s, base, v);
  v.eventCount = events.length;
  v.trace = s.trace;
  const lb = store.latestBackup(); v.backup = lb ? { name: lb.name, count: lb.events.length } : null;
  v.scenarios = scenarios.list();
  v.mocks = { bank: [['reject', '반려(계좌 해지)'], ['mismatch', '입금 계좌 불일치']], products: C.AGENCY_PRODUCTS, changeEvidence: Object.entries(M.CHANGE_EVIDENCE).map(([k, x]) => [k, x.label]) };
  return v;
}

// 사건을 기록하기 전에 AI 해석을 붙여요(결과를 사건에 저장해 재생이 늘 같게)
async function enrich(ev) {
  const s = E.replay(base, events);
  const p = ev.payload || {};
  if (ev.type === 'INQUIRY_REPLY') {
    const c = s.cases[p.caseKey]; const mock = M.INQUIRY_REPLIES[p.mockId];
    if (c && mock) {
      const cumulative = { ...mock, attachments: [...new Set([...c.replies.flatMap((r) => r.attachments), ...mock.attachments])] };
      ev.ai = await AI.analyzeInquiry(c.requiredNames, cumulative);
    }
  }
  if (ev.type === 'HISTORY_REPLY' && M.HISTORY_REPLIES[p.mockId]) ev.ai = await AI.parseHistory(M.HISTORY_REPLIES[p.mockId]);
  if (ev.type === 'CRITERIA_REPLY' && M.CRITERIA_REPLIES[p.mockId]) ev.ai = await AI.parseCriteria(M.CRITERIA_REPLIES[p.mockId]);
  if (ev.type === 'CHANGE_REQUEST') { const evd = M.CHANGE_EVIDENCE[p.evidence] || M.CHANGE_EVIDENCE.none; ev.ai = await AI.checkChange(p.field, evd.attachments); }
  if (ev.type === 'FIN_WARNING' && p.form) {
    const v = V.buildView(s, base, AI.status());
    const targets = Array.isArray(p.targets) ? p.targets : (p.targets ? [p.targets] : []);
    const excluded = v.margin.openCandidates.filter((a) => !targets.includes(a)).map((a) => ({ agency: a, reason: p.excludeReason || '' }));
    const added = p.addAgency ? [{ agency: p.addAgency, reason: p.addReason || '' }] : [];
    ev.payload = { targets, excluded, added, message: p.message || '' };
  }
  if (ev.type === 'APPROVE' && p.decision !== 'partial') delete p.agencies;
  if (ev.type === 'APPROVE' && p.agencies && !Array.isArray(p.agencies)) p.agencies = [p.agencies];
  return ev;
}

async function addEvent(raw) {
  const ev = { type: raw.type, actor: raw.actor, payload: raw.payload || {}, at: new Date().toISOString() };
  await enrich(ev);
  try {
    E.tryApply(base, events, ev);
  } catch (e) {
    if (e instanceof E.RuleError && e.kind === 'sod') {
      const blocked = { type: 'BLOCKED_ATTEMPT', actor: ev.actor, payload: { attempted: ev.type, reason: e.message }, at: ev.at };
      events.push(blocked); store.save(events);
    }
    throw e;
  }
  events.push(ev); store.save(events);
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''; req.on('data', (c) => { data += c; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, flow: C.FLOW_VERSION, events: events.length });
    if (url.pathname === '/api/state' && req.method === 'GET') return send(res, 200, view());
    if (url.pathname === '/api/event' && req.method === 'POST') {
      const body = await readBody(req);
      try { await addEvent(body); return send(res, 200, view()); } catch (e) {
        if (e instanceof E.RuleError) return send(res, e.kind === 'sod' ? 409 : 400, { error: e.message, kind: e.kind, state: view() });
        throw e;
      }
    }
    if (url.pathname === '/api/draft' && req.method === 'POST') {
      const body = await readBody(req);
      const s = E.replay(base, events); const v = V.buildView(s, base, AI.status());
      const ctx = V.draftContext(s, base, v, body.kind, body.ref);
      return send(res, 200, await AI.draft(body.kind, ctx));
    }
    if (url.pathname === '/api/reset' && req.method === 'POST') { if (events.length) store.backup(events); events = []; store.save(events); return send(res, 200, view()); }
    // 시연용 되돌리기: 지금 목록을 백업하고 앞의 N개만 남겨요 (업무 기능 아님 — 실무는 정정 사건으로 처리)
    if (url.pathname === '/api/undo' && req.method === 'POST') {
      const body = await readBody(req);
      const keep = body.keep === undefined ? events.length - 1 : Number(body.keep);
      if (!events.length || !(keep >= 0 && keep < events.length)) return send(res, 400, { error: '되돌릴 사건이 없어요.', state: view() });
      const list = events.slice(0, keep);
      E.replay(base, list);
      store.backup(events); events = list; store.save(events);
      return send(res, 200, view());
    }
    if (url.pathname === '/api/undo/restore' && req.method === 'POST') {
      const lb = store.latestBackup();
      if (!lb) return send(res, 400, { error: '복원할 백업이 없어요.', state: view() });
      E.replay(base, lb.events); events = lb.events; store.save(events); store.dropBackup(lb.name);
      return send(res, 200, view());
    }
    if (url.pathname === '/api/events' && req.method === 'GET') { res.setHeader('Content-Disposition', 'attachment; filename="w07_events.json"'); return send(res, 200, { flow: C.FLOW_VERSION, events }); }
    if (url.pathname === '/api/events' && req.method === 'POST') {
      const body = await readBody(req); const list = body.events || [];
      E.replay(base, list); events = list; store.save(events); return send(res, 200, view());
    }
    if (url.pathname === '/api/scenario' && req.method === 'POST') {
      const body = await readBody(req); const list = scenarios.build(body.name, body.upTo);
      E.replay(base, list); if (events.length) store.backup(events); events = list; store.save(events); return send(res, 200, view());
    }
    // 정적 파일
    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
});

const PORT = Number(process.env.PORT || 3000);
if (require.main === module) server.listen(PORT, () => console.log(`W07 장려금 운영 시스템 ${C.FLOW_VERSION} — http://localhost:${PORT} (AI ${AI.status().enabled ? `Gemini ${AI.status().model}` : '규칙 대체'})`));
module.exports = { server };
