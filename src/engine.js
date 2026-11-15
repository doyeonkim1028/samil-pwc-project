'use strict';
// W07 업무 엔진 — 원본 데이터 + 사건 목록을 처음부터 다시 적용해 상태를 만들어요(같은 입력 → 같은 결과).
// 규칙 번호는 docs/w07_system_flow.md v0.12 기준이에요.
const C = require('./config');
const U = require('./util');
const M = require('./mocks');
const AR = require('./ai_rules');

const FIELDS = ['representative_name', 'address', 'bank_account_no'];
const FIELD_LABEL = { representative_name: '대표자', address: '주소', bank_account_no: '정산계좌', rebate_eligible: '지급 대상 여부' };
const ROLE = C.ROLE_LABEL;

class RuleError extends Error { constructor(msg, kind = 'rule') { super(msg); this.kind = kind; } }

function userById(id) { return C.USERS.find((u) => u.id === id); }
function actorName(a) { if (!a || a.userId === 'SYSTEM') return '시스템'; const u = userById(a.userId); return u ? `${u.name}(${ROLE[a.role] || a.role})` : a.userId; }

// ───────────────────────── 초기 상태
function initialState(base) {
  const agencies = {};
  base.agencies.forEach((a) => { agencies[a.id] = { ...a }; });
  return {
    date: C.BASE_DATE,
    ledger: { version: 1, agencies, history: [{ version: 1, date: C.BASE_DATE, reason: '기준일 마스터를 원장 v1으로 등록', changes: [] }], past: [], pastConfirmed: false, lastAccountChange: {}, pendingDissolution: {} },
    marginDelta: {}, kcoef: C.MAD_K,
    cycle: null, cases: {}, approvals: {}, carry: {}, payments: {}, rounds: [], bankInject: {}, notices: {},
    finWarnings: [], warned: {}, warnExcluded: {}, reviews: [], criteria: { request: null, table: null, scheduled: [] },
    postReview: null, changes: {}, audits: [], blocked: [], exceptions: [], ebSignals: [], log: [], seq: 0,
  };
}

function log(s, actor, text, kind = 'info') { s.log.push({ n: s.log.length + 1, date: s.date, actor: actorName(actor), text, kind }); }
function nextId(s, prefix) { s.seq += 1; return `${prefix}-${String(s.seq).padStart(3, '0')}`; }

// ───────────────────────── R1 관련자 그룹 (전이 연결)
// R38(v0.14): 대표자는 이름만 같으면 "같은 사람으로 추정"해 일치로 봐요(보수적). 등기부로 다른 사람이 확인되면 일치가 아니에요
function fieldMatch(a, b, f) {
  if (a[f] !== b[f]) return false;
  if (f === 'representative_name' && a.rep_key && b.rep_key && a.rep_key !== b.rep_key) return false;
  return true;
}
function computeGroups(agMap, forced = []) {
  const ids = Object.keys(agMap).sort();
  const parent = {}; ids.forEach((i) => { parent[i] = i; });
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const pairs = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = agMap[ids[i]]; const b = agMap[ids[j]];
      const matched = FIELDS.filter((f) => fieldMatch(a, b, f));
      const repUnverified = matched.includes('representative_name') && !(a.rep_key && b.rep_key);
      if (matched.length >= 1) pairs.push({ a: a.id, b: b.id, matched, repUnverified });
      if (matched.length >= 2) union(a.id, b.id);
    }
  }
  forced.forEach(([a, b]) => { if (parent[a] && parent[b]) union(a, b); });
  const buckets = {};
  ids.forEach((i) => { const r = find(i); (buckets[r] = buckets[r] || []).push(i); });
  const groups = []; const byAgency = {};
  Object.values(buckets).filter((m) => m.length > 1).forEach((members) => {
    members.sort();
    const key = `G:${members.join(',')}`;
    const inner = pairs.filter((p) => members.includes(p.a) && members.includes(p.b));
    const fields = [...new Set(inner.flatMap((p) => p.matched))];
    groups.push({ key, members, pairs: inner, fields, repUnverified: inner.some((p) => p.repUnverified) });
    members.forEach((m) => { byAgency[m] = key; });
  });
  return { groups, byAgency };
}

// R33: 관계 해소 소명 전까지는 변경 전 그룹 기준 유지
function basisGroups(s) {
  const forced = [];
  Object.entries(s.ledger.pendingDissolution).forEach(([ag, pd]) => {
    if (!pd.resolvedFrom || (s.cycle && pd.resolvedFrom > s.cycle.period)) pd.preMembers.filter((m) => m !== ag).forEach((m) => forced.push([ag, m]));
  });
  return computeGroups(s.ledger.agencies, forced);
}
function unitKeyOf(groupsRes, agency) { return groupsRes.byAgency[agency] || `A:${agency}`; }

// R22: 원장 과거 버전 (그 달 말 기준)
function ledgerAt(s, period) {
  const ag = U.clone(s.ledger.agencies);
  const end = U.periodEnd(period);
  // 원장에 반영된 변경(9번 트랙)은 반영일부터 효력 → 그 달 말보다 뒤면 되돌려요(최근 것부터)
  [...s.ledger.history].reverse().forEach((h) => { if (h.date > end) h.changes.forEach((c) => { if (ag[c.agency] && c.field !== 'rep_key') ag[c.agency][c.field] = c.from; }); });
  s.ledger.past.forEach((c) => { if (c.effective > end && ag[c.agency]) ag[c.agency][c.field] = c.from; });
  return ag;
}

// ───────────────────────── 신호 (R17·R18·R25·R34)
function windowOf(period) { const ps = U.periodsEnding(period, C.OBS_MONTHS); return { periods: ps, from: `${ps[0]}-01`, to: U.periodEnd(period) }; }

function depositSignals(s, base, period) {
  const w = windowOf(period); const ag = s.ledger.agencies;
  const owner = {}; Object.values(ag).forEach((a) => { (owner[a.bank_account_no] = owner[a.bank_account_no] || []).push(a.id); });
  const s1 = []; const s2 = []; const s2count = {};
  base.deposits.filter((d) => d.date >= w.from && d.date <= w.to).forEach((d) => {
    if (!ag[d.agency] || d.account === ag[d.agency].bank_account_no) return;
    const owners = (owner[d.account] || []).filter((x) => x !== d.agency);
    if (owners.length) s1.push({ agency: d.agency, deposit: d.id, date: d.date, amount: d.amount, account: d.account, owners });
    else { s2.push({ agency: d.agency, deposit: d.id, date: d.date, account: d.account }); s2count[d.agency] = (s2count[d.agency] || 0) + 1; }
  });
  const s1Agencies = [...new Set(s1.map((x) => x.agency))];
  const s2Repeat = Object.keys(s2count).filter((k) => s2count[k] >= 2);
  return { window: w, s1, s2, s1Agencies, s2Repeat };
}

function rateStats(base, period) {
  const w = windowOf(period); const per = {};
  base.rebates.filter((r) => w.periods.includes(r.period)).forEach((r) => { (per[r.agency] = per[r.agency] || []).push(r.amount / r.sales); });
  const avg = {}; Object.entries(per).forEach(([a, xs]) => { avg[a] = U.mean(xs); });
  const med = U.median(Object.values(avg));
  const signal = Object.keys(avg).filter((a) => avg[a] - med >= C.RATE_PP);
  return { avg, median: med, signal };
}

function gpmFor(s, base, period, product) {
  const row = base.income.find((r) => r.period === period && r.product === product);
  return (row ? row.gpm : 0) + (s.marginDelta[product] || 0);
}

function marginStats(s, base, period) {
  const w = windowOf(period); const rs = rateStats(base, period);
  const mix = {}; const all = {};
  base.orders.filter((o) => o.date >= w.from && o.date <= w.to).forEach((o) => {
    mix[o.agency] = mix[o.agency] || {}; mix[o.agency][o.product] = (mix[o.agency][o.product] || 0) + o.amount;
    all[o.product] = (all[o.product] || 0) + o.amount;
  });
  const norm = (m) => { const t = U.sum(Object.values(m)); const o = {}; Object.keys(m).forEach((k) => { o[k] = m[k] / t; }); return o; };
  const allMix = norm(all);
  const gpm = {}; C.AGENCY_PRODUCTS.forEach((p) => { gpm[p] = gpmFor(s, base, period, p); });
  const rows = Object.keys(rs.avg).map((a) => {
    const m = mix[a] ? norm(mix[a]) : allMix;
    const wg = U.sum(Object.keys(m).map((p) => m[p] * (gpm[p] || 0)));
    return { agency: a, rate: rs.avg[a], gpm: wg, erosion: rs.avg[a] / wg, mix: m, mixSource: mix[a] ? '주문 비중(모의 매핑)' : '전체 평균 비중(모의 매핑)' };
  });
  const xs = rows.map((r) => r.erosion); const med = U.median(xs); const madv = U.mad(xs);
  const threshold = med + s.kcoef * 1.4826 * madv;
  rows.forEach((r) => { r.candidate = r.erosion > threshold; });
  rows.sort((a, b) => b.erosion - a.erosion);
  return { rows, median: med, mad: madv, threshold, k: s.kcoef, gpm, candidates: rows.filter((r) => r.candidate).map((r) => r.agency) };
}

