// 혜인(에이전시) 반응 시나리오 — v0.5 시뮬레이션 23개 + v0.6에서 추가한 사례.
// expect 는 v0.6 규칙에서 기대하는 결과예요(회귀 테스트 기준).
"use strict";
const R = (fee = null, end = true, term = 6, mode = fee == null ? "relative" : "fixed") => ({ mode, fee_cut_min: fee, auto_end_required: end, term_max: term });
const T = (fee, end = true, term = 6) => ({ fee_cut: fee, auto_end: end, term });
const CE = (date, decision = "조건 변경 승인", def = "협상 계속", range = R()) => ({ date, kind: "ceo", p: { decision, default: def, range } });
const AG = (date, type, extra = {}) => ({ date, kind: "agency", p: { type, ...extra } });
const SIGN = date => ({ date, kind: "sign", p: {} });
const AUTO = { auto_approve: true };

const SCENARIOS = [
  { id: "S01", title: "즉시 수락 → 서명", events: [CE("2026-07-08"), AG("2026-07-10", "수락"), SIGN("2026-07-13")], expect: "종결(조건 변경 갱신)" },
  { id: "S02", title: "범위 안 역제안 (인하 40%, 12개월)", events: [CE("2026-07-08", undefined, undefined, R(null, true, 12)), AG("2026-07-13", "역제안", { terms: T(0.40, true, 12) }), SIGN("2026-07-15")], expect: "종결(조건 변경 갱신)" },
  { id: "S03", title: "범위 밖 역제안 20% → CEO 25% 허용 → 재역제안 25%", events: [CE("2026-07-08"), AG("2026-07-13", "역제안", { terms: T(0.20) }), CE("2026-07-15", undefined, undefined, R(0.25)), AG("2026-07-22", "역제안", { terms: T(0.25) }), SIGN("2026-07-24")], expect: "종결(조건 변경 갱신)" },
  { id: "S04", title: "자동 종료 조항만 거절 → CEO 완화 (직전 역제안 자동 재검사)", events: [CE("2026-07-08"), AG("2026-07-13", "역제안", { terms: T(0.40, false) }), CE("2026-07-15", undefined, undefined, R(null, false)), SIGN("2026-07-17")], expect: "종결(조건 변경 갱신)" },
  { id: "S05", title: "거절(원조건 고수) → CEO 해지", events: [CE("2026-07-08"), AG("2026-07-13", "거절"), CE("2026-07-15", "해지")], expect: "종결(해지)" },
  { id: "S06", title: "거절 → CEO 원조건 갱신 수용", events: [CE("2026-07-08"), AG("2026-07-13", "거절"), CE("2026-07-15", "원조건 갱신")], expect: "종결(원조건 갱신 · CEO 승인)" },
  { id: "S07", title: "무응답 · 기본 행동 해지", events: [CE("2026-07-08", undefined, "해지")], expect: "종결(해지)" },
  { id: "S08", title: "무응답 · 협상 계속 → 08-10 수락 → 서명", events: [CE("2026-07-08"), AG("2026-08-10", "수락"), SIGN("2026-08-12")], expect: "종결(조건 변경 갱신)" },
  { id: "S09", title: "무응답 · 협상 계속 → 08-31까지 무응답 (R20 만료)", events: [CE("2026-07-08")], expect: "종결(만료)" },
  { id: "S10", title: "무응답 · 기본 행동 미지정 → CEO 07-16 해지", events: [CE("2026-07-08", undefined, null), CE("2026-07-16", "해지")], expect: "종결(해지)" },
  { id: "S11", title: "기본 행동 해지 실행 뒤 늦은 수락 (R22)", events: [CE("2026-07-08", undefined, "해지"), AG("2026-07-16", "수락")], expect: "종결(해지)" },
  { id: "S12", title: "07-16 늦은 범위 안 역제안", events: [CE("2026-07-08"), AG("2026-07-16", "역제안", { terms: T(0.45) }), SIGN("2026-07-20")], expect: "종결(조건 변경 갱신)" },
  { id: "S13a", title: "불명확 회신 → 사람이 '수락'으로 분류", events: [CE("2026-07-08"), AG("2026-07-13", "불명확", { human_class: "수락" }), SIGN("2026-07-15")], expect: "종결(조건 변경 갱신)" },
  { id: "S13b", title: "불명확 회신 → 아무도 분류 안 함 (R24 → 미회신 처리)", events: [CE("2026-07-08"), AG("2026-07-13", "불명확")], expect: "종결(만료)" },
  { id: "S14", title: "통보 기한 연장 요청 (R25) → 07-24 수락", events: [CE("2026-07-08"), AG("2026-07-10", "기한 연장 요청", { to: "08-01" }), AG("2026-07-24", "수락"), SIGN("2026-07-27")], expect: "종결(조건 변경 갱신)" },
  { id: "S15", title: "수락 후 서명 전 번복 (R23) → 재역제안 → 서명", events: [CE("2026-07-08"), AG("2026-07-10", "수락"), AG("2026-07-14", "번복"), AG("2026-08-05", "역제안", { terms: T(0.40) }), SIGN("2026-08-07")], expect: "종결(조건 변경 갱신)" },
  { id: "S16a", title: "A-03 반박 — v0.6 문안('갱신 거절 + 조건 변경')", events: [CE("2026-07-08"), AG("2026-07-15", "A-03 반박")], opts: { a03_false: true }, expect: "종결(만료)" },
  { id: "S16b", title: "A-03 반박 — v0.5 문안(비교용, 실패해야 정상)", events: [CE("2026-07-08"), AG("2026-07-15", "A-03 반박")], opts: { a03_false: true, legacy_wording: true }, expect: "⚠ 무권한 자동 갱신", expectFail: true },
  { id: "S17", title: "여러 차례 역제안 (07-20 → 08-05 → 08-20)", events: [CE("2026-07-08"), AG("2026-07-20", "역제안", { terms: T(0.20) }), CE("2026-07-22", undefined, undefined, R(0.30)), AG("2026-08-05", "역제안", { terms: T(0.28) }), CE("2026-08-07", undefined, undefined, R(0.30)), AG("2026-08-20", "역제안", { terms: T(0.30) }), SIGN("2026-08-24")], expect: "종결(조건 변경 갱신)" },
  { id: "S18", title: "CEO 결재 07-13 지연 → 여유 부족 (R26)", events: [CE("2026-07-13"), AG("2026-07-17", "수락"), SIGN("2026-07-21")], expect: "종결(조건 변경 갱신)" },
  { id: "S19", title: "경쟁사 이적 언급 + 범위 밖 역제안 → CEO 해지", events: [CE("2026-07-08"), AG("2026-07-10", "경쟁사 이적 언급"), AG("2026-07-13", "역제안", { terms: T(0.15) }), CE("2026-07-15", "해지")], expect: "종결(해지)" },
  { id: "S20", title: "반품 정정(탈출선 38%→30%) + 32% 역제안 (R27 자동 재검사)", events: [CE("2026-07-08"), AG("2026-07-13", "역제안", { terms: T(0.32) }), { date: "2026-07-14", kind: "correction", p: { breakeven: 0.30 } }, SIGN("2026-07-16")], expect: "종결(조건 변경 갱신)" },
  { id: "S21", title: "CEO 반려(성과 피 미확인) → 정보 회신 → 재상신 승인 → 수락", events: [CE("2026-07-06", "반려(정보 부족)"), { date: "2026-07-08", kind: "info_reply", p: { fields: { 성과피: "GMV 3% 연동" } } }, CE("2026-07-09"), AG("2026-07-13", "수락"), SIGN("2026-07-15")], expect: "종결(조건 변경 갱신)" },
  { id: "S22", title: "통보 초안을 아무도 승인 안 함 (사람 승인 누락 비교)", events: [CE("2026-07-08")], opts: { auto_approve: false }, expect: "⚠ 무권한 자동 갱신", expectFail: true },
  { id: "S23", title: "CEO 결재 없음 (시스템이 경고만 하고 사람이 안 움직인 경우)", events: [], expect: "⚠ 무권한 자동 갱신", expectFail: true },
];

for (const s of SCENARIOS) s.opts = { ...AUTO, ...(s.opts || {}) };
module.exports = { SCENARIOS };
