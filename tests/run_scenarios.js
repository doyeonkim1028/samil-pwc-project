'use strict';
// 시연 사례 회귀 검증: node tests/run_scenarios.js (npm test)
const assert = require('assert');
const E = require('../src/engine');
const V = require('../src/view');
const S = require('../src/scenarios');
const { loadBase } = require('../src/data');

const base = loadBase();
const G = 'G:D-011,D-024,D-037';
const A = (userId, role) => ({ userId, role });
let pass = 0; let fail = 0;
function t(name, fn) { try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { fail += 1; console.log(`  ✗ ${name}\n    ${e.message}`); } }
const run = (evs) => { const s = E.replay(base, evs); const v = V.buildView(s, base, { enabled: false }); return { s, v, g: v.units.find((u) => u.isGroup) }; };
const throwsKind = (fn, kind) => { try { fn(); } catch (e) { assert.ok(e instanceof E.RuleError, e.message); assert.strictEqual(e.kind, kind, e.message); return; } assert.fail('오류가 나야 해요'); };

console.log('데이터·규칙');
t('관련자 그룹은 D-011·D-024·D-037 하나(전이 연결)', () => { const r = E.computeGroups(Object.fromEntries(base.agencies.map((a) => [a.id, a]))); assert.deepStrictEqual(r.groups.map((g) => g.key), [G]); });
t('6월 그룹 합계 3,888,097원 → 영업임원', () => { const { g } = run(S.build('normal', 1)); assert.strictEqual(g.sum, 3888097); assert.strictEqual(g.approverRole, 'sales_exec'); });
t('마진 경고선 79.6%, 후보는 세 그룹', () => { const { v } = run(S.build('normal', 1)); assert.strictEqual(Math.round(v.margin.threshold * 1000), 796); assert.deepStrictEqual([...v.margin.candidates].sort(), ['D-011', 'D-024', 'D-037']); });
t('사후 검토 대상 1~5월 15건 22,238,349원', () => { const { v } = run(S.build('normal', 1)); assert.strictEqual(v.postReview.total, 22238349); assert.strictEqual(v.postReview.items.length, 15); });

console.log('정상 사례');
t('정기 37건 33,271,715원, 그룹 3건은 추가 회차 3,888,097원 지급·대사 완료', () => {
  const { s, g } = run(S.build('normal'));
  assert.deepStrictEqual(s.rounds.map((r) => [r.type, r.count, r.total]), [['정기', 37, 33271715], ['추가', 3, 3888097]]);
  assert.ok(g.items.every((i) => i.status === '대사 완료'));
  assert.strictEqual(s.rounds[1].date, '2026-07-10');
});
t('재무팀 경고 → 영업2팀 의견 → 영업임원 "다음 회차부터 변경"', () => { const { s } = run(S.build('normal')); assert.strictEqual(s.reviews[0].status, 'decided'); assert.deepStrictEqual(s.criteria.scheduled.map((x) => x.from), ['2026-07']); });
t('사후 추인 확정 + 통제 예외 기록', () => { const { s } = run(S.build('normal')); assert.strictEqual(s.postReview.finCheck.decision, 'confirm'); assert.strictEqual(s.exceptions[0].total, 22238349); });
t('실패 상태 없음', () => { const { v } = run(S.build('normal')); assert.deepStrictEqual(v.failures, []); });

console.log('변경 사례');
t('원가 상승(PL-06 −2%p) → 경고선 86.7%, 세 그룹 유지(결론 유지)', () => { const { v } = run(S.build('change')); assert.strictEqual(Math.round(v.margin.threshold * 1000), 867); assert.deepStrictEqual([...v.margin.candidates].sort(), ['D-011', 'D-024', 'D-037']); });
t('과거 이력 회신(D-024 04-01)이 등기부와 다름 → 불일치 기록, 등기부 우선이라 22,238,349원 유지', () => { const { s, v } = run(S.build('change')); assert.strictEqual(s.ledger.discrepancies.length, 1); assert.strictEqual(v.postReview.total, 22238349); });
t('D-024 주소 정정 → 원장 v2, 관계 해소 소명, 6월은 변경 전 그룹 유지(R33)', () => { const { s, g } = run(S.build('change')); assert.strictEqual(s.ledger.version, 2); assert.ok(s.cases['D:D-024']); assert.strictEqual(g.key, G); assert.strictEqual(g.sum, 3888097); });

