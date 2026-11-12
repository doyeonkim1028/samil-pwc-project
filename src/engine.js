// W02 전속계약 운영 엔진 — 흐름 v0.6 (docs/w02_system_flow.md R1~R27)
// 사건 목록을 날짜순으로 다시 재생해서 상태를 만들어요(같은 입력 → 같은 결과).
// AI 결과(AI-1 분류 등)는 사건을 넣을 때 서버가 붙여 두고, 엔진은 그 값을 그대로 읽어요.
"use strict";
const DATA = require("../data/app_data.json");

// ── 날짜 (UTC, 영업일 월~금 — A05) ──
const P = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const S = d => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 864e5);
const isBD = d => { const w = d.getUTCDay(); return w >= 1 && w <= 5; };
const addBd = (d, n) => { const st = n >= 0 ? 1 : -1; while (n) { d = addDays(d, st); if (isBD(d)) n -= st; } return d; };
const bdBetween = (a, b) => { let n = 0, d = a; while (d < b) { d = addDays(d, 1); if (isBD(d)) n++; } return n; };
const same = (a, b) => a.getTime() === b.getTime();
const md = s => s.slice(5);
const pct = x => `${Math.round(x * 100)}%`;

const AS_OF = P("2026-07-01"), BOARD = P(DATA.board_date), DEADLINE = P(DATA.contract.notice_deadline), EXPIRY = P(DATA.contract.expiry);
const END = addBd(EXPIRY, 1);
const INF = Object.fromEntries(DATA.influencers.map(i => [i.id, i]));
const HEYIN = INF["INF-001"];
const BREAKEVEN = DATA.breakeven.fee_cut; // 적자 탈출선 ≈ 38.0% (반올림하지 않음 — 반올림하면 탈출선에서 ROAS가 -0.00이 돼요)

const DEFAULT_OPTS = {
  buffer_bd: 3,          // R18 에이전시 회신 = 07-17 − N영업일
  info_bd: 4,            // R18 정보 회신 = 접수 + M영업일
  min_window_bd: 2,      // R26 여유 부족 기준
  short_window_bd: 5,    // R26 새 회신 기한 = 통보일 + 5영업일
  review_rank: 3,        // R3 집행 비중 상위 N
  plan_cut_ratio: 0.5,   // R19 축소 비율
  plan_roas_ok: 1.0,     // R19 승인 기준
  auto_approve: false,   // 시나리오 검증용: 발송 초안을 같은 날 계약 담당이 승인한 것으로 처리
  legacy_wording: false, // v0.5 문안(조건 변경 통보만) — 비교용
  a03_false: false,      // 상대가 '조건 변경 통보 ≠ 갱신 거절'로 해석
};

// 새 조건(고정 피 인하율 cut)일 때 혜인 실질 ROAS — 표본 시뮬레이션 (A-02)
function heyinRoasWith(cut) {
  const x = cut * HEYIN.influencer_fee;
  return (HEYIN.contribution_profit + x) / (HEYIN.marketing_spend - x);
}