function criteriaDiff(s, base, rebate) {
  const t = s.criteria.table; if (!t || t.status !== 'confirmed') return null;
  const ex = t.table.exceptions.find((e) => e.agencies.includes(rebate.agency));
  const rate = ex ? ex.rate : t.table.baseRate;
  const expected = Math.round(rebate.sales * rate);
  return { rate, expected, diff: rebate.amount - expected, over: rebate.amount > expected };
}

// ───────────────────────── 회차 단위(그룹/단독) 계산
function cycleUnits(s, base) {
  if (!s.cycle) return [];
  const G = basisGroups(s); const sig = depositSignals(s, base, s.cycle.period); const rs = rateStats(base, s.cycle.period);
  const items = base.rebates.filter((r) => r.period === s.cycle.period);
  const units = {};
  items.forEach((r) => {
    const key = unitKeyOf(G, r.agency);
    if (!units[key]) {
      const g = G.groups.find((x) => x.key === key);
      units[key] = { key, isGroup: !!g, groupMembers: g ? g.members : [r.agency], fields: g ? g.fields : [], pairs: g ? g.pairs : [], repUnverified: g ? g.repUnverified : false, items: [], sum: 0 };
    }
    units[key].items.push(r); units[key].sum += r.amount;
  });
  return Object.values(units).map((u) => {
    u.members = u.items.map((i) => i.agency);
    u.approverRole = u.sum > C.LIMIT ? 'sales_exec' : 'sales_support'; // R2·R3
    u.s1 = u.members.filter((a) => sig.s1Agencies.includes(a));
    u.s1Records = sig.s1.filter((x) => u.groupMembers.includes(x.agency));
    u.rateSignal = u.members.filter((a) => rs.signal.includes(a));
    const cs = s.cases[u.key];
    u.validCase = !!(cs && cs.status === 'confirmed' && (!cs.validUntil || cs.validUntil >= s.date));
    u.needsInquiry = (u.isGroup || u.s1.length > 0 || u.rateSignal.length > 0) && !u.validCase; // R5
    u.case = cs || null;
    u.approval = s.approvals[u.key] || null;
    u.warned = u.members.filter((a) => s.warned[a]);
    return u;
  }).sort((a, b) => (b.isGroup - a.isGroup) || a.key.localeCompare(b.key));
}

// R12(v0.13): 가게마다 걸린 이유에 맞는 증빙만 요청해요. 두 가게가 함께 쓰는 증빙(공동 증빙)은 한쪽이 내면 둘 다 인정해요.
const SHARED_EVIDENCE = new Set(['임대차·전대 계약서', '공간 구분 자료', '자금 관리 위탁 계약', '해당 계좌 명의 확인']);
function agencyRequired(unit, ag) {
  const sections = []; const shared = {};
  const add = (key, label, names, partners) => {
    sections.push({ key, label, evidence: names, partners: partners || [] });
    names.forEach((n) => { if (SHARED_EVIDENCE.has(n) && partners && partners.length) shared[n] = [...new Set([...(shared[n] || []), ...partners])]; });
  };
  const mine = unit.pairs.filter((p) => p.a === ag || p.b === ag);
  const partnersBy = (f) => mine.filter((p) => p.matched.includes(f)).map((p) => (p.a === ag ? p.b : p.a));
  if (unit.isGroup) {
    if (partnersBy('representative_name').length) add('representative_name', `대표자 일치(${partnersBy('representative_name').join('·')}와)`, M.CHECKLIST.representative_name.evidence);
    if (partnersBy('address').length) add('address', `주소 일치(${partnersBy('address').join('·')}와)`, M.CHECKLIST.address.evidence, partnersBy('address'));
    if (partnersBy('bank_account_no').length) add('bank_account_no', `정산계좌 일치(${partnersBy('bank_account_no').join('·')}와)`, M.CHECKLIST.bank_account_no.evidence, partnersBy('bank_account_no'));
  }
  const paid = unit.s1Records.filter((x) => x.agency === ag);
  if (paid.length) add('s1', `다른 가게 통장으로 납부(${paid.map((x) => x.deposit).join('·')})`, ['납부 경위 설명서']);
  const owned = unit.s1Records.filter((x) => x.owners.includes(ag));
  if (owned.length) {
    const co = [...new Set(owned.flatMap((x) => x.owners))].filter((x) => x !== ag && unit.groupMembers.includes(x));
    add('s1_owner', `내 통장으로 ${[...new Set(owned.map((x) => x.agency))].join('·')}가 납부`, ['해당 계좌 명의 확인'], co);
  }
  if (unit.rateSignal.includes(ag)) add('rate', M.CHECKLIST.rate.label, M.CHECKLIST.rate.evidence);
  return { sections, names: [...new Set(sections.flatMap((x) => x.evidence))], shared };
}

// 가게별 소명이 모두 정해지면 그룹 상태를 모아요
const FINAL = ['confirmed', 'insufficient', 'carry', 'audit'];
function syncParents(s) {
  Object.values(s.cases).filter((c) => c.kind === 'group' && c.status !== 'superseded').forEach((g) => {
    const kids = g.children.map((k) => s.cases[k]);
    const prev = g.status;
    if (kids.every((k) => k.status === 'confirmed')) { g.status = 'confirmed'; g.validUntil = kids.map((k) => k.validUntil).sort()[0]; }
    else if (kids.every((k) => FINAL.includes(k.status))) g.status = 'decided';
    else g.status = 'in_progress';
    g.confirmed = kids.filter((k) => k.status === 'confirmed').map((k) => k.agency);
    if (prev !== g.status && g.status !== 'in_progress') log(s, null, `그룹 소명 ${g.status === 'confirmed' ? '모두 확인' : `판정 완료(확인 ${g.confirmed.join('·') || '없음'})`}: ${g.title} → 결재 가능`, 'rule');
  });
}

// 회신 입력: 가게 자신의 첨부 + 공동 증빙은 상대 가게가 낸 것도 인정
function inquiryReplyInput(s, caseKey, mockId) {
  const c = s.cases[caseKey];
  if (!c || c.kind === 'group') return null;
  const last = c.replies.length ? c.replies[c.replies.length - 1].analysis : null;
  const mock = M.replyFor(mockId, c, last);
  if (!mock) return null;
  const own = new Set([...c.replies.flatMap((r) => r.attachments), ...mock.attachments]);
  const pool = new Set(own); const via = {};
  Object.entries(c.shared || {}).forEach(([name, partners]) => {
    if (own.has(name)) return;
    const from = partners.find((pa) => { const pc = s.cases[`${c.parent}#${pa}`]; return pc && pc.replies.some((r) => r.attachments.includes(name)); });
    if (from) { pool.add(name); via[name] = from; }
  });
  return { c, mock, requiredNames: c.requiredNames, reply: { ...mock, attachments: [...pool] }, via };
}

function itemStatus(s, unit, r) {
  const p = s.payments[r.id];
  if (p) return p.status;
  if (s.carry[r.id]) {
    const a = unit.approval;
    if (a && ['approve', 'partial', 'reduce'].includes(a.decision) && (a.decision !== 'partial' || a.agencies.includes(r.agency))) return '지급 예정(추가)';
    return '보류(이월)';
  }
  if (unit.approval) {
    const d = unit.approval.decision;
    if (d === 'hold') return '보류(결재)';
    if (d === 'reject') return '반려(결재)';
    if (d === 'partial' && !unit.approval.agencies.includes(r.agency)) return '보류(일부 승인 제외)';
    return '지급 예정(정기)';
  }
  if (unit.needsInquiry) { const ch = s.cases[`${unit.key}#${r.agency}`]; return ch ? `소명 ${caseStatusLabel(ch.status)}` : '소명 필요'; }
  return `결재 대기(${ROLE[unit.approverRole]})`;
}

function caseStatusLabel(st) {
  return { requested: '요청(회신 대기)', replied: '회신(판정 대기)', supplement: '보완 요청', insufficient: '불충분', confirmed: '확인', registry_error: '등록정보 오류', no_reply: '미회신(재요청 필요)', carry: '미회신 이월', audit: '감사 의뢰', in_progress: '가게별 진행 중', decided: '판정 완료(일부 미확인)', superseded: '그룹 변경으로 종료' }[st] || st;
}

// ───────────────────────── 시간 경과 처리 (기한)
function tick(s) {
  Object.values(s.cases).forEach((c) => {
    if (c.kind === 'group' || c.status === 'superseded') return;
    if (['requested', 'supplement'].includes(c.status) && s.date > c.deadline) {
      const what = c.status === 'supplement' ? '보완 미제출' : '소명 미회신';
      if (c.resends < C.CARRY_MAX) { c.status = 'no_reply'; log(s, null, `${what}: ${c.title} (기한 ${c.deadline} 경과) → 재요청 필요(R14)`, 'warn'); }
      else { c.status = 'carry'; log(s, null, `재요청 후에도 미회신: ${c.title} → 다음 정기 회차까지 1회 이월(R14), 영업임원 판단 필요`, 'warn'); }
    }
  });
  const pr = s.postReview;
  if (pr && pr.history.status === 'requested' && s.date > pr.history.deadline) { pr.history.status = 'no_reply'; log(s, null, '과거 이력 미회신 → "당시 기준 미확인"으로 현재 기준 판정 유지(R22)', 'warn'); }
  const cr = s.criteria.request;
  if (cr && cr.status === 'requested' && s.date > cr.deadline) { cr.status = 'no_reply'; log(s, null, '산정 기준표 미회신 → 기준표 "미확인", 통계 기준 율 신호 유지(R26)', 'warn'); }
  syncParents(s);
}