console.log('가게별 소명 (v0.13)');
t('가게마다 걸린 이유에 맞는 증빙만 요청', () => {
  const { s } = run(S.build('normal', 3));
  const n = (ag) => s.cases[`${G}#${ag}`].requiredNames;
  assert.ok(n('D-024').includes('납부 경위 설명서') && !n('D-024').includes('자금 관리 위탁 계약'));
  assert.ok(n('D-037').includes('자금 관리 위탁 계약') && !n('D-037').includes('임대차·전대 계약서'));
  assert.ok(n('D-011').includes('해당 계좌 명의 확인') && n('D-011').includes('임대차·전대 계약서'));
});
t('공동 증빙은 상대 가게가 낸 것도 인정(위탁 계약을 D-011만 제출해도 D-037 충족)', () => {
  const evs = [...S.build('normal', 3),
    { type: 'INQUIRY_REPLY', actor: A('EXT', 'external'), payload: { caseKey: `${G}#D-011`, mockId: 'full' } },
    { type: 'INQUIRY_REPLY', actor: A('EXT', 'external'), payload: { caseKey: `${G}#D-037`, mockId: 'missing_one' } }];
  const { s } = run(evs);
  const an = s.cases[`${G}#D-037`].replies[0].analysis;
  assert.ok(!an.missing.includes('자금 관리 위탁 계약'));
});
t('세 곳 모두 판정 전에는 그룹 결재 불가', () => {
  const all = S.build('normal'); const i = all.findIndex((e) => e.type === 'JUDGE_INQUIRY');
  throwsKind(() => E.tryApply(base, all.slice(0, i + 1), { type: 'APPROVE', actor: A('EX1', 'sales_exec'), payload: { unitKey: G, decision: 'approve' } }), 'rule');
});