function run(caseObj, untilStr) {
  const opts = { ...DEFAULT_OPTS, ...(caseObj.opts || {}) };
  const until = P(untilStr || caseObj.clock || S(END));
  const st = {
    state: "통보 접수", notices: [], drafts: [], tasks: [], log: [], issues: [],
    ceo: null, breakeven: BREAKEVEN, replyDue: addBd(DEADLINE, -opts.buffer_bd), infoDue: addBd(AS_OF, opts.info_bd),
    awaitCeo: null, lastCounter: null, agreed: null, info: {}, snapshot: 1,
    plans: Object.fromEntries(DATA.plans.map(p => [p.id, { ...p, status: p.influencer_id === "INF-001" ? "계약 연동 보류" : "대기", decided: null, approved_amount: null, reason: "" }])),
    reviewTargets: [], ended: false,
  };
  let taskSeq = 0;
  const L = (d, actor, rule, text) => st.log.push({ date: S(d), actor, rule, text });
  const T = (d, owner, title, due, rule, kind = "작업") => { const t = { id: ++taskSeq, created: S(d), owner, title, due: due ? S(due) : null, rule, kind, status: "열림" }; st.tasks.push(t); return t; };
  const closeTasks = (pred, d) => st.tasks.filter(t => t.status === "열림" && pred(t)).forEach(t => { t.status = "완료"; t.closed = S(d); });
  const I = (level, code, text) => st.issues.push({ level, code, text });
  const isFinal = () => st.state.startsWith("종결");
  const sentKinds = () => st.notices.map(n => n.kind);
  const proposalWording = () => (opts.legacy_wording ? "조건 변경 통보" : "갱신 거절 + 조건 변경 통보");

  function validNoticeBy(d) {
    const ok = opts.a03_false ? ["해지 통보", "갱신 거절 + 조건 변경 통보"] : ["조건 변경 통보", "해지 통보", "갱신 거절 + 조건 변경 통보"];
    return st.notices.some(n => P(n.date) <= d && ok.includes(n.kind));
  }
  function draft(d, kind, facts = {}) {
    if (st.drafts.some(x => x.kind === kind && x.status === "승인 대기")) return;
    const x = { id: `${kind}@${S(d)}`, kind, created: S(d), status: "승인 대기", approver: "계약 담당", facts };
    st.drafts.push(x);
    L(d, "AI", "AI-5", `${kind} 초안 작성 → 계약 담당 발송 승인 대기`);
    if (opts.auto_approve) approve(d, kind, "자동(시나리오 검증)");
  }
  function approve(d, kind, by = "계약 담당") {
    const x = st.drafts.find(y => y.kind === kind && y.status === "승인 대기");
    if (!x) { L(d, "사람", "", `승인할 '${kind}' 초안이 없음 — 기록만`); return; }
    x.status = "발송"; x.sent = S(d);
    const conflict = { "해지 통보": ["합의 확정 통보"], "합의 확정 통보": ["해지 통보"] };
    for (const k of sentKinds()) if ((conflict[kind] || []).includes(k)) I("FAIL", "I4", `충돌 통보: '${k}' 뒤에 '${kind}'`);
    st.notices.push({ date: S(d), kind, approver: by });
    L(d, "사람", "R13", `📨 ${kind} 발송 — ${by} 승인 [모의 발송]`);
    onSent(d, kind, x.facts);
  }
  function onSent(d, kind) {
    if (kind === proposalWording()) {
      const win = bdBetween(d, st.replyDue);
      if (win < opts.min_window_bd) {
        const nd = addBd(d, opts.short_window_bd);
        I("WARN", "R26", `여유 부족: 통보일 기준 회신까지 ${win}영업일 → 새 회신 기한 ${md(S(nd))}`);
        L(d, "시스템", "R26", `여유 부족(${win}영업일) → 회신 기한 ${md(S(st.replyDue))} → ${md(S(nd))}, 무응답 기본 행동도 그날`);
        st.replyDue = nd;
      }
      st.state = "회신 대기";
      L(d, "시스템", "R7", `권리 보전: '${kind}' 발송 완료 · 회신 기한 ${md(S(st.replyDue))}`);
    }
    if (kind === "해지 통보") { st.state = "종결(해지)"; closeTasks(() => true, d); settlePlans(d, "계약 해지"); }
    if (kind === "합의 확정 통보") { st.state = "서명 대기"; T(d, "계약 담당", "서명 완료 기록 (R23)", addBd(d, 3), "R23"); }
  }
  function inRange(t) {
    const r = st.ceo.range, bad = [];
    const min = r.mode === "relative" ? st.breakeven : r.fee_cut_min;
    if (t.fee_cut == null || t.fee_cut < min) bad.push(`인하 ${t.fee_cut == null ? "?" : pct(t.fee_cut)} < 최소 ${pct(min)}`);
    if (r.auto_end_required && !t.auto_end) bad.push("자동 종료 조항 거절");
    if (t.term > r.term_max) bad.push(`기간 ${t.term}개월 > 최대 ${r.term_max}개월`);
    return bad;
  }
  function proposalTerms() {
    const r = st.ceo.range;
    return { fee_cut: r.mode === "relative" ? st.breakeven : r.fee_cut_min, auto_end: true, term: Math.min(6, r.term_max) };
  }
  function checkTerms(d, t, source) {
    const bad = inRange(t);
    if (!bad.length) {
      st.agreed = t;
      L(d, "시스템", "R10", `${source} 조건이 CEO 승인 범위 안 (인하 ${pct(t.fee_cut)}, ${t.auto_end ? "자동 종료 포함" : "자동 종료 없음"}, ${t.term}개월) → 합의`);
      draft(d, "합의 확정 통보", { terms: t });
      return;
    }
    st.lastCounter = t;
    st.state = "재상신"; st.awaitCeo = d;
    L(d, "시스템", "R10", `${source} 조건이 범위 밖: ${bad.join("; ")} → CEO 긴급 재상신`);
    T(d, "CEO", `역제안 재검토: ${bad.join("; ")}`, null, "R10", "결재");
  }
  function decidePlan(d, p, why) {
    const inf = INF[p.influencer_id];
    let roas = inf.real_roas, basis = "스냅샷 실질 ROAS";
    if (p.influencer_id === "INF-001") {
      if (st.state === "종결(해지)" || why === "계약 해지") { p.status = "부결"; p.reason = "전속계약 해지 (R5)"; p.decided = S(d); p.approved_amount = 0; return; }
      if (!isFinal() && st.state !== "서명 대기") { p.status = "부결"; p.reason = "07-17까지 계약 미종결 → 자동 확정 방지 (R5)"; p.decided = S(d); p.approved_amount = 0; return; }
      if (st.agreed) { roas = heyinRoasWith(st.agreed.fee_cut); basis = `새 조건(인하 ${pct(st.agreed.fee_cut)}) 시뮬레이션 ROAS`; }
    }
    if (roas < 0) { p.status = "부결"; p.approved_amount = 0; }
    else if (roas < opts.plan_roas_ok) { p.status = `축소 승인(${pct(opts.plan_cut_ratio)})`; p.approved_amount = Math.round(p.requested * opts.plan_cut_ratio); }
    else { p.status = "승인"; p.approved_amount = p.requested; }
    p.reason = `${basis} ${roas.toFixed(2)} → R19`; p.decided = S(d);
  }
  function settlePlans(d, why) {
    for (const p of Object.values(st.plans)) if (p.influencer_id === "INF-001" && !p.decided && why === "계약 해지") decidePlan(d, p, why);
  }

  // ── 사건 처리 ──
  const H = {
    ceo(d, e) {
      st.awaitCeo = null; closeTasks(t => t.owner === "CEO" && t.kind === "결재", d);
      const p = e.p; L(d, "사람", "E4", `CEO 결정 [모의]: ${p.decision}${p.default !== undefined && p.decision === "조건 변경 승인" ? ` · 무응답 시 ${p.default || "미지정"}` : ""}`);
      if (p.decision === "반려(정보 부족)") {
        st.state = "정보 확인 중";
        T(d, "계약 담당", "확인 요청 재발송: 계약 원문·성과 피 정산조건 (R8)", addBd(d, 2), "R8");
        L(d, "AI", "AI-2", "반려 사유(정보 부족) → 확인 요청 항목 작성: 계약 원문, 성과 피 정산조건");
        return;
      }
      if (p.decision === "해지") { draft(d, "해지 통보"); if (!opts.auto_approve) st.state = "해지 통보 승인 대기"; return; }
      if (p.decision === "원조건 갱신") { st.state = "종결(원조건 갱신 · CEO 승인)"; st.ceo = { renew_ok: true }; closeTasks(() => true, d); return; }
      const r = p.range || {};
      st.ceo = { range: { mode: r.mode || "relative", fee_cut_min: r.fee_cut_min ?? st.breakeven, auto_end_required: r.auto_end_required ?? true, term_max: r.term_max ?? 6 }, default: p.default ?? null };
      L(d, "시스템", "R10", `승인 범위 저장: 최소 인하 ${st.ceo.range.mode === "relative" ? `탈출선 이상(현재 ${pct(st.breakeven)})` : pct(st.ceo.range.fee_cut_min)}, ${st.ceo.range.auto_end_required ? "자동 종료 필수" : "자동 종료 선택"}, 최대 ${st.ceo.range.term_max}개월`);
      const sent = sentKinds().some(k => k === proposalWording() || k === "조건 변경 통보");
      if (sent && ["재상신", "회신 대기", "협상 중"].includes(st.state)) {
        st.state = d > st.replyDue ? "협상 중" : "회신 대기";
        L(d, "시스템", "R10", "범위 재설정 → 협상 재개");
        if (st.lastCounter) { const c = st.lastCounter; st.lastCounter = null; checkTerms(d, c, "직전 역제안"); }
        return;
      }
      draft(d, proposalWording(), { terms: proposalTerms() });
      if (!opts.auto_approve) st.state = "통보 승인 대기";
    },
    approve(d, e) { approve(d, e.p.kind, e.p.by || "계약 담당"); },
    sign(d) {
      if (st.state !== "서명 대기") { L(d, "사람", "R23", "서명 기록 요청 — 서명 대기 상태가 아니라 기록만"); return; }
      st.state = "종결(조건 변경 갱신)"; closeTasks(() => true, d);
      L(d, "사람", "R23", `계약 담당 서명 완료 기록 → 새 조건 확정 (인하 ${pct(st.agreed.fee_cut)}, ${st.agreed.term}개월, 자동 종료 ${st.agreed.auto_end ? "포함" : "없음"})`);
      T(d, "재무", `예산 재배분: 혜인 고정 피 ${pct(st.agreed.fee_cut)} 인하분을 기안 재심사(실질 ROAS 순)에 반영 (R11) — 표본 비율 기준, 금액 환산은 가정 A-02`, addBd(d, 5), "R11");
      if (st.agreed.auto_end) L(d, "시스템", "R4", "새 계약에 만료 시 자동 종료 조항 포함 — 다음 해 자동 갱신 재발 방지");
      T(d, "물류·CS", "혜인 캠페인 반품률 모니터링: 기준 8% 초과 시 성과 피 보류 (R12)", null, "R12");
    },
    info_reply(d, e) {
      Object.assign(st.info, e.p.fields || {});
      closeTasks(t => t.rule === "R8", d);
      L(d, "에이전시", "E2", `정보 회신 [모의]: ${Object.keys(e.p.fields || {}).join(", ") || "내용 없음"}`);
      if (st.state === "정보 확인 중") { st.state = "상신"; st.awaitCeo = d; L(d, "AI", "AI-4", "보완된 정보로 결재 문서 갱신 → CEO 재상신"); T(d, "CEO", "보완 정보 반영 재상신 결재", null, "R8", "결재"); }
    },
    correction(d, e) {
      const old = st.breakeven; st.breakeven = e.p.breakeven; st.snapshot++;
      L(d, "시스템", "E3", `데이터 정정 → 스냅샷 v${st.snapshot}: 적자 탈출선 ${pct(old)} → ${pct(st.breakeven)}`);
      L(d, "AI", "AI-6", `변경 영향: 탈출선 ${old > st.breakeven ? "하락" : "상승"} → 진행 중 결재·제안의 범위 검사 기준이 바뀜`);
      if (st.ceo && st.ceo.range) {
        if (st.ceo.range.mode === "relative") {
          L(d, "시스템", "R27", `승인 범위가 '탈출선 이상'이라 자동으로 ${pct(st.breakeven)} 적용 · CEO 알림`);
          T(d, "CEO", `알림: 탈출선 정정 ${pct(old)} → ${pct(st.breakeven)} (승인 범위 자동 반영)`, null, "R27", "알림");
          if (st.state === "재상신" && st.lastCounter && !inRange(st.lastCounter).length) { const c = st.lastCounter; st.lastCounter = null; st.awaitCeo = null; closeTasks(t => t.rule === "R10", d); st.state = d > st.replyDue ? "협상 중" : "회신 대기"; checkTerms(d, c, "직전 역제안(정정 후 재검사)"); }
        } else {
          L(d, "시스템", "R27", "승인 범위가 고정값이라 그대로 유지 → CEO 재승인 요청");
          T(d, "CEO", `재승인 요청: 탈출선 정정 ${pct(old)} → ${pct(st.breakeven)}, 고정 범위 ${pct(st.ceo.range.fee_cut_min)} 유지 여부`, null, "R27", "결재");
        }
      }
    },
    agency(d, e) {
      const p = e.p, type = p.type, ai = p.ai || {};
      L(d, "에이전시", "E5", `회신 도착 [모의]${p.text ? `: "${p.text}"` : ""}`);
      L(d, "AI", "AI-1", `분류: ${type}${p.terms ? ` · 인하 ${p.terms.fee_cut == null ? "?" : pct(p.terms.fee_cut)}, ${p.terms.auto_end ? "자동 종료 수용" : "자동 종료 거절"}, ${p.terms.term}개월` : ""}${ai.mode ? ` (${ai.mode === "gemini" ? "Gemini" : "규칙 기반 대체"}${ai.confirmed ? " · 계약 담당 확인" : ""})` : ""}`);
      if (sentKinds().includes("해지 통보") && ["수락", "역제안"].includes(type)) {
        L(d, "시스템", "R22", "해지 통보 이후 회신 → '신규 계약 제안'으로 분류, 계약 상태 유지");
        T(d, "CEO", "참고: 해지 통보 뒤 에이전시 신규 계약 제안 도착 (R22)", null, "R22", "알림"); return;
      }
      if (type === "번복") {
        if (st.state === "서명 대기") {
          st.state = d > st.replyDue ? "협상 중" : "회신 대기"; st.agreed = null;
          closeTasks(t => t.rule === "R23", d);
          L(d, "시스템", "R23", "서명 전 번복 → 협상 재개");
          T(d, "CEO", "보고: 합의 후 서명 전 번복 — 협상 재개", null, "R23", "알림");
        } else if (st.state === "종결(조건 변경 갱신)") {
          L(d, "시스템", "R23", "서명 뒤 번복 → 계약 위반 가능성, 시스템 범위 밖");
          T(d, "법무", "검토: 서명 완료 계약의 상대방 번복 (R23)", null, "R23");
        } else L(d, "시스템", "", "합의 전 '번복'은 의미 없음 — 기록만");
        return;
      }
      if (type === "불명확") {
        if (p.human_class) { L(d, "사람", "R24", `계약 담당 분류 → ${p.human_class}`); return H.agency(d, { p: { ...p, type: p.human_class, text: "" } }); }
        T(d, "계약 담당", `회신 분류 필요 (R24) — 기한 ${md(S(st.replyDue))}은 그대로`, addBd(d, 1), "R24");
        L(d, "시스템", "R24", "불명확 회신 → 계약 담당 분류 작업 · 회신 기한은 계속 흐름"); return;
      }
      if (type === "기한 연장 요청") {
        L(d, "시스템", "R25", `에이전시가 통보 기한 연장${p.to ? `(${p.to})` : ""} 요청 → 서면 계약 변경 전까지 07-17 유지`);
        T(d, "CEO", `보고: 에이전시 통보 기한 연장 요청${p.to ? ` (${p.to})` : ""} — 서면 변경 전까지 07-17 유지 (R25)`, null, "R25", "알림"); return;
      }
      if (type === "A-03 반박") {
        if (validNoticeBy(d)) L(d, "시스템", "R7", "반박 접수 · 발송한 통보에 '현 조건 갱신 거절'이 포함돼 자동 갱신 아님 → 상태 유지");
        else { L(d, "시스템", "R7", "반박 접수 · 유효한 갱신 거절 통보 없음 → CEO 긴급 재상신"); st.state = "재상신"; st.awaitCeo = d; T(d, "CEO", "긴급: 에이전시가 자동 갱신 주장 — 해지 또는 갱신 거절 통보 결정", null, "R7", "결재"); }
        return;
      }
      if (type === "경쟁사 이적 언급") { L(d, "AI", "AI-7", "협상력 변화 위험 표시 → CEO 참고 보고, 상태 유지"); T(d, "CEO", "참고: 에이전시 경쟁사 이적 언급 (AI-7 위험 표시)", null, "AI-7", "알림"); return; }
      if (!st.ceo || !st.ceo.range || !sentKinds().some(k => k.includes("조건 변경"))) { L(d, "시스템", "", "조건 변경 제안을 보내기 전 회신 → 기록만"); return; }
      if (!["회신 대기", "협상 중", "재상신"].includes(st.state)) { L(d, "시스템", "", `현재 상태(${st.state})에서는 처리할 회신이 아님 → 기록만`); return; }
      closeTasks(t => t.rule === "R24", d);
      if (type === "수락") return checkTerms(d, p.terms || proposalTerms(), "수락");
      if (type === "역제안") { L(d, "AI", "AI-7", `역제안 대응 지원: 승인 범위와 비교, 새 조건 시뮬레이션 ROAS ${heyinRoasWith(p.terms.fee_cut ?? 0).toFixed(2)}`); return checkTerms(d, p.terms, "역제안"); }
      if (type === "거절") { st.state = "재상신"; st.awaitCeo = d; L(d, "시스템", "R15", "원조건 고수 → CEO 긴급 재상신 (해지 or 원조건 갱신)"); T(d, "CEO", "긴급: 에이전시 거절 — 해지 또는 원조건 갱신 결정", null, "R15", "결재"); }
    },
  };

  // ── 시작 (E1) ──
  const d0 = AS_OF;
  L(d0, "에이전시", "E1", "INF-001 전속계약 갱신 통보 접수 (고정 피 연 28억, 미통보 시 1년 자동 갱신)");
  L(d0, "AI", "AI-1", `통보서 추출: 통보 기한 ${md(DATA.contract.notice_deadline)}, 만료 ${md(DATA.contract.expiry)}, 결재 CEO/이사회 (R1)`);
  L(d0, "시스템", "R18", `내부 기한: 정보 회신 ${md(S(st.infoDue))} · 에이전시 회신 ${md(S(st.replyDue))} · 이사회 지표 ${md(S(addBd(BOARD, -2)))}`);
  L(d0, "시스템", "R5", "하위 기안 PLAN-001~003 '계약 연동 보류'");
  T(d0, "계약 담당", "정보 요청 메일 발송 (계약 원문·성과 피 정산조건) — 회신 기한 " + md(S(st.infoDue)), st.infoDue, "R8");
  st.reviewTargets = DATA.influencers.filter(i => i.spend_rank <= opts.review_rank && i.real_roas < 0).map(i => i.id);
  L(d0, "시스템", "R16", `전체 검토(10명): 집행 비중 ${opts.review_rank}위 이내 + 실질 ROAS < 0 → ${st.reviewTargets.map(id => INF[id].name).join(", ")}`);
  if (st.reviewTargets.includes("INF-005")) T(d0, "계약 담당", "확인 요청: Ava Glow 전속계약 존재·조건 (A-09)", st.infoDue, "R16");
  L(d0, "AI", "AI-3", `혜인: 집행 비중 ${pct(HEYIN.spend_share)}(1위)인데 실질 ROAS ${HEYIN.real_roas.toFixed(2)} · 반품률 ${pct(HEYIN.return_rate)}(업계 8%) — 표본, 순위·방향만`);

  // ── 하루씩 재생 ──
  const events = (caseObj.events || []).map((e, i) => ({ ...e, i })).sort((a, b) => P(a.date) - P(b.date) || a.i - b.i);
  for (let d = AS_OF; d <= until && d <= END; d = addDays(d, 1)) {
    if (same(d, addBd(BOARD, -2))) { L(d, "AI", "AI-3", "이사회 지표: 2026 상반기 GMV +8.1%인데 실질 공헌이익 −40% (표본, 방향·비율)"); T(d, "재무", "이사회 자료에 GMV 옆 실질 공헌이익 추이 병기 → Masil 대표 승인 (R17)", BOARD, "R17"); }
    if (same(d, addBd(AS_OF, 2)) && st.state === "통보 접수") { st.state = "상신"; st.awaitCeo = d; L(d, "AI", "AI-4", "대안 3개(갱신 · 조건 변경 갱신 · 해지) + 추천: 조건 변경 갱신 → CEO 상신"); T(d, "CEO", "INF-001 전속계약 갱신 결재 (R1: 연 10억 초과)", DEADLINE, "R1", "결재"); }
    for (const e of events) if (same(P(e.date), d) && H[e.kind]) H[e.kind](d, e);
    // 기한 감시
    if (same(d, st.infoDue) && st.tasks.some(t => t.rule === "R8" && t.status === "열림")) L(d, "시스템", "R8", "정보 회신 기한 경과 · 미회신 → '가정 기반'(A-01)으로 계속 + 재요청");
    const pendingSend = st.drafts.filter(x => x.status === "승인 대기");
    if (d < DEADLINE) {
      if (st.awaitCeo && same(d, addBd(DEADLINE, -3))) L(d, "시스템", "R6", "D-3: CEO 결재 미완료 → 긴급 상신");
      if (same(d, addBd(DEADLINE, -1))) {
        if (st.awaitCeo) L(d, "시스템", "R6", "D-1: 통보 초안을 붙여 CEO 최종 상신");
        for (const x of pendingSend) L(d, "시스템", "R6", `D-1: '${x.kind}' 초안이 아직 승인 대기 — 오늘 승인해야 기한 안 발송`);
      }
    } else if (!isFinal()) {
      for (const k of [14, 7, 3]) if (same(d, addBd(EXPIRY, -k)) && (st.awaitCeo || ["회신 대기", "협상 중", "재상신", "서명 대기"].includes(st.state))) L(d, "시스템", "R21", `만료 D-${k}: ${st.state}${st.awaitCeo ? " · CEO 결재 대기 → 긴급 상신" : ""}`);
    }
    if (same(d, st.replyDue) && st.state === "회신 대기") {
      const dft = st.ceo && st.ceo.default;
      L(d, "시스템", "R15", `회신 기한 경과 · 미회신 → CEO 사전 승인 기본 행동: ${dft || "미지정"}`);
      if (dft === "해지") draft(d, "해지 통보");
      else if (dft === "협상 계속") { st.state = "협상 중"; L(d, "시스템", "R15", "협상 계속 · 추적 기한 08-31 (통보는 이미 발송돼 자동 갱신 아님)"); }
      else if (dft === "원조건 갱신") { st.state = "종결(원조건 갱신 · CEO 사전 승인)"; closeTasks(() => true, d); }
      else { st.state = "재상신"; st.awaitCeo = d; T(d, "CEO", "긴급: 에이전시 미회신 · 기본 행동 미지정", null, "R15", "결재"); }
    }
    // 기안 결정 (R5·R19): 각 기안 확정기한 하루 전
    for (const p of Object.values(st.plans)) {
      if (!p.decided && same(d, addBd(P(p.deadline), -1))) {
        decidePlan(d, p);
        L(d, "사람", "R19", `기안 ${p.id}(${INF[p.influencer_id].name}) ${p.status} — Masil 대표 결재 [모의] · ${p.reason}`);
      }
    }
    if (same(d, DEADLINE)) {
      const renewOk = (st.ceo && st.ceo.renew_ok) || st.state.includes("원조건 갱신");
      if (!validNoticeBy(d) && !renewOk && !st.state.startsWith("종결(해지)")) {
        I("FAIL", "I1", "07-17까지 유효한 통보 없음 → 승인 없는 자동 갱신(28억)");
        L(d, "시스템", "I1", "⚠ 07-17 경과 · 유효한 통보 없음 → 원조건 1년 자동 갱신");
        st.state = "⚠ 무권한 자동 갱신"; st.ended = true;
      }
      for (const p of Object.values(st.plans)) if (p.deadline === S(d) && !p.decided) I("FAIL", "I2", `${p.id} 보류인 채 확정기한 경과 → 자동 확정`);
    }
    if (same(d, EXPIRY) && !isFinal() && !st.ended) {
      st.state = "종결(만료)"; closeTasks(() => true, d);
      L(d, "시스템", "R20", "08-31 만료 · 합의 없음 → 종결(만료): 전속 해제 기록");
      T(d, "재무", "예산 재배분: 혜인 전속 해제분 (R20·R11)", addBd(d, 5), "R20");
      T(d, "마케팅", "대체 캠페인 검토: 실질 ROAS 상위 인플루언서 중심 (R20) — 포화·표본 한계 확인", addBd(d, 10), "R20");
    }
  }

  // ── 불변 조건 ──
  if (st.notices.some(n => !n.approver)) I("FAIL", "I3", "사람 승인 없는 발송");
  if (st.agreed && st.ceo && st.ceo.range && inRange(st.agreed).length && st.state !== "협상 중") I("FAIL", "I5", "승인 범위 밖 합의");
  const clockAtEnd = until >= END;
  if (clockAtEnd && !isFinal() && !st.ended) I("FAIL", "I6", `멈춘 상태: ${st.state}`);

  const nextDeadlines = [
    { label: "이사회", date: S(BOARD) }, { label: "정보 회신", date: S(st.infoDue) }, { label: "에이전시 회신", date: S(st.replyDue) },
    { label: "통보·기안 확정 기한", date: S(DEADLINE) }, { label: "계약 만료", date: S(EXPIRY) },
  ].map(x => ({ ...x, bd_left: P(x.date) >= until ? bdBetween(until, P(x.date)) : null }));

  return {
    version: DATA.version, clock: S(until > END ? END : until), opts, state: st.state, ceo: st.ceo, breakeven: st.breakeven,
    replyDue: S(st.replyDue), agreed: st.agreed, lastCounter: st.lastCounter, notices: st.notices, drafts: st.drafts,
    tasks: st.tasks, plans: Object.values(st.plans), log: st.log, issues: st.issues, reviewTargets: st.reviewTargets,
    deadlines: nextDeadlines, snapshot: st.snapshot, awaitingCeo: !!st.awaitCeo,
    heyinRoasAgreed: st.agreed ? heyinRoasWith(st.agreed.fee_cut) : null,
  };
}

module.exports = { run, heyinRoasWith, DATA, DEFAULT_OPTS, util: { P, S, addBd, bdBetween } };