// ───────────────────────── 사후 검토 대상 (R19·R22)
function postReviewItems(s, base) {
  const pr = s.postReview; if (!pr) return { items: [], total: 0 };
  const usePast = pr.history.status === 'replied' || !!s.ledger.registry;
  const periods = [...new Set(base.rebates.map((r) => r.period))].filter((p) => p < s.cycle.period).sort();
  const inScope = new Set();
  const groupSums = {};
  periods.forEach((p) => {
    const ag = usePast ? ledgerAt(s, p) : s.ledger.agencies;
    const G = computeGroups(ag);
    const rows = base.rebates.filter((r) => r.period === p);
    const sums = {};
    rows.forEach((r) => { const k = unitKeyOf(G, r.agency); sums[k] = (sums[k] || 0) + r.amount; });
    rows.forEach((r) => {
      const k = unitKeyOf(G, r.agency);
      if (k.startsWith('G:') && sums[k] > C.LIMIT && r.status === '승인' && r.approver === '영업지원팀') { inScope.add(r.id); groupSums[r.id] = sums[k]; }
    });
  });
  const items = pr.initialIds.map((id) => {
    const r = base.rebates.find((x) => x.id === id);
    const inNow = inScope.has(id);
    return { ...r, groupSum: groupSums[id] || null, scope: inNow ? '대상' : '대상 아님(당시 기준 한도 이하)' };
  });
  const total = U.sum(items.filter((i) => i.scope === '대상').map((i) => i.amount));
  const src = [s.ledger.registry ? '등기부' : null, pr.history.status === 'replied' ? '이력 회신' : null].filter(Boolean).join('·');
  return { items, total, basis: usePast ? `당시 기준 확인(원장 과거 버전 — ${src})` : (pr.history.status === 'no_reply' ? '당시 기준 미확인(회신 없음)' : '당시 기준 미확인(회신 대기)') };
}

// ───────────────────────── 변경 영향 (R33)
function changeImpact(s, base, agency, field, value) {
  const before = basisGroups(s);
  const after = U.clone(s.ledger.agencies); after[agency][field] = value;
  const aG = computeGroups(after);
  const bKey = before.byAgency[agency];
  const bMembers = bKey ? before.groups.find((g) => g.key === bKey).members : [agency];
  // 변경 뒤 이전 구성원이 가장 많이 남는 그룹을 "핵심"으로 보고, 거기서 빠지는 곳을 이탈로 봐요
  let core = [];
  if (bKey) {
    const counts = {};
    bMembers.forEach((m) => { const k = aG.byAgency[m]; if (k) counts[k] = (counts[k] || 0) + 1; });
    const bestKey = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0];
    core = bestKey ? aG.groups.find((g) => g.key === bestKey).members.filter((m) => bMembers.includes(m)) : [];
  }
  const leavers = bKey ? bMembers.filter((m) => !core.includes(m)) : [];
  let sumNote = null;
  if (s.cycle && bKey) {
    const rows = base.rebates.filter((r) => r.period === s.cycle.period);
    const sumOf = (ms) => U.sum(rows.filter((r) => ms.includes(r.agency)).map((r) => r.amount));
    const remain = bMembers.filter((m) => !leavers.includes(m));
    sumNote = { before: sumOf(bMembers), remain: sumOf(remain), remainMembers: remain, leavers: leavers.map((l) => ({ agency: l, sum: sumOf([l]) })) };
  }
  const dissolution = leavers.length > 0 || (sumNote && sumNote.before > C.LIMIT && sumNote.remain <= C.LIMIT && sumNote.remain > 0);
  return { beforeMembers: bMembers, afterGroupOfAgency: aG.byAgency[agency] ? aG.groups.find((g) => g.key === aG.byAgency[agency]).members : [agency], leavers, dissolution: !!dissolution, sumNote };
}

// R40(v0.14): 과거 날짜는 등기부(공적 서류)가 내부 이력 회신보다 우선. 서로 다르면 불일치로 기록해요
function mergePast(s, entries) {
  s.ledger.discrepancies = s.ledger.discrepancies || [];
  entries.forEach((e) => {
    const i = s.ledger.past.findIndex((x) => x.agency === e.agency && x.field === e.field);
    if (i < 0) { s.ledger.past.push(e); return; }
    const ex = s.ledger.past[i];
    if (ex.effective !== e.effective) {
      const reg = ex.source === '등기부' ? ex : e; const other = ex.source === '등기부' ? e : ex;
      if (reg !== other) {
        s.ledger.discrepancies.push({ agency: e.agency, field: e.field, registry: reg.effective, history: other.effective });
        log(s, null, `날짜 불일치(R40): ${e.agency} ${FIELD_LABEL[e.field]} 등기부 ${reg.effective} vs 이력 회신 ${other.effective} → 등기부 우선, 영업지원 확인 필요`, 'warn');
      }
      if (e.source === '등기부') s.ledger.past[i] = e;
    }
  });
  s.ledger.pastConfirmed = true;
}

// R39: 관계 시작 = 연결된 두 가게에서 두 번째로 같아진 항목의 날짜(각 항목은 두 가게 모두 그 값이 된 날)
function relationStart(agMap, recs, SINCE) {
  const ids = Object.keys(recs); const starts = [];
  for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
    const a = agMap[ids[i]]; const b = agMap[ids[j]];
    const ds = FIELDS.filter((f) => a[f] === b[f] && (f !== 'representative_name' || recs[a.id].birth === recs[b.id].birth))
      .map((f) => [recs[a.id][SINCE[f]], recs[b.id][SINCE[f]]].sort()[1]).filter(Boolean).sort();
    if (ds.length >= 2) starts.push(`${a.id}–${b.id} ${ds[1]}`);
  }
  return starts.join(', ');
}

// ───────────────────────── 검증 도우미
function need(cond, msg, kind) { if (!cond) throw new RuleError(msg, kind); }
function hasRole(ev, role) { const u = userById(ev.actor.userId); return u && u.roles.includes(role) && ev.actor.role === role; }
function needRole(ev, roles) { need(roles.some((r) => hasRole(ev, r)), `이 작업은 ${roles.map((r) => ROLE[r]).join('·')} 역할만 할 수 있어요.`, 'role'); }
function sod(cond, msg) { if (!cond) throw new RuleError(`같은 사람 차단(R29): ${msg}`, 'sod'); }
function findUnit(units, key) { const u = units.find((x) => x.key === key); need(u, `대상 단위를 찾을 수 없어요: ${key}`); return u; }
function unitTitle(u) { return u.isGroup ? `그룹 ${u.groupMembers.join('·')}` : `단독 ${u.members[0]}`; }

