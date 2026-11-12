// W02 전속계약 운영 시스템 — 서버 (Node 내장 모듈만 사용, 외부 패키지 없음)
// 실행: node server.js  (PORT 환경변수, 기본 3000 · 0.0.0.0 에서 열어요 — axhub 1-1·1-2)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// 로컬 개발용 .env (git 제외). axhub 에서는 비밀 환경변수로 들어와요.
(function loadDotenv() {
  const f = path.join(__dirname, ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

const engine = require("./src/engine");
const ai = require("./src/ai");
const { SCENARIOS } = require("./src/scenarios");
const DATA = engine.DATA;
const PUBLIC = path.join(__dirname, "public");
const cases = new Map(); // 메모리 저장 — 재시작·절전·재배포 때 초기화돼요(내보내기로 보관)

const pct = x => `${Math.round(x * 100)}%`;
const won = n => `${Math.round(n).toLocaleString("ko-KR")}원`;
const newId = () => crypto.randomBytes(6).toString("hex");

function newCase(preset) {
  const s = preset && SCENARIOS.find(x => x.id === preset);
  const c = { id: newId(), created: new Date().toISOString(), preset: s ? s.id : null, title: s ? `${s.id} ${s.title}` : "새 사례",
    events: s ? JSON.parse(JSON.stringify(s.events)) : [], opts: s ? { ...s.opts } : { auto_approve: false },
    clock: s ? "2026-09-01" : "2026-07-01" };
  if (cases.size > 300) cases.delete(cases.keys().next().value);
  cases.set(c.id, c);
  return c;
}
const view = c => ({ case: c, result: engine.run(c) });

// ── AI 산출물: 엔진 결과에서 facts 를 만들고, 키가 없거나 검사에 실패하면 쓸 규칙 기반 문안도 함께 ──
function artifact(role, r, q) {
  const H = DATA.influencers.find(i => i.id === "INF-001");
  const top = [...DATA.influencers].sort((a, b) => b.real_roas - a.real_roas).slice(0, 2);
  if (role === "AI-3") {
    const facts = { 혜인_집행비중: pct(H.spend_share), 혜인_집행순위: H.spend_rank, 혜인_실질ROAS: H.real_roas.toFixed(2), 혜인_ROAS순위: H.roas_rank, 혜인_반품률: pct(H.return_rate), 업계_반품률: "8%",
      인플루언서비용_비중: pct(H.influencer_fee / H.marketing_spend), 실질ROAS_상위: top.map(t => `${t.name} ${t.real_roas.toFixed(2)}`), 주의: "표본 데이터(A05 3항): 비중·순위·방향만" };
    return { facts, fallback: `혜인은 마케팅 지출의 ${facts.혜인_집행비중}를 받아 집행 비중 ${H.spend_rank}위지만, 쿠폰·반품·수수료·물류·광고비를 빼면 실질 ROAS ${facts.혜인_실질ROAS}로 10명 중 ${H.roas_rank}위예요. 반품률이 ${facts.혜인_반품률}로 업계 기준 8%의 두 배 수준이고, 혜인 캠페인 마케팅비의 ${facts.인플루언서비용_비중}가 인플루언서 비용이라 고정 피 부담이 커요. 반대로 ${facts.실질ROAS_상위.join(", ")}는 예산이 적은데 실질 효율이 가장 높아요. 표본 데이터라 금액이 아니라 순위·방향으로만 봐요(28억과 곱하지 않음).` };
  }
  if (role === "AI-4") {
    const be = pct(r.breakeven);
    const facts = { 통보기한: DATA.contract.notice_deadline, 고정피: "연 28억(풀스케일)", 혜인_실질ROAS: H.real_roas.toFixed(2), 혜인_집행비중: pct(H.spend_share), 적자탈출선_인하율: be, 결재: "CEO/이사회(연 10억 초과, R1)", 검토대상: r.reviewTargets, 가정: ["A-02 표본 비용 비중 = 실제 비중", "A-03 갱신 거절 + 조건 변경 통보로 자동 갱신 차단"] };
    return { facts, fallback: `[결재] INF-001 혜인 연간 전속계약 갱신 (통보 기한 ${facts.통보기한})\n\n근거: 집행 비중 ${facts.혜인_집행비중}(1위)이지만 실질 ROAS ${facts.혜인_실질ROAS}(적자). 표본 기준이라 금액이 아니라 방향으로 판단.\n\n① 원조건 갱신 — 고정 피 연 28억 유지. 위험: 적자 구조가 1년 더 고정, 예산 배분 선점.\n② 조건 변경 갱신(추천) — 현 조건 갱신 거절 + 새 조건 제안: 고정 피 최소 ${be} 인하(적자 탈출선, 가정 A-02), 실질 공헌이익 연동 성과 피, 반품률 8% 이하 조건, 6개월, 만료 시 자동 종료. 위험: 에이전시 거절·역제안.\n③ 해지 — 고정 피 부담 제거. 위험: 매출 1위 이탈, 경쟁사 이적.\n\n추천: ② — 손실 구조를 끊으면서 관계를 유지하고, 기한 전 통보로 자동 갱신을 막을 수 있음. 함께 정해 주실 것: 승인 범위(최소 인하율·자동 종료 필수 여부·최대 기간)와 07-14까지 무응답 시 기본 행동.\n\n결정은 CEO가 합니다. (AI-4 초안)` };
  }
  if (role === "AI-5") {
    const kind = q.kind || "갱신 거절 + 조건 변경 통보";
    const d = r.drafts.find(x => x.kind === kind) || {};
    const t = (d.facts && d.facts.terms) || r.agreed || {};
    const facts = { 종류: kind, 인하율: t.fee_cut != null ? pct(t.fee_cut) : null, 기간_개월: t.term || null, 자동종료: t.auto_end, 회신기한: r.replyDue, 통보기한: DATA.contract.notice_deadline, 만료: DATA.contract.expiry };
    const body = {
      "갱신 거절 + 조건 변경 통보": `제목: [Masil Commerce] INF-001 전속 파트너십 계약 — 현 조건 갱신 거절 및 조건 변경 제안\n\n안녕하세요. 귀사가 보내 주신 갱신 통보와 관련해, 당사는 현 계약을 동일 조건으로 갱신하지 않음을 통보드립니다. 이 통보는 계약상 해지·조건변경 통보 기한(${facts.통보기한}) 전에 드리는 것입니다.\n\n대신 아래 조건으로 새 계약을 제안드립니다.\n- 고정 피: 현재 대비 ${facts.인하율} 인하\n- 성과 피: 실질 공헌이익 연동 (반품률 8% 이하일 때 지급)\n- 기간: ${facts.기간_개월}개월\n- 만료 시 자동 종료 (갱신은 양측 서면 합의)\n\n${facts.회신기한}까지 회신 부탁드립니다. 회신이 늦어지더라도 위 갱신 거절 통보의 효력은 유지됩니다.`,
      "합의 확정 통보": `제목: [Masil Commerce] INF-001 새 조건 합의 확정\n\n회신 감사합니다. 아래 조건으로 합의를 확정합니다. 서명 절차를 안내드리겠습니다.\n- 고정 피 ${facts.인하율} 인하 · 기간 ${facts.기간_개월}개월 · 만료 시 자동 종료 ${facts.자동종료 ? "포함" : "없음"}`,
      "해지 통보": `제목: [Masil Commerce] INF-001 전속 파트너십 계약 해지(갱신 거절) 통보\n\n당사는 현 계약을 갱신하지 않으며, 계약은 ${facts.만료}에 종료됩니다. 이 통보는 계약상 통보 기한(${facts.통보기한}) 전에 드리는 것입니다.`,
    }[kind] || `${kind} 초안`;
    return { facts, fallback: body };
  }
  if (role === "AI-6") {
    const facts = { 현재_탈출선: pct(r.breakeven), 스냅샷: `v${r.snapshot}`, 상태: r.state, 승인범위: r.ceo && r.ceo.range ? (r.ceo.range.mode === "relative" ? "탈출선 이상(상대)" : `고정 ${pct(r.ceo.range.fee_cut_min)}`) : "없음", 직전_역제안: r.lastCounter ? pct(r.lastCounter.fee_cut) : null };
    return { facts, fallback: `스냅샷 ${facts.스냅샷} 기준 적자 탈출선은 ${facts.현재_탈출선}예요. 승인 범위가 ${facts.승인범위}${r.ceo && r.ceo.range && r.ceo.range.mode === "relative" ? "라 새 탈출선이 자동으로 적용돼요" : "라 CEO 재승인이 필요해요"}. 현재 상태는 '${facts.상태}'${facts.직전_역제안 ? `이고, 직전 역제안(${facts.직전_역제안})을 새 기준으로 다시 검사했어요` : ""}.` };
  }
  if (role === "AI-7") {
    const c = r.lastCounter || r.agreed || {};
    const min = r.ceo && r.ceo.range ? (r.ceo.range.mode === "relative" ? r.breakeven : r.ceo.range.fee_cut_min) : r.breakeven;
    const facts = { 역제안_인하율: c.fee_cut != null ? pct(c.fee_cut) : null, 최소_인하율: pct(min), 역제안_ROAS: c.fee_cut != null ? engine.heyinRoasWith(c.fee_cut).toFixed(2) : null, 기간_개월: c.term, 자동종료: c.auto_end };
    return { facts, fallback: `역제안은 고정 피 ${facts.역제안_인하율} 인하로, 승인 범위 최소 ${facts.최소_인하율}에 ${c.fee_cut >= min ? "들어와요" : "못 미쳐요"}. 받아들이면 표본 기준 혜인 실질 ROAS는 ${facts.역제안_ROAS}가 돼요(가정 A-02). 대응안: ① 최소 ${facts.최소_인하율}를 유지하고 성과 피 비중을 조정해 재제안 ② CEO에 범위 완화 여부를 재상신.` };
  }
  return { facts: {}, fallback: "" };
}

// ── HTTP ──
const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = req => new Promise((ok, no) => {
  let b = ""; req.on("data", c => { b += c; if (b.length > 1e6) { no(new Error("too large")); req.destroy(); } });
  req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } });
});
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };
const isDate = s => /^2026-(07|08|09)-\d{2}$/.test(s);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/healthz") return send(res, 200, { ok: true });
    if (p === "/api/meta") return send(res, 200, { version: DATA.version, ai: ai.status(), data: { influencers: DATA.influencers, plans: DATA.plans, board: DATA.board, contract: DATA.contract, breakeven: DATA.breakeven, sources: DATA.sources, note: DATA.note, benchmark: DATA.benchmark }, presets: SCENARIOS.map(s => ({ id: s.id, title: s.title, expect: s.expect, expectFail: !!s.expectFail })), defaults: engine.DEFAULT_OPTS });
    if (p === "/api/regression") return send(res, 200, SCENARIOS.map(s => { const r = engine.run({ events: s.events, opts: s.opts }); const fails = r.issues.filter(i => i.level === "FAIL"); return { id: s.id, title: s.title, state: r.state, expect: s.expect, expectFail: !!s.expectFail, pass: r.state === s.expect && (s.expectFail ? fails.length > 0 : fails.length === 0), fails: fails.map(f => f.code), warns: r.issues.filter(i => i.level === "WARN").length }; }));
    if (p === "/api/ai/classify" && req.method === "POST") {
      const b = await readBody(req);
      const text = String(b.text || "").slice(0, 2000);
      if (!text.trim()) return send(res, 400, { error: "회신 내용을 적어 주세요" });
      return send(res, 200, await ai.classifyReply(text));
    }
    if (p === "/api/case" && req.method === "POST") { const b = await readBody(req); return send(res, 200, view(newCase(b.preset))); }
    const m = p.match(/^\/api\/case\/([0-9a-f]{12})(\/.*)?$/);
    if (m) {
      const c = cases.get(m[1]);
      const sub = m[2] || "";
      if (!c && sub !== "/import") return send(res, 404, { error: "사례가 없어요 (서버가 다시 시작돼 메모리가 초기화됐을 수 있어요). 새로 만들거나 내보낸 파일을 불러와 주세요." });
      if (!sub && req.method === "GET") return send(res, 200, view(c));
      if (sub === "/events" && req.method === "POST") {
        const b = await readBody(req);
        const evs = Array.isArray(b.events) ? b.events : [b];
        for (const e of evs) {
          if (!isDate(e.date) || !["ceo", "agency", "approve", "sign", "info_reply", "correction"].includes(e.kind)) return send(res, 400, { error: "사건 형식이 맞지 않아요" });
          c.events.push({ date: e.date, kind: e.kind, p: e.p || {} });
        }
        if (b.advance_clock && evs.length) { const last = evs.map(e => e.date).sort().pop(); if (last > c.clock) c.clock = last; }
        return send(res, 200, view(c));
      }
      const del = sub.match(/^\/events\/(\d+)$/);
      if (del && req.method === "DELETE") { c.events.splice(+del[1], 1); return send(res, 200, view(c)); }
      if (sub === "/clock" && req.method === "POST") { const b = await readBody(req); if (!isDate(b.clock)) return send(res, 400, { error: "날짜는 2026-07-01 ~ 2026-09-xx" }); c.clock = b.clock; return send(res, 200, view(c)); }
      if (sub === "/opts" && req.method === "POST") { const b = await readBody(req); for (const k of Object.keys(engine.DEFAULT_OPTS)) if (k in b) c.opts[k] = b[k]; return send(res, 200, view(c)); }
      if (sub === "/export" && req.method === "GET") return send(res, 200, { format: "w02-case/v1", version: DATA.version, exported: new Date().toISOString(), case: c, result: engine.run(c) });
      if (sub === "/import" && req.method === "POST") {
        const b = await readBody(req); const src = b.case || b;
        if (!Array.isArray(src.events)) return send(res, 400, { error: "내보낸 사례 파일이 아니에요" });
        const n = newCase(); Object.assign(n, { title: src.title || "불러온 사례", events: src.events, opts: src.opts || {}, clock: isDate(src.clock) ? src.clock : "2026-07-01" });
        return send(res, 200, view(n));
      }
      const aim = sub.match(/^\/ai\/(AI-[34567])$/);
      if (aim && req.method === "POST") {
        const b = await readBody(req); const r = engine.run(c);
        const { facts, fallback } = artifact(aim[1], r, b);
        return send(res, 200, { role: aim[1], facts, ...(await ai.write(aim[1], facts, fallback)) });
      }
      return send(res, 404, { error: "없는 경로" });
    }
    // 정적 파일
    let file = path.normalize(path.join(PUBLIC, p === "/" ? "index.html" : p));
    if (!file.startsWith(PUBLIC)) return send(res, 403, "forbidden", "text/plain");
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, "index.html");
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || "application/octet-stream");
  } catch (e) {
    return send(res, 500, { error: "서버 오류", detail: String(e.message || e).slice(0, 200) });
  }
});

const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0"; // axhub 에서는 0.0.0.0 (1-2). 로컬 테스트는 HOST=127.0.0.1
server.listen(PORT, HOST, () => console.log(`W02 운영 시스템 ${DATA.version} · http://${HOST}:${PORT} · AI: ${ai.status().configured ? "Gemini " + ai.status().model : "키 없음(규칙 기반 대체)"}`));