console.log('대표자 동일인 (v0.14)');
t('등기부 확인 전에는 그룹 결재 불가(R38)', () => {
  const all = S.build('normal').filter((e) => e.type !== 'REGISTRY_CHECK');
  const i = all.findIndex((e) => e.type === 'APPROVE');
  throwsKind(() => E.tryApply(base, all.slice(0, i), all[i]), 'rule');
});
t('동명이인이어도 주소·자금 연결이 남으면 바로 안 풀림(R41) → 실제 운영자 확인 요청, 6월은 세 곳 3,888,097원 영업임원', () => {
  const { s, v } = run(S.build('identity', 3));
  const g = v.units.find((u) => u.isGroup); assert.strictEqual(g.key, G); assert.strictEqual(g.sum, 3888097); assert.strictEqual(g.approverRole, 'sales_exec'); assert.strictEqual(g.repUnverified, false);
  const c = s.cases['D:D-024']; assert.ok(c && c.identity); assert.strictEqual(c.status, 'requested');
  assert.ok(c.links.some((x) => /주소/.test(x)) && c.links.some((x) => /자금 연결/.test(x)));
  assert.ok(c.requiredNames.includes('실제 운영자·가족 관계 진술서') && c.requiredNames.includes('납부 경위 설명서'));
  assert.strictEqual(v.postReview.total, 15578202); assert.strictEqual(s.ledger.version, 2);
});
t('실제 운영자 같음(가족 명의) → 감사 의뢰, 그룹 기준 계속 유지', () => {
  const { s, v } = run(S.build('identity'));
  assert.strictEqual(s.cases['D:D-024'].status, 'audit'); assert.ok(s.audits.some((a) => /R41/.test(a.reason)));
  assert.strictEqual(v.units.find((u) => u.isGroup).key, G); assert.ok(!s.ledger.pendingDissolution['D-024'].resolvedFrom);
});
t('별도 운영 확인 → 다음 회차(2026-07)부터 D-011·D-037만 그룹, 6월은 변경 전 기준', () => {
  const evs = [...S.build('identity', 3), { type: 'INQUIRY_REPLY', actor: A('EXT', 'external'), payload: { caseKey: 'D:D-024', mockId: 'owner_separate' } }, { type: 'JUDGE_INQUIRY', actor: A('SS1', 'sales_support'), payload: { caseKey: 'D:D-024', decision: 'confirm' } }];
  const { s, v } = run(evs);
  assert.strictEqual(s.ledger.pendingDissolution['D-024'].resolvedFrom, '2026-07'); assert.strictEqual(v.units.find((u) => u.isGroup).key, G);
  s.cycle.period = '2026-07'; assert.deepStrictEqual(E.basisGroups(s).groups.map((x) => x.key), ['G:D-011,D-037']);
});
t('등기부: D-024 주소 2026-04-01 이전 → 사후 검토 17,989,178원(1~3월 D-024 제외)', () => {
  const evs = [S.build('normal', 1)[0], { type: 'REGISTRY_CHECK', actor: A('SS2', 'sales_support'), payload: { mockId: 'same_addr0401' } }];
  const { v } = run(evs); assert.strictEqual(v.postReview.total, 17989178);
});
t('등기부 날짜와 이력 회신이 다르면 불일치 기록, 등기부 우선(R40)', () => {
  const evs = [S.build('normal', 1)[0], { type: 'REGISTRY_CHECK', actor: A('SS2', 'sales_support'), payload: { mockId: 'same_all' } }, { type: 'HISTORY_REPLY', actor: A('SS1', 'sales_support'), payload: { mockId: 'd024_addr_0401' } }];
  const { s, v } = run(evs); assert.strictEqual(s.ledger.discrepancies.length, 1); assert.strictEqual(v.postReview.total, 22238349);
});

console.log('정보 부족·거절 사례');
t('D-024만 누락 → 보완 미제출 → 재요청 → 불충분, D-011·D-037은 일부 승인 후 추가 지급', () => {
  const { s, g } = run(S.build('info'));
  assert.strictEqual(s.cases[`${G}#D-024`].resends, 1);
  assert.strictEqual(s.cases[G].status, 'decided');
  assert.strictEqual(s.approvals[G].decision, 'partial');
  const st = Object.fromEntries(g.items.map((i) => [i.agency, i.status]));
  assert.strictEqual(st['D-011'], '대사 완료'); assert.strictEqual(st['D-037'], '대사 완료'); assert.strictEqual(st['D-024'], '보류(이월)');
});