// ───────────────────────── 사건 적용
function apply(s, base, ev) {
  const t = ev.type; const p = ev.payload || {};
  switch (t) {
    case 'ADVANCE_DAY': {
      s.date = U.nextBizDay(s.date);
      log(s, ev.actor, `가상 날짜 → ${s.date}(${U.weekday(s.date)})`, 'time');
      break;
    }
    case 'RUN_CYCLE': {
      needRole(ev, ['sales_support']);
      need(!s.cycle, '이미 접수한 회차가 있어요.');
      const period = p.period || C.CYCLE_PERIOD;
      s.cycle = { period, receivedAt: s.date, payDay: C.REGULAR_PAY_DAY[period], receivedBy: ev.actor.userId };
      const units = cycleUnits(s, base);
      const items = base.rebates.filter((r) => r.period === period);
      log(s, ev.actor, `${period} 정산 회차 접수: ${items.length}건 ${U.won(U.sum(items.map((i) => i.amount)))}, 정기 지급일 ${s.cycle.payDay}(A-06)`, 'event');
      units.filter((u) => u.isGroup).forEach((u) => log(s, null, `그룹 판정(R1): ${u.groupMembers.join('·')} [일치 ${u.fields.map((f) => FIELD_LABEL[f]).join('·')}] 합계 ${U.won(u.sum)} → 결재자 ${ROLE[u.approverRole]}(R2·R3)`, 'rule'));
      const sig = depositSignals(s, base, period);
      sig.s1.forEach((x) => log(s, null, `입금 신호 S1(R18): ${x.agency}가 ${x.owners.join('·')} 등록계좌로 납부 (${x.deposit}, ${x.date})`, 'rule'));
      const rs = rateStats(base, period);
      rs.signal.forEach((a) => log(s, null, `율 신호(R25): ${a} 6개월 평균 장려금률 ${U.pct(rs.avg[a], 2)} (중간값 ${U.pct(rs.median, 2)})`, 'rule'));
      const mg = marginStats(s, base, period);
      log(s, null, `마진 잠식 경고선(R34·A-20): ${U.pct(mg.threshold)} = 중간값 ${U.pct(mg.median)} + ${mg.k}×1.4826×MAD → 경고 후보 ${mg.candidates.join('·') || '없음'} → 재무팀 업무함`, 'rule');
      if (rs.signal.length) { s.criteria.request = { status: 'requested', requestedAt: s.date, deadline: U.addBizDays(s.date, C.CRITERIA_DAYS) }; log(s, null, `산정 기준표 요청 생성 → 영업임원 (기한 ${s.criteria.request.deadline})`, 'task'); }
      // 사후 검토 대상(현재 원장 기준)
      const periods = [...new Set(base.rebates.map((r) => r.period))].filter((x) => x < period);
      const G = computeGroups(s.ledger.agencies); const ids = [];
      periods.forEach((pp) => {
        const rows = base.rebates.filter((r) => r.period === pp); const sums = {};
        rows.forEach((r) => { const k = unitKeyOf(G, r.agency); sums[k] = (sums[k] || 0) + r.amount; });
        rows.forEach((r) => { const k = unitKeyOf(G, r.agency); if (k.startsWith('G:') && sums[k] > C.LIMIT && r.status === '승인' && r.approver === '영업지원팀') ids.push(r.id); });
      });
      if (ids.length) {
        s.postReview = { createdAt: s.date, initialIds: ids, history: { status: 'requested', deadline: U.addBizDays(s.date, C.HISTORY_DAYS) }, cause: null, execDecision: null, finCheck: null };
        const tot = U.sum(ids.map((id) => base.rebates.find((r) => r.id === id).amount));
        log(s, null, `재검토 목록: 1~5월 권한 초과 지급 ${ids.length}건 ${U.won(tot)} → 사후 검토 대기(R19), 과거 이력 확인 요청(R21, 기한 ${s.postReview.history.deadline})`, 'task');
      }
      break;
    }
    case 'SEND_INQUIRY': {
      needRole(ev, ['sales_support']); need(s.cycle, '회차를 먼저 접수해야 해요.');
      const u = findUnit(cycleUnits(s, base), p.unitKey);
      need(u.needsInquiry, '소명이 필요한 단위가 아니에요.');
      need(!s.cases[u.key], '이미 소명을 요청했어요.');
      const deadline = U.addBizDays(s.date, C.INQUIRY_DAYS);
      const children = u.groupMembers.filter((ag) => u.members.includes(ag)).map((ag) => {
        const rq = agencyRequired(u, ag); const key = `${u.key}#${ag}`;
        s.cases[key] = { key, kind: 'agency', parent: u.key, agency: ag, title: `${ag} ${s.ledger.agencies[ag].name}`, required: rq.sections, requiredNames: rq.names, shared: rq.shared, status: 'requested', sentAt: s.date, deadline, replies: [], judgments: [], resends: 0, insufficientCount: 0, sentBy: ev.actor.userId };
        return key;
      });
      s.cases[u.key] = { key: u.key, kind: 'group', title: unitTitle(u), members: u.groupMembers, children, status: 'in_progress', sentAt: s.date, deadline, letter: p.text || '', sentBy: ev.actor.userId, confirmed: [] };
      log(s, ev.actor, `소명 요청 발송[모의](R12): ${unitTitle(u)} — 가게별 ${children.map((k) => `${s.cases[k].agency} ${s.cases[k].requiredNames.length}개`).join(', ')}, 공동 증빙은 한쪽이 내면 둘 다 인정, 기한 ${deadline}(A-02)`, 'event');
      break;
    }
    case 'RESEND_INQUIRY': {
      needRole(ev, ['sales_support']);
      const c = s.cases[p.caseKey]; need(c && c.status === 'no_reply', '재요청할 수 있는 상태가 아니에요.');
      c.status = c.lastSupplement ? 'supplement' : 'requested'; c.resends += 1; c.deadline = U.addBizDays(s.date, C.SUPP_DAYS);
      log(s, ev.actor, `소명 재요청[모의]: ${c.title}, 기한 ${c.deadline}(A-09)`, 'event');
      break;
    }
    case 'INQUIRY_REPLY': {
      const c0 = s.cases[p.caseKey]; need(c0 && c0.kind !== 'group' && ['requested', 'supplement'].includes(c0.status), '회신을 받을 수 있는 가게별 소명이 없어요.');
      const inp = inquiryReplyInput(s, p.caseKey, p.mockId); need(inp, '이 가게에 맞는 모의 회신을 고르세요.');
      const { c, mock } = inp;
      const analysis = ev.ai && ev.ai.result ? ev.ai.result : AR.analyzeInquiryReply(c.requiredNames, inp.reply);
      Object.entries(inp.via).forEach(([name, from]) => { const it = analysis.items.find((i) => i.name === name); if (it && it.status === '제출') it.evidence = `공동 증빙(${from} 제출)`; });
      c.replies.push({ date: s.date, mockId: p.mockId, label: mock.label, text: mock.text, attachments: mock.attachments, analysis, aiSource: ev.ai ? ev.ai.source : 'rule' });
      c.status = 'replied';
      log(s, ev.actor, `소명 회신[모의] ${c.title}: ${mock.label} → AI ② ${analysis.summary}${Object.keys(inp.via).length ? ` (공동 증빙 ${Object.keys(inp.via).length}개 상대 가게 제출분 인정)` : ''} / 판정 후보 "${{ confirm: '소명 확인', supplement: '보완 요청', insufficient: '소명 불충분', registry_error: '등록정보 오류', same_owner: '실제 운영자 동일·차명 의심' }[analysis.candidate]}" (${ev.ai ? (ev.ai.source === 'gemini' ? 'Gemini' : '규칙 대체') : '규칙 대체'})`, 'ai');
      break;
    }
    case 'JUDGE_INQUIRY': {
      needRole(ev, ['sales_support']);
      const c = s.cases[p.caseKey]; need(c && c.kind !== 'group' && c.status === 'replied', '판정할 회신이 없어요.');
      const last = c.replies[c.replies.length - 1].analysis;
      const d = p.decision; need(['confirm', 'supplement', 'insufficient', 'registry_error'].includes(d) || (d === 'same_owner' && c.identity), '판정을 고르세요.');
      if (d !== last.candidate) need(p.reason, 'AI 후보와 다르게 판정하면 사유를 적어야 해요.');
      c.judgments.push({ date: s.date, decision: d, by: ev.actor.userId, reason: p.reason || null });
      c.judgedBy = ev.actor.userId;
      if (d === 'confirm') { c.status = 'confirmed'; c.validUntil = U.addMonths(s.date, C.VALID_MONTHS); log(s, ev.actor, `소명 확인(R13): ${c.title}, 유효 ~${c.validUntil}(A-11)`, 'event'); }
      if (d === 'supplement') { c.status = 'supplement'; c.lastSupplement = true; c.deadline = U.addBizDays(s.date, C.SUPP_DAYS); c.supplementText = p.text || ''; log(s, ev.actor, `보완 요청(R13): ${c.title} — ${last.missing.join(', ')}, 기한 ${c.deadline}(A-09)`, 'event'); }
      if (d === 'insufficient') {
        c.status = 'insufficient'; c.insufficientCount += 1;
        log(s, ev.actor, `소명 불충분(R13): ${c.title} (${c.insufficientCount}회)`, 'warn');
        if (c.insufficientCount >= 2) { s.audits.push({ date: s.date, target: c.title, reason: '소명 불충분 2회(R15)', kind: '조사 요청' }); c.status = 'audit'; log(s, null, `감사 의뢰(조사 요청, R15): ${c.title} — 부정 확정 아님`, 'warn'); }
      }
      if (d === 'same_owner') {
        // R41: 실제 운영자가 같거나 차명이 의심되면 그룹 기준을 계속 쓰고(해소 없음) 조사 요청. 지급은 영업임원 결재로 판단
        c.status = 'audit'; s.audits.push({ date: s.date, target: c.title, reason: '대표 명의는 다르지만 실제 운영자 동일·차명 의심(R41)', kind: '조사 요청' });
        log(s, ev.actor, `실제 운영자 동일·차명 의심(R41): ${c.title} → 관계 해소 불인정, 변경 전 그룹 기준 계속 유지, 감사 의뢰(조사 요청 — 부정 확정 아님). 등록정보를 실제 운영자로 고치려면 9번 변경 트랙`, 'warn');
      }
      if (d === 'registry_error') { c.status = 'registry_error'; c.registryHint = last.registryHint; log(s, ev.actor, `등록정보 오류(R13): ${c.title} → 9번 변경 트랙으로 정정 요청 필요`, 'task'); }
      break;
    }
    case 'AUDIT_REFER': {
      needRole(ev, ['sales_exec']);
      const c = s.cases[p.caseKey]; need(c && c.kind !== 'group' && ['carry', 'insufficient'].includes(c.status), '감사 의뢰할 수 있는 상태가 아니에요.');
      c.status = 'audit'; s.audits.push({ date: s.date, target: c.title, reason: p.reason || '미회신 이월 한도 초과(R14)', kind: '조사 요청' });
      log(s, ev.actor, `감사 의뢰(조사 요청, R15): ${c.title} — 부정 확정 아님`, 'warn');
      break;
    }
    case 'HOLD_NOTICE': {
      needRole(ev, ['sales2']);
      const u = findUnit(cycleUnits(s, base), p.unitKey);
      need(!s.notices[u.key], '이미 보류 통지를 보냈어요.');
      s.notices[u.key] = { date: s.date, by: ev.actor.userId, text: p.text || '' };
      log(s, ev.actor, `보류 통지 발송[모의](R11): ${unitTitle(u)}`, 'event');
      break;
    }
    case 'APPROVE':
    case 'APPROVE_BATCH': {
      need(s.cycle, '회차가 없어요.');
      const units = cycleUnits(s, base);
      const keys = t === 'APPROVE_BATCH' ? p.unitKeys : [p.unitKey];
      need(keys && keys.length, '결재할 대상이 없어요.');
      keys.forEach((key) => {
        const u = findUnit(units, key);
        needRole(ev, [u.approverRole]);
        need(!u.approval, `${unitTitle(u)}는 이미 결재했어요.`);
        need(!u.repUnverified, `${unitTitle(u)}는 대표자가 같은 사람인지 등기부로 확인해야 결재할 수 있어요(R38).`);
        if (u.needsInquiry) need(u.case && u.case.status === 'decided', `${unitTitle(u)}는 가게별 소명 판정이 모두 끝나야 결재할 수 있어요(R5).`);
        if (u.case) sod(!(u.case.children || []).some((k) => s.cases[k] && s.cases[k].judgedBy === ev.actor.userId) || u.approverRole !== 'sales_support', '소명 판정자와 전결 승인자가 같아요.');
        const decision = t === 'APPROVE_BATCH' ? 'approve' : p.decision;
        need(['approve', 'partial', 'reduce', 'hold', 'reject'].includes(decision), '결정을 고르세요.');
        if (u.case && u.case.status !== 'confirmed' && decision === 'approve') need(p.reason, '소명이 모두 확인되지 않았는데 전체 승인하려면 사유가 필요해요.');
        if (decision === 'partial') need(p.agencies && p.agencies.length, '일부 승인할 대리점을 고르세요.');
        if (decision === 'partial' && u.case && u.case.confirmed) {
          const notOk = p.agencies.filter((a) => !u.case.confirmed.includes(a));
          if (notOk.length) need(p.reason, `소명이 확인되지 않은 ${notOk.join('·')}까지 승인하려면 사유가 필요해요.`);
        }
        let amounts = null;
        if (decision === 'reduce') {
          need(s.criteria.table && s.criteria.table.status === 'confirmed', '감액은 확인된 산정 기준표가 있어야 해요(R26).');
          amounts = {}; u.items.forEach((r) => { const cd = criteriaDiff(s, base, r); amounts[r.agency] = cd && cd.over ? cd.expected : r.amount; });
        }
        s.approvals[u.key] = { decision, role: u.approverRole, approverId: ev.actor.userId, date: s.date, agencies: decision === 'partial' ? p.agencies : u.members, amounts, reason: p.reason || null, doc: p.doc || null, sumAtApproval: u.sum };
        if (t === 'APPROVE') log(s, ev.actor, `결재(${ROLE[u.approverRole]}): ${unitTitle(u)} ${U.won(u.sum)} → ${{ approve: '승인', partial: '일부 승인', reduce: '기준 근거 감액 승인', hold: '보류', reject: '반려' }[decision]}${p.reason ? ` — ${p.reason}` : ''}`, 'event');
      });
      if (t === 'APPROVE_BATCH') log(s, ev.actor, `일괄 전결(영업지원팀): 단독 ${keys.length}건`, 'event');
      break;
    }
    case 'BANK_INJECT': {
      need(['reject', 'mismatch'].includes(p.result), '모의 결과를 고르세요.');
      s.bankInject[p.agency] = p.result;
      log(s, ev.actor, `[모의] 은행 회신 주입: ${p.agency} 다음 지급 → ${p.result === 'reject' ? '반려(계좌 해지)' : '입금 계좌 불일치'}`, 'mock');
      break;
    }
    case 'PAY_REGULAR':
    case 'PAY_EXTRA': {
      needRole(ev, ['accounting']); need(s.cycle, '회차가 없어요.');
      const regular = t === 'PAY_REGULAR';
      if (regular) { need(!s.rounds.some((r) => r.type === '정기'), '정기 회차는 이미 지급했어요.'); need(s.date >= s.cycle.payDay, `정기 지급일(${s.cycle.payDay}) 전이에요.`); }
      else need(s.rounds.some((r) => r.type === '정기'), '정기 회차를 먼저 지급해야 해요.');
      const units = cycleUnits(s, base);
      const paid = []; const excluded = [];
      units.forEach((u) => u.items.forEach((r) => {
        const prev = s.payments[r.id];
        if (regular && prev) return;
        if (!regular) {
          const retry = prev && prev.status === '은행 반려' && prev.resolved && s.ledger.agencies[r.agency].bank_account_no !== prev.account;
          if (prev && !retry) return;
          if (!prev && !s.carry[r.id]) return;
        }
        const reason = gate(s, u, r, regular);
        if (reason) { excluded.push({ rid: r.id, agency: r.agency, reason }); if (regular) s.carry[r.id] = reason; return; }
        const a = u.approval;
        sod(a.approverId !== ev.actor.userId, `${r.agency} 결재자와 지급 실행자가 같아요.`);
        const lac = s.ledger.lastAccountChange[r.agency];
        sod(!lac || lac.approverId !== ev.actor.userId, `${r.agency} 계좌 변경 승인자와 지급 실행자가 같아요.`);
        paid.push({ r, amount: a.amounts ? a.amounts[r.agency] : r.amount });
      }));
      need(paid.length || regular, '추가 지급할 건이 없어요. (승인 후 2영업일이 지나야 해요, A-07)');
      const roundId = nextId(s, regular ? 'RND' : 'XRD');
      paid.forEach(({ r, amount }) => {
        const inj = s.bankInject[r.agency]; delete s.bankInject[r.agency];
        const account = s.ledger.agencies[r.agency].bank_account_no; // R23 등록계좌만
        const bank = inj === 'reject' ? { result: '반려', reason: '계좌 해지' } : inj === 'mismatch' ? { result: '성공', account: '알 수 없는 계좌 000-00-000000' } : { result: '성공', account };
        let status = '대사 완료';
        if (bank.result === '반려') status = '은행 반려';
        else if (bank.account !== account) { status = '대사 불일치'; s.ebSignals.push({ date: s.date, agency: r.agency, rid: r.id, detail: `지시 ${account} ≠ 입금 ${bank.account}` }); }
        s.payments[r.id] = { rid: r.id, agency: r.agency, round: roundId, type: regular ? '정기' : '추가', date: s.date, amount, account, bank, status, by: ev.actor.userId };
        delete s.carry[r.id];
      });
      const total = U.sum(paid.map((x) => x.amount));
      s.rounds.push({ id: roundId, type: regular ? '정기' : '추가', date: s.date, by: ev.actor.userId, count: paid.length, total, excluded });
      log(s, ev.actor, `${regular ? '정기' : '추가'} 회차 지급(R9·R10·R23): ${paid.length}건 ${U.won(total)} 지시 → 은행 회신[모의] 대사${excluded.length ? `, 제외 ${excluded.length}건(보류·이월)` : ''}`, 'event');
      paid.filter((x) => s.payments[x.r.id].status !== '대사 완료').forEach((x) => log(s, null, `대사 결과(R24): ${x.r.agency} ${s.payments[x.r.id].status}`, 'warn'));
      break;
    }
    case 'BANK_REJECT_RESOLVE': {
      needRole(ev, ['accounting']);
      const pmt = s.payments[p.rid]; need(pmt && pmt.status === '은행 반려' && !pmt.resolved, '처리할 반려 건이 없어요.');
      pmt.resolved = { date: s.date, cause: p.cause || '계좌 해지', by: ev.actor.userId };
      log(s, ev.actor, `은행 반려 원인 확인(R24): ${pmt.agency} — ${pmt.resolved.cause} → 계좌 변경 요청(9번 트랙) 필요`, 'task');
      break;
    }
    case 'FIN_WARNING': {
      needRole(ev, ['finance']); need(s.cycle, '회차가 없어요.');
      const mg = marginStats(s, base, s.cycle.period);
      const open = mg.candidates.filter((a) => !s.warned[a] && !s.warnExcluded[a]);
      const targets = p.targets || []; const excluded = p.excluded || []; const added = p.added || [];
      excluded.forEach((x) => need(x.reason, `${x.agency} 제외 사유가 필요해요(R37).`));
      added.forEach((x) => need(x.reason, `${x.agency} 수동 경고 사유가 필요해요(R37).`));
      open.forEach((a) => need(targets.includes(a) || excluded.some((x) => x.agency === a), `경고 후보 ${a}를 경고하거나 사유를 적고 제외해야 해요(R37).`));
      const all = [...new Set([...targets, ...added.map((x) => x.agency)])];
      need(all.length || excluded.length, '경고할 대상이 없어요.');
      const wid = nextId(s, 'WRN');
      all.forEach((a) => { s.warned[a] = wid; });
      excluded.forEach((x) => { s.warnExcluded[x.agency] = { wid, reason: x.reason }; });
      s.finWarnings.push({ id: wid, date: s.date, by: ev.actor.userId, targets: all, excluded, added, threshold: mg.threshold, message: p.message || '' });
      if (all.length) {
        const rid = nextId(s, 'REV');
        s.reviews.push({ id: rid, warningId: wid, targets: all, status: 'opinion_pending', createdAt: s.date, sales2: null, decision: null });
        log(s, ev.actor, `재무팀 마진 경고 발송(R37): ${all.join('·')}${excluded.length ? `, 제외 ${excluded.map((x) => x.agency).join('·')}` : ''} → 영업임원 산정 기준 재검토 작업 ${rid}, 영업2팀 의견 요청, 결재 문서 경고 표시`, 'event');
      } else log(s, ev.actor, `재무팀: 경고 후보 모두 제외 — ${excluded.map((x) => `${x.agency}(${x.reason})`).join(', ')}`, 'event');
      break;
    }
    case 'SALES2_OPINION': {
      needRole(ev, ['sales2']);
      const r = s.reviews.find((x) => x.id === p.reviewId); need(r && r.status === 'opinion_pending', '의견을 낼 재검토 작업이 없어요.');
      r.sales2 = { text: p.text, date: s.date, by: ev.actor.userId }; r.status = 'decision_pending';
      log(s, ev.actor, `영업2팀 의견(R35): ${p.text}`, 'event');
      break;
    }
    case 'CRITERIA_DECISION': {
      needRole(ev, ['sales_exec']);
      const r = s.reviews.find((x) => x.id === p.reviewId); need(r && ['opinion_pending', 'decision_pending'].includes(r.status), '결정할 재검토 작업이 없어요.');
      need(['keep', 'change_next'].includes(p.decision), '결정을 고르세요.');
      need(p.reason, '결정 사유를 적어야 해요.');
      r.decision = { decision: p.decision, reason: p.reason, by: ev.actor.userId, date: s.date, memo: p.memo || null, noSales2: !r.sales2 };
      r.status = 'decided';
      if (p.decision === 'change_next') { const from = U.periodShift(s.cycle.period, 1); s.criteria.scheduled.push({ from, reviewId: r.id, reason: p.reason }); }
      log(s, ev.actor, `산정 기준 재검토 결정(R35): ${p.decision === 'keep' ? '기준 유지' : `다음 회차(${U.periodShift(s.cycle.period, 1)})부터 기준 변경`} — ${p.reason}${r.sales2 ? '' : ' (영업2팀 의견 없음)'}`, 'event');
      break;
    }
    case 'MARGIN_CHANGE': {
      need(C.AGENCY_PRODUCTS.includes(p.product), '제품을 고르세요.');
      need(typeof p.deltaPp === 'number', '변동 폭이 필요해요.');
      const before = s.cycle ? marginStats(s, base, s.cycle.period) : null;
      s.marginDelta[p.product] = (s.marginDelta[p.product] || 0) + p.deltaPp / 100;
      const after = s.cycle ? marginStats(s, base, s.cycle.period) : null;
      log(s, ev.actor, `[모의] 제품 마진 변경(E-C): ${p.product} ${p.deltaPp > 0 ? '+' : ''}${p.deltaPp}%p`, 'mock');
      if (after) {
        const newC = after.candidates.filter((a) => !s.warned[a] && !s.warnExcluded[a]);
        log(s, null, `잠식률 재계산(R36): 경고선 ${U.pct(before.threshold)} → ${U.pct(after.threshold)}, 후보 ${after.candidates.join('·') || '없음'}${newC.length ? ` (새 후보 ${newC.join('·')} → 재무팀)` : ' (새 후보 없음 — 결론 유지 근거 기록)'}`, 'rule');
      }
      break;
    }
    case 'CRITERIA_REPLY': {
      needRole(ev, ['sales_exec']);
      const cr = s.criteria.request; need(cr && ['requested', 'no_reply'].includes(cr.status), '산정 기준표 요청이 없어요.');
      const mock = M.CRITERIA_REPLIES[p.mockId]; need(mock, '기준표를 고르세요.');
      const parsed = ev.ai && ev.ai.result ? ev.ai.result : AR.parseCriteriaReply(mock);
      cr.status = 'replied';
      s.criteria.table = { status: 'pending_confirm', table: parsed.table, text: mock.text, label: mock.label, aiSource: ev.ai ? ev.ai.source : 'rule', providedBy: ev.actor.userId, date: s.date };
      log(s, ev.actor, `산정 기준표 제공[모의]: ${mock.label} → AI ⑧ ${parsed.summary} → 재무팀 확인 대기`, 'ai');
      break;
    }
    case 'CRITERIA_CONFIRM': {
      needRole(ev, ['finance']);
      const tb = s.criteria.table; need(tb && tb.status === 'pending_confirm', '확인할 기준표가 없어요.');
      tb.status = 'confirmed'; tb.confirmedBy = ev.actor.userId;
      const rows = s.cycle ? base.rebates.filter((r) => r.period === s.cycle.period).map((r) => ({ r, cd: criteriaDiff(s, base, r) })).filter((x) => x.cd.over) : [];
      log(s, ev.actor, `산정 기준표 확인·재계산 검증(R26): 기준 초과 ${rows.length}건${rows.length ? ` (${rows.map((x) => `${x.r.agency} +${U.won(x.cd.diff)}`).join(', ')})` : ''}`, 'event');
      break;
    }
    case 'HISTORY_REPLY': {
      needRole(ev, ['sales_support']);
      const pr = s.postReview; need(pr && ['requested', 'no_reply'].includes(pr.history.status), '과거 이력 요청이 없어요.');
      const mock = M.HISTORY_REPLIES[p.mockId]; need(mock, '모의 회신을 고르세요.');
      const before = postReviewItems(s, base);
      const parsed = ev.ai && ev.ai.result ? ev.ai.result : AR.parseHistoryReply(mock);
      mergePast(s, parsed.changes.map((c) => ({ ...c, source: '이력 회신' })));
      pr.history = { ...pr.history, status: 'replied', date: s.date, label: mock.label, text: mock.text, changes: parsed.changes, aiSource: ev.ai ? ev.ai.source : 'rule' };
      const after = postReviewItems(s, base);
      log(s, ev.actor, `과거 이력 회신[모의]: ${mock.label} → AI ⑦ ${parsed.summary} → 원장 과거 버전으로 당시 기준 재판정(R22): 대상 ${U.won(before.total)} → ${U.won(after.total)}${before.total === after.total ? ' (결론 유지 근거 기록)' : ''}`, 'ai');
      break;
    }
    case 'CAUSE_REPLY': {
      needRole(ev, ['sales_support']);
      const pr = s.postReview; need(pr, '사후 검토가 없어요.');
      need(['unaware', 'aware'].includes(p.cause), '원인을 고르세요.');
      pr.cause = { cause: p.cause, text: p.text || '', date: s.date, by: ev.actor.userId };
      log(s, ev.actor, `과거 승인 원인 확인(R19·R20): ${p.cause === 'unaware' ? '합계를 몰랐음 → 시스템 한계' : '알고 전결 → 권한 위반'}`, 'event');
      break;
    }
    case 'POST_REVIEW_DECISION': {
      needRole(ev, ['sales_exec']);
      const pr = s.postReview; need(pr && pr.cause, '원인 확인이 먼저예요.');
      const gc = Object.values(s.cases).find((c) => c.kind === 'group');
      need(gc && ['confirmed', 'decided', 'superseded'].includes(gc.status), '그룹 소명(가게별) 판정이 끝난 뒤에 결론을 내요(A-14).');
      need(s.ledger.registry, '대표자 동일인·관계 시작 시점을 등기부로 확인한 뒤에 결론을 내요(R38·R39).');
      need(['ratify', 'audit'].includes(p.decision), '결정을 고르세요.');
      need(!pr.execDecision || pr.finCheck?.decision === 'return', '이미 결정했어요.');
      pr.execDecision = { decision: p.decision, reason: p.reason || '', date: s.date, by: ev.actor.userId, report: p.report || null }; pr.finCheck = null;
      log(s, ev.actor, `사후 검토 결정(R19): ${p.decision === 'ratify' ? '사후 추인' : '감사 의뢰'} → 재무팀 검토 대기(R30)`, 'event');
      break;
    }
    case 'POST_REVIEW_FIN_CHECK': {
      needRole(ev, ['finance']);
      const pr = s.postReview; need(pr && pr.execDecision && !pr.finCheck, '검토할 사후 검토 결정이 없어요.');
      sod(pr.execDecision.by !== ev.actor.userId, '사후 추인자와 검토자가 같아요.');
      need(['confirm', 'return'].includes(p.decision), '검토 결과를 고르세요.');
      pr.finCheck = { decision: p.decision, reason: p.reason || '', date: s.date, by: ev.actor.userId };
      if (p.decision === 'confirm') {
        const items = postReviewItems(s, base);
        const cause = pr.cause.cause === 'unaware' ? '시스템 한계(합산 수단 없음)' : '권한 위반(알고 전결)';
        s.exceptions.push({ date: s.date, kind: '권한 초과 지급', count: items.items.filter((i) => i.scope === '대상').length, total: items.total, cause, result: pr.execDecision.decision === 'ratify' ? '사후 추인' : '감사 의뢰' });
        if (pr.execDecision.decision === 'audit') s.audits.push({ date: s.date, target: '1~5월 권한 초과 지급', reason: cause, kind: '조사 요청' });
        log(s, ev.actor, `재무팀 검토 확정(R30): ${pr.execDecision.decision === 'ratify' ? '사후 추인' : '감사 의뢰'} ${U.won(items.total)}, 통제 예외 기록(R20: ${cause})`, 'event');
      } else log(s, ev.actor, `재무팀 검토: 영업임원에게 되돌림 — ${p.reason || ''}`, 'warn');
      break;
    }
    case 'CHANGE_REQUEST': {
      needRole(ev, ['sales_support']);
      const a = s.ledger.agencies[p.agency]; need(a, '대리점을 고르세요.');
      need(Object.keys(FIELD_LABEL).includes(p.field), '바꿀 항목을 고르세요.');
      const value = p.field === 'rebate_eligible' ? !!p.value : p.value;
      need(value !== undefined && value !== '' && value !== a[p.field], '새 값이 필요해요(지금 값과 달라야 해요).');
      const ev2 = M.CHANGE_EVIDENCE[p.evidence] || M.CHANGE_EVIDENCE.none;
      const check = ev.ai && ev.ai.result ? ev.ai.result : AR.checkChangeEvidence(p.field, ev2.attachments);
      const impact = changeImpact(s, base, p.agency, p.field, value);
      const id = nextId(s, 'CHG');
      s.changes[id] = { id, agency: p.agency, field: p.field, from: a[p.field], to: value, reason: p.reason || '', evidence: ev2.label, check, impact, status: 'fin_pending', requestedBy: ev.actor.userId, date: s.date, source: p.source || null };
      log(s, ev.actor, `거래처 정보 변경 요청(R31): ${p.agency} ${FIELD_LABEL[p.field]} "${a[p.field]}" → "${value}" / AI ⑩ ${check.summary} / 그룹 영향(R33): ${impact.dissolution ? `있음 — ${impact.leavers.join('·') || '합계 한도 아래'} 그룹 이탈` : '없음'}`, 'ai');
      break;
    }
    case 'CHANGE_APPROVE': {
      needRole(ev, ['finance']);
      const c = s.changes[p.changeId]; need(c && c.status === 'fin_pending', '승인할 변경 요청이 없어요.');
      sod(c.requestedBy !== ev.actor.userId, '변경 요청자와 승인자가 같아요.');
      if (p.decision === 'reject') { c.status = 'rejected'; c.decidedBy = ev.actor.userId; log(s, ev.actor, `변경 반려(R31): ${c.id} — ${p.reason || ''}`, 'event'); break; }
      need(c.check.ok || p.reason, '증빙이 부족하면 승인 사유가 필요해요.');
      c.approvedBy = ev.actor.userId; c.approvedAt = s.date;
      if (c.field === 'bank_account_no') { c.status = 'callback_pending'; c.callbackDeadline = U.addBizDays(s.date, C.CALLBACK_DAYS); log(s, ev.actor, `변경 승인(R31) → 계좌 변경이라 콜백 확인 대기(R32, 기존 연락처, 기한 ${c.callbackDeadline})`, 'event'); }
      else { applyChange(s, base, c, ev); }
      break;
    }
    case 'CALLBACK': {
      needRole(ev, ['finance']);
      const c = s.changes[p.changeId]; need(c && c.status === 'callback_pending', '콜백할 변경이 없어요.');
      if (p.result === 'denied') { c.status = 'rejected'; s.exceptions.push({ date: s.date, kind: '계좌 변경 부인', count: 1, total: 0, cause: `${c.agency}가 변경 요청 사실 부인`, result: '반려' }); log(s, ev.actor, `[모의] 콜백: ${c.agency} 변경 요청 사실 부인 → 반려, 통제 예외 기록(R32)`, 'warn'); break; }
      log(s, ev.actor, `[모의] 콜백 확인 완료(R32): ${c.agency}`, 'mock');
      applyChange(s, base, c, ev);
      break;
    }
    case 'SET_K': {
      needRole(ev, ['finance']); need(typeof p.k === 'number' && p.k > 0, 'k 값이 필요해요.');
      const old = s.kcoef; s.kcoef = p.k;
      log(s, ev.actor, `경고선 계수 변경(R37): k ${old} → ${p.k} — ${p.reason || '사유 없음'}`, 'event');
      break;
    }
    case 'REGISTRY_CHECK': {
      // R38·R39(v0.14): 등기부(공적 서류)로 대표자 동일인 여부와 각 항목이 같아진 날짜를 확인해요. 회사가 직접 떼요[모의]
      needRole(ev, ['sales_support']); need(s.cycle, '회차를 먼저 접수해야 해요.');
      need(!s.ledger.registry, '이미 등기부를 확인했어요.');
      const mock = M.REGISTRY_REPLIES[p.mockId]; need(mock, '등기부 확인 결과를 고르세요.');
      const parsed = ev.ai && ev.ai.result ? ev.ai.result : AR.parseRegistry(mock);
      const recs = parsed.records;
      const SINCE = { representative_name: 'repSince', address: 'addressSince', bank_account_no: 'accountSince' };
      const entries = [];
      Object.entries(recs).forEach(([ag, r]) => Object.entries(SINCE).forEach(([f, k]) => { if (r[k]) entries.push({ agency: ag, field: f, from: `(${ag} ${FIELD_LABEL[f]} 등기 전)`, to: s.ledger.agencies[ag][f], effective: r[k], source: '등기부' }); }));
      mergePast(s, entries);
      const keyOf = (ag) => `${recs[ag].rep}·${recs[ag].birth}년생`;
      const byName = {}; Object.keys(recs).forEach((ag) => { (byName[recs[ag].rep] = byName[recs[ag].rep] || []).push(ag); });
      const differ = Object.values(byName).some((list) => new Set(list.map(keyOf)).size > 1);
      s.ledger.registry = { date: s.date, by: ev.actor.userId, label: mock.label, records: recs, aiSource: ev.ai ? ev.ai.source : 'rule', relationStart: relationStart(s.ledger.agencies, recs, SINCE) };
      if (!differ) {
        Object.keys(recs).forEach((ag) => { s.ledger.agencies[ag].rep_key = keyOf(ag); });
        log(s, ev.actor, `등기부 확인[모의](R38): ${Object.keys(recs).join('·')} 대표 ${[...new Set(Object.keys(recs).map(keyOf))].join(', ')} → 같은 사람, 대표자 일치 확정 / 관계 시작(R39): ${s.ledger.registry.relationStart || '-'}`, 'ai');
      } else {
        const after = U.clone(s.ledger.agencies); Object.keys(recs).forEach((ag) => { after[ag].rep_key = keyOf(ag); });
        const bG = computeGroups(s.ledger.agencies); const aG = computeGroups(after);
        const beforeM = bG.groups.filter((g) => g.members.some((m) => recs[m])).map((g) => g.members);
        const afterM = aG.groups.filter((g) => g.members.some((m) => recs[m])).map((g) => g.members);
        const leavers = beforeM.flat().filter((m) => !afterM.some((g) => g.includes(m) && g.length > 1));
        const id = nextId(s, 'IDN');
        s.changes[id] = { id, kind: 'identity', agency: Object.keys(recs).join('·'), field: 'rep_key', from: '이름 일치(같은 사람으로 추정)', to: Object.keys(recs).map((ag) => `${ag} ${keyOf(ag)}`).join(', '), keys: Object.fromEntries(Object.keys(recs).map((ag) => [ag, keyOf(ag)])), before: beforeM, after: afterM, check: { summary: '등기부(공적 서류) 대조', ok: true }, impact: { dissolution: true, leavers }, status: 'fin_pending', requestedBy: ev.actor.userId, date: s.date };
        log(s, ev.actor, `등기부 확인[모의](R38): 이름은 같지만 다른 사람 — ${Object.keys(recs).map((ag) => `${ag} ${keyOf(ag)}`).join(', ')} → 그룹 ${beforeM.map((g) => g.join('·')).join(', ')} → ${afterM.map((g) => g.join('·')).join(', ') || '없음'} (이탈 ${leavers.join('·')}) → 재무팀 승인 대기`, 'ai');
      }
      break;
    }
    case 'IDENTITY_APPROVE': {
      needRole(ev, ['finance']);
      const c = s.changes[p.changeId]; need(c && c.kind === 'identity' && c.status === 'fin_pending', '승인할 동일인 판단이 없어요.');
      sod(c.requestedBy !== ev.actor.userId, '등기부 확인자와 승인자가 같아요.');
      if (p.decision === 'reject') { c.status = 'rejected'; c.decidedBy = ev.actor.userId; log(s, ev.actor, `동일인 판단 반려: ${c.id} — ${p.reason || ''}`, 'event'); break; }
      const pre = basisGroups(s);
      Object.entries(c.keys).forEach(([ag, k]) => { s.ledger.agencies[ag].rep_key = k; });
      s.ledger.version += 1;
      s.ledger.history.push({ version: s.ledger.version, date: s.date, reason: `${c.id} 대표자 동일인 아님(등기부)`, changes: Object.entries(c.keys).map(([ag, k]) => ({ agency: ag, field: 'rep_key', from: null, to: k })) });
      c.status = 'applied'; c.approvedBy = ev.actor.userId; c.appliedAt = s.date;
      // R41(v0.15): 다른 사람이어도 예전 그룹과 연결(주소·계좌 일치, 자금 연결 S1)이 남으면 바로 풀지 않아요
      const sig = s.cycle ? depositSignals(s, base, s.cycle.period) : { s1: [] };
      const held = [];
      (c.impact.leavers || []).forEach((l) => {
        const key = pre.byAgency[l]; if (!key) return;
        const preMembers = pre.groups.find((g) => g.key === key).members; const others = preMembers.filter((m) => m !== l);
        const links = [];
        others.forEach((m) => ['address', 'bank_account_no'].forEach((f) => { if (fieldMatch(s.ledger.agencies[l], s.ledger.agencies[m], f)) links.push({ key: f, text: `${FIELD_LABEL[f]} ${m}와 같음` }); }));
        sig.s1.filter((x) => (x.agency === l && x.owners.some((o) => others.includes(o))) || (others.includes(x.agency) && x.owners.includes(l))).forEach((x) => links.push({ key: 's1', text: `자금 연결 ${x.deposit}(${x.agency} → ${x.owners.join('·')} 계좌)` }));
        if (!links.length) return;
        held.push(l);
        s.ledger.pendingDissolution[l] = { preMembers, changeId: c.id, since: s.date, kind: 'identity', links: links.map((x) => x.text) };
        const req = [...M.CHECKLIST.owner.evidence];
        if (links.some((x) => x.key === 'address')) req.push('공간 구분 자료');
        if (links.some((x) => x.key === 'bank_account_no')) req.push('계좌 명의 확인서');
        if (links.some((x) => x.key === 's1')) req.push('납부 경위 설명서');
        const ck = `D:${l}`;
        s.cases[ck] = { key: ck, kind: 'dissolution', identity: true, agency: l, title: `관계 해소·실제 운영자 확인 ${l}`, members: [l], links: links.map((x) => x.text), required: [{ key: 'owner', label: `${M.CHECKLIST.owner.label}(남은 연결: ${links.map((x) => x.text).join(', ')})`, evidence: req }], requiredNames: req, shared: {}, status: 'requested', sentAt: s.date, deadline: U.addBizDays(s.date, C.INQUIRY_DAYS), letter: '대표자는 다른 분으로 확인됐지만 주소·자금 연결이 남아 있어 실제 운영자와 별도 운영 여부를 확인하고자 합니다.', replies: [], judgments: [], resends: 0, insufficientCount: 0, dissolution: true };
      });
      if (held.length) log(s, null, `그룹 영향(R41): ${held.map((l) => `${l} — ${s.ledger.pendingDissolution[l].links.join(', ')}`).join(' / ')} → 동명이인이어도 연결이 남아 관계 해소·실제 운영자 확인 요청, 확인 전까지 변경 전 그룹 기준 유지`, 'rule');
      const keys = s.cycle ? cycleUnits(s, base).map((u) => u.key) : [];
      const gone = Object.values(s.cases).filter((x) => x.kind === 'group' && x.status !== 'superseded' && !keys.includes(x.key));
      gone.forEach((g) => { g.status = 'superseded'; g.children.forEach((k) => { if (s.cases[k]) s.cases[k].status = 'superseded'; }); });
      log(s, ev.actor, `원장 v${s.ledger.version}(R38): 대표자 동일인 아님 반영 — ${held.length ? `대표자 일치만 풀고 그룹은 변경 전 기준 유지(R41), 해소 확인 시 ${c.after.map((g) => g.join('·')).join(', ') || '없음'}` : `그룹 ${c.after.map((g) => g.join('·')).join(', ') || '없음'}으로 다시 계산`}, 미지급 건 다시 판정(R6)${gone.length ? `, 이전 그룹 소명 종료(${gone.map((g) => g.title).join(', ')})` : ''}`, 'event');
      break;
    }
    case 'MONTHLY_SIGN': {
      needRole(ev, ['finance']);
      s.monthlySigned = { date: s.date, by: ev.actor.userId, text: p.text || '' };
      log(s, ev.actor, '월간 통제 보고서 검토·서명(R30)', 'event');
      break;
    }
    case 'BLOCKED_ATTEMPT': {
      s.blocked.push({ date: s.date, actor: actorName(ev.actor), attempted: p.attempted, reason: p.reason });
      log(s, ev.actor, `차단됨: ${p.reason}`, 'block');
      break;
    }
    default: throw new RuleError(`알 수 없는 사건: ${t}`);
  }
  tick(s);
}

