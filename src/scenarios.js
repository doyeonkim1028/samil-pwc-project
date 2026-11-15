'use strict';
// 시연 사례 사건 목록 (연습·재현·회귀 검증용). 본 시연은 화면에서 직접 입력하는 걸 권해요.
const A = (userId, role) => ({ userId, role });
const SS1 = A('SS1', 'sales_support'); const SS2 = A('SS2', 'sales_support'); const EX = A('EX1', 'sales_exec');
const FN = A('FN2', 'finance'); const AC = A('AC1', 'accounting'); const S2 = A('S21', 'sales2'); const EXT = A('EXT', 'external');
const G = 'G:D-011,D-024,D-037';
const K = (ag) => `${G}#${ag}`; // 가게별 소명(v0.13)
const confirmAll = (mock = 'full') => ['D-011', 'D-024', 'D-037'].flatMap((ag) => [e('INQUIRY_REPLY', EXT, { caseKey: K(ag), mockId: mock }), e('JUDGE_INQUIRY', SS1, { caseKey: K(ag), decision: 'confirm' })]);
const e = (type, actor, payload = {}) => ({ type, actor, payload });
const day = (n) => Array.from({ length: n }, () => e('ADVANCE_DAY', SS1));

const TEAM_UNITS = '__TEAM__'; // 서버·테스트에서 단독 단위 목록으로 바꿔요

function opening() {
  return [
    e('RUN_CYCLE', SS1, { period: '2026-06' }),
    e('REGISTRY_CHECK', SS2, { mockId: 'same_all' }),
    e('SEND_INQUIRY', SS1, { unitKey: G }),
    e('HOLD_NOTICE', S2, { unitKey: G }),
    e('APPROVE_BATCH', SS2, { unitKeys: TEAM_UNITS }),
    e('FIN_WARNING', FN, { targets: ['D-024', 'D-037', 'D-011'], excluded: [], added: [] }),
    e('SALES2_OPINION', S2, { reviewId: 'REV-002', text: '세 곳은 주문 상위라 다음 회차부터 단계적으로 조정하길 권해요.' }),
    ...day(3), // 07-06
    e('PAY_REGULAR', AC),
  ];
}

const SCENARIOS = {
  normal: {
    label: '정상 사례 — 6월 회차 처음부터 끝까지',
    events: () => [
      ...opening(),
      ...day(2), // 07-08
      ...confirmAll(),
      e('HISTORY_REPLY', SS1, { mockId: 'no_change' }),
      e('CAUSE_REPLY', SS2, { cause: 'unaware', text: '거래처 단위로만 심사해 합계를 볼 수단이 없었어요.' }),
      e('CRITERIA_DECISION', EX, { reviewId: 'REV-002', decision: 'change_next', reason: '이번 회차는 유지하고 7월 회차부터 기준 조정' }),
      e('APPROVE', EX, { unitKey: G, decision: 'approve' }),
      e('POST_REVIEW_DECISION', EX, { decision: 'ratify', reason: '시스템 한계로 확인, 소명 확인됨' }),
      e('POST_REVIEW_FIN_CHECK', FN, { decision: 'confirm' }),
      ...day(2), // 07-10
      e('PAY_EXTRA', AC),
    ],
  },
  change: {
    label: '변경 사례 — 원가 상승·과거 이력·주소 정정',
    events: () => [
      ...opening(),
      e('MARGIN_CHANGE', FN, { product: 'PL-06', deltaPp: -2 }),
      ...day(2),
      e('HISTORY_REPLY', SS1, { mockId: 'd024_addr_0401' }),
      e('INQUIRY_REPLY', EXT, { caseKey: K('D-024'), mockId: 'registry_error' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: K('D-024'), decision: 'registry_error' }),
      e('CHANGE_REQUEST', SS2, { agency: 'D-024', field: 'address', value: '성남시 판교로 55', evidence: 'addr_proof', source: K('D-024'), reason: '소명 회신에서 확인된 등록정보 오류' }),
      e('CHANGE_APPROVE', FN, { changeId: 'CHG-004', decision: 'approve' }),
    ],
  },
  identity: {
    label: '동명이인 사례 — D-024 대표는 다른 사람이지만 주소·자금 연결이 남음 → 실제 운영자 확인 → 같은 운영자 → 감사 의뢰, 그룹 기준 유지',
    events: () => [
      e('RUN_CYCLE', SS1, { period: '2026-06' }),
      e('REGISTRY_CHECK', SS2, { mockId: 'diff_024' }),
      e('IDENTITY_APPROVE', FN, { changeId: 'IDN-001', decision: 'approve' }),
      e('INQUIRY_REPLY', EXT, { caseKey: 'D:D-024', mockId: 'owner_same' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: 'D:D-024', decision: 'same_owner' }),
    ],
  },
  info: {
    label: '정보 부족·거절 사례 — D-024만 납부 경위 누락 → 보완 미제출 → 재요청 → 불충분 → 두 곳만 일부 승인',
    events: () => [
      ...opening(),
      ...day(2), // 07-08
      e('INQUIRY_REPLY', EXT, { caseKey: K('D-011'), mockId: 'full' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: K('D-011'), decision: 'confirm' }),
      e('INQUIRY_REPLY', EXT, { caseKey: K('D-037'), mockId: 'full' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: K('D-037'), decision: 'confirm' }),
      e('INQUIRY_REPLY', EXT, { caseKey: K('D-024'), mockId: 'missing_one' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: K('D-024'), decision: 'supplement' }),
      ...day(4), // 보완 기한 07-13 지남 → 미회신
      e('RESEND_INQUIRY', SS1, { caseKey: K('D-024') }),
      e('INQUIRY_REPLY', EXT, { caseKey: K('D-024'), mockId: 'insufficient' }),
      e('JUDGE_INQUIRY', SS1, { caseKey: K('D-024'), decision: 'insufficient', reason: '"완전히 독립된 회사"라는 주장과 남의 통장으로 낸 물건값이 맞지 않고 납부 경위 설명이 없어요' }),
      e('APPROVE', EX, { unitKey: G, decision: 'partial', agencies: ['D-011', 'D-037'], reason: '소명 확인된 두 곳만 승인, D-024는 다음 회차까지 보류' }),
      ...day(2), // 07-16
      e('PAY_EXTRA', AC),
    ],
  },
};

function list() { return Object.entries(SCENARIOS).map(([k, x]) => [k, x.label]); }

function build(name, upTo, teamKeys) {
  if (name === 'empty') return [];
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`시나리오 없음: ${name}`);
  let evs = sc.events();
  if (typeof upTo === 'number') evs = evs.slice(0, upTo);
  const keys = teamKeys || require('./teamkeys')();
  return evs.map((x) => (x.payload.unitKeys === TEAM_UNITS ? { ...x, payload: { unitKeys: keys } } : x));
}

module.exports = { list, build, SCENARIOS };