console.log('통제');
const upToPay = S.build('normal').slice(0, S.build('normal').findIndex((e) => e.type === 'PAY_REGULAR'));
t('정기 지급일 전에는 지급 불가', () => { const evs = S.build('normal', 4); throwsKind(() => E.tryApply(base, evs, { type: 'PAY_REGULAR', actor: A('AC1', 'accounting'), payload: {} }), 'rule'); });
t('소명 전 그룹 결재 불가(R5)', () => { throwsKind(() => E.tryApply(base, S.build('normal', 2), { type: 'APPROVE', actor: A('EX1', 'sales_exec'), payload: { unitKey: G, decision: 'approve' } }), 'rule'); });
t('그룹 건은 영업지원팀이 결재할 수 없음(R3)', () => {
  const all = S.build('normal'); const evs = all.slice(0, all.findIndex((e) => e.type === 'JUDGE_INQUIRY') + 1);
  throwsKind(() => E.tryApply(base, evs, { type: 'APPROVE', actor: A('SS2', 'sales_support'), payload: { unitKey: G, decision: 'approve' } }), 'role');
});
t('같은 사람 차단(R29): 계좌 변경을 승인한 정재무가 지급 실행 → 차단', () => {
  const evs = [...upToPay,
    { type: 'CHANGE_REQUEST', actor: A('SS2', 'sales_support'), payload: { agency: 'D-002', field: 'bank_account_no', value: '신한 110-222-333444', evidence: 'account_proof' } },
    { type: 'CHANGE_APPROVE', actor: A('FN1', 'finance'), payload: { changeId: 'CHG-003', decision: 'approve' } },
    { type: 'CALLBACK', actor: A('FN1', 'finance'), payload: { changeId: 'CHG-003', result: 'confirmed' } }];
  E.replay(base, evs);
  throwsKind(() => E.tryApply(base, evs, { type: 'PAY_REGULAR', actor: A('FN1', 'accounting'), payload: {} }), 'sod');
  E.tryApply(base, evs, { type: 'PAY_REGULAR', actor: A('AC1', 'accounting'), payload: {} });
});
t('같은 사람 차단(R29): 변경 요청자가 승인 불가', () => {
  const evs = [...upToPay, { type: 'CHANGE_REQUEST', actor: A('SS2', 'sales_support'), payload: { agency: 'D-002', field: 'address', value: '서울시 새길 1', evidence: 'addr_proof' } }];
  E.replay(base, evs);
  throwsKind(() => E.tryApply(base, evs, { type: 'CHANGE_APPROVE', actor: A('SS2', 'finance'), payload: { changeId: 'CHG-003', decision: 'approve' } }), 'role');
});
t('콜백 전 새 계좌로 지급 불가(R32) → 보류', () => {
  const evs = [...upToPay,
    { type: 'CHANGE_REQUEST', actor: A('SS2', 'sales_support'), payload: { agency: 'D-002', field: 'bank_account_no', value: '신한 110-222-333444', evidence: 'account_proof' } },
    { type: 'CHANGE_APPROVE', actor: A('FN2', 'finance'), payload: { changeId: 'CHG-003', decision: 'approve' } },
    { type: 'PAY_REGULAR', actor: A('AC1', 'accounting'), payload: {} }];
  const { s } = run(evs);
  const r = s.rounds[0].excluded.find((x) => x.agency === 'D-002'); assert.ok(r && /콜백/.test(r.reason));
});
t('은행 반려 → 원인 확인 → 계좌 변경·콜백 → 추가 회차 재지급', () => {
  const evs = [...upToPay, { type: 'BANK_INJECT', actor: A('EXT', 'external'), payload: { agency: 'D-002', result: 'reject' } }, { type: 'PAY_REGULAR', actor: A('AC1', 'accounting'), payload: {} },
    { type: 'BANK_REJECT_RESOLVE', actor: A('AC1', 'accounting'), payload: { rid: 'RB-00012', cause: '계좌 해지' } },
    { type: 'CHANGE_REQUEST', actor: A('SS2', 'sales_support'), payload: { agency: 'D-002', field: 'bank_account_no', value: '신한 110-222-333444', evidence: 'account_proof' } },
    { type: 'CHANGE_APPROVE', actor: A('FN2', 'finance'), payload: { changeId: 'CHG-004', decision: 'approve' } },
    { type: 'CALLBACK', actor: A('FN2', 'finance'), payload: { changeId: 'CHG-004', result: 'confirmed' } },
    { type: 'PAY_EXTRA', actor: A('AC1', 'accounting'), payload: {} }];
  const { s } = run(evs);
  const rid = Object.keys(s.payments).find((k) => s.payments[k].agency === 'D-002');
  assert.strictEqual(s.payments[rid].status, '대사 완료'); assert.strictEqual(s.payments[rid].account, '신한 110-222-333444');
});
t('재무팀이 후보를 사유 없이 빼면 거부(R37)', () => { throwsKind(() => E.tryApply(base, S.build('normal', 4), { type: 'FIN_WARNING', actor: A('FN2', 'finance'), payload: { targets: ['D-011'], excluded: [{ agency: 'D-024' }], added: [] } }), 'rule'); });

console.log(`\n${pass}개 통과, ${fail}개 실패`);
process.exit(fail ? 1 : 0);