// R7·R27·R32 지급 관문
function gate(s, u, r, regular) {
  const a = u.approval;
  if (!a) return u.needsInquiry ? '소명·결재 대기' : '결재 대기';
  if (a.role !== u.approverRole) return `승인자 불일치(R7: 필요 ${ROLE[u.approverRole]}, 기록 ${ROLE[a.role]})`;
  if (['hold', 'reject'].includes(a.decision)) return a.decision === 'hold' ? '결재 보류' : '결재 반려';
  if (a.decision === 'partial' && !a.agencies.includes(r.agency)) return '일부 승인에서 제외';
  if (!s.ledger.agencies[r.agency].rebate_eligible) return '지급 대상 아님(R27)';
  const pend = Object.values(s.changes).find((c) => c.agency === r.agency && c.field === 'bank_account_no' && c.status === 'callback_pending');
  if (pend) return '계좌 변경 콜백 대기(R32)';
  if (!regular && U.addBizDays(a.date, C.EXTRA_DAYS) > s.date) return `추가 회차는 승인 후 ${C.EXTRA_DAYS}영업일 뒤(A-07)`;
  return null;
}

function applyChange(s, base, c, ev) {
  const impact = changeImpact(s, base, c.agency, c.field, c.to);
  const pre = basisGroups(s);
  s.ledger.agencies[c.agency][c.field] = c.to;
  s.ledger.version += 1;
  s.ledger.history.push({ version: s.ledger.version, date: s.date, reason: `${c.id} ${c.agency} ${FIELD_LABEL[c.field]} 변경`, changes: [{ agency: c.agency, field: c.field, from: c.from, to: c.to }] });
  if (c.field === 'bank_account_no') s.ledger.lastAccountChange[c.agency] = { approverId: c.approvedBy, date: s.date, changeId: c.id };
  c.status = 'applied'; c.appliedAt = s.date;
  log(s, ev.actor, `원장 v${s.ledger.version} 반영(E-M): ${c.agency} ${FIELD_LABEL[c.field]} → ${c.to}`, 'event');
  if (impact.dissolution) {
    impact.leavers.forEach((l) => {
      const key = pre.byAgency[l]; const preMembers = key ? pre.groups.find((g) => g.key === key).members : impact.beforeMembers;
      s.ledger.pendingDissolution[l] = { preMembers, changeId: c.id, since: s.date };
      const ck = `D:${l}`;
      s.cases[ck] = { key: ck, kind: 'dissolution', agency: l, title: `관계 해소 ${l}`, members: [l], required: [{ key: 'dissolution', label: M.CHECKLIST.dissolution.label, evidence: M.CHECKLIST.dissolution.evidence }], requiredNames: M.CHECKLIST.dissolution.evidence, shared: {}, status: 'requested', sentAt: s.date, deadline: U.addBizDays(s.date, C.INQUIRY_DAYS), letter: '관계 해소 증빙을 제출해 주세요.', replies: [], judgments: [], resends: 0, insufficientCount: 0, dissolution: true };
    });
    log(s, null, `그룹 영향(R33): ${impact.leavers.join('·')} 그룹 이탈 → 관계 해소 소명 요청, 확인 전까지 변경 전 그룹 기준 유지`, 'rule');
  } else {
    log(s, null, '그룹 영향 없음 → 미지급 건 다시 판정(R6)', 'rule');
  }
}

// 관계 해소 소명 확인 → 다음 회차부터 새 기준 (JUDGE 뒤에 매번 확인)
function settleDissolution(s) {
  Object.entries(s.ledger.pendingDissolution).forEach(([ag, pd]) => {
    const cs = s.cases[`D:${ag}`];
    if (cs && cs.status === 'confirmed' && !pd.resolvedFrom) { pd.resolvedFrom = U.periodShift(s.cycle ? s.cycle.period : C.CYCLE_PERIOD, 1); log(s, null, `관계 해소 확인: ${ag} → ${pd.resolvedFrom} 회차부터 새 그룹 기준(R33), 이번 회차는 변경 전 기준`, 'rule'); }
  });
}

// ───────────────────────── 재생
function replay(base, events) {
  const s = initialState(base);
  s.trace = [];
  events.forEach((ev, i) => { apply(s, base, ev); settleDissolution(s); s.trace.push({ n: i + 1, type: ev.type, actor: actorName(ev.actor), date: s.date }); });
  return s;
}

// 새 사건을 적용해 보고, 어기면 오류를 던져요
function tryApply(base, events, ev) {
  const s = replay(base, events);
  apply(s, base, ev); settleDissolution(s);
  return s;
}

module.exports = {
  RuleError, initialState, replay, tryApply, computeGroups, basisGroups, cycleUnits, depositSignals, rateStats, marginStats, criteriaDiff,
  postReviewItems, itemStatus, caseStatusLabel, agencyRequired, inquiryReplyInput, unitTitle, changeImpact, ledgerAt, FIELD_LABEL,
};
