'use strict';
// 화면용 상태(상황판·업무함·기록)와 초안 문맥을 만들어요. 모든 숫자는 엔진 계산값이에요.
const C = require('./config');
const U = require('./util');
const M = require('./mocks');
const E = require('./engine');

const ROLE = C.ROLE_LABEL;
const DEC = { approve: '승인', partial: '일부 승인', reduce: '기준 근거 감액 승인', hold: '보류', reject: '반려' };
const CAND = { confirm: '소명 확인', supplement: '보완 요청', insufficient: '소명 불충분', registry_error: '등록정보 오류' };
const CAND_OWNER = { confirm: '관계 해소 확인(별도 운영)', supplement: '보완 요청', insufficient: '소명 불충분', same_owner: '실제 운영자 동일·차명 의심 → 감사 의뢰' };

function agencyName(s, id) { const a = s.ledger.agencies[id]; return a ? `${id} ${a.name}` : id; }

function buildView(s, base, aiStatus) {
  const units = E.cycleUnits(s, base);
  const period = s.cycle ? s.cycle.period : C.CYCLE_PERIOD;
  const sig = E.depositSignals(s, base, period);
  const rs = E.rateStats(base, period);
  const mg = E.marginStats(s, base, period);
  const pr = E.postReviewItems(s, base);
  const G = E.basisGroups(s);

  const unitRows = units.map((u) => ({
    key: u.key, title: E.unitTitle(u), isGroup: u.isGroup, members: u.groupMembers,
    fields: u.fields.map((f) => E.FIELD_LABEL[f]), sum: u.sum, approver: ROLE[u.approverRole], approverRole: u.approverRole,
    needsInquiry: u.needsInquiry, validCase: u.validCase, repUnverified: u.repUnverified, caseStatus: u.case ? E.caseStatusLabel(u.case.status) : null,
    approval: u.approval ? { ...u.approval, decisionLabel: DEC[u.approval.decision], approverName: (C.USERS.find((x) => x.id === u.approval.approverId) || {}).name } : null,
    s1: u.s1, rateSignal: u.rateSignal, warned: u.warned, notice: s.notices[u.key] || null,
    items: u.items.map((r) => {
      const cd = E.criteriaDiff(s, base, r);
      return { id: r.id, agency: r.agency, name: s.ledger.agencies[r.agency].name, amount: r.amount, sales: r.sales, rate: r.amount / r.sales, status: E.itemStatus(s, u, r), carry: s.carry[r.id] || null, payment: s.payments[r.id] || null, criteria: cd };
    }),
  }));

  const items = unitRows.flatMap((u) => u.items);
  const by = (st) => items.filter((i) => i.status === st);
  const metrics = s.cycle ? {
    count: items.length, total: U.sum(items.map((i) => i.amount)),
    groups: unitRows.filter((u) => u.isGroup).length,
    reconciled: by('대사 완료').length, reconciledAmount: U.sum(by('대사 완료').map((i) => (i.payment ? i.payment.amount : 0))),
    carried: items.filter((i) => ['보류(이월)', '지급 예정(추가)'].includes(i.status)).length,
    pendingInquiry: unitRows.filter((u) => u.needsInquiry).length,
    exceptions: by('은행 반려').length + by('대사 불일치').length,
  } : null;

  // 기존 방식(거래처 단위 심사)이었다면
  const legacy = s.cycle ? (() => {
    const rows = base.rebates.filter((r) => r.period === period);
    const overSingle = rows.filter((r) => r.amount > C.LIMIT);
    const grp = unitRows.filter((u) => u.isGroup && u.sum > C.LIMIT);
    return { teamAll: rows.length - overSingle.length, bypassCount: grp.reduce((a, u) => a + u.items.length, 0), bypassAmount: U.sum(grp.map((u) => u.sum)) };
  })() : null;

  // 막아야 할 실패 상태 점검(정상이라면 비어 있어야 해요)
  const failures = [];
  Object.values(s.payments).forEach((p) => {
    const u = units.find((x) => x.items.some((r) => r.id === p.rid));
    if (u && u.sum > C.LIMIT && u.approval && u.approval.role === 'sales_support') failures.push(`한도 초과 그룹이 팀 전결로 지급: ${p.rid}`);
    if (!s.ledger.agencies[p.agency].rebate_eligible) failures.push(`지급 대상 아님에 지급: ${p.rid}`);
  });

  return {
    flowVersion: C.FLOW_VERSION, date: s.date, weekday: U.weekday(s.date), ai: aiStatus,
    users: C.USERS, roleLabel: ROLE,
    cycle: s.cycle, metrics, legacy, failures, units: unitRows,
    groups: G.groups.map((g) => ({ ...g, fieldLabels: g.fields.map((f) => E.FIELD_LABEL[f]) })),
    signals: {
      window: sig.window, s1: sig.s1, s2: sig.s2, s2Repeat: sig.s2Repeat, eb: s.ebSignals,
      rate: { median: rs.median, signal: rs.signal, top: Object.entries(rs.avg).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a, v]) => ({ agency: a, avg: v })) },
    },
    margin: {
      threshold: mg.threshold, median: mg.median, mad: mg.mad, k: mg.k, gpm: mg.gpm, delta: s.marginDelta, candidates: mg.candidates,
      rows: mg.rows.slice(0, 10).map((r) => ({ ...r, warned: s.warned[r.agency] || null, excluded: s.warnExcluded[r.agency] || null })),
      openCandidates: mg.candidates.filter((a) => !s.warned[a] && !s.warnExcluded[a]),
    },
    warnings: s.finWarnings, reviews: s.reviews, criteria: s.criteria,
    cases: Object.values(s.cases).map((c) => ({ ...c, statusLabel: E.caseStatusLabel(c.status) })),
    postReview: s.postReview ? { ...s.postReview, ...pr } : null,
    changes: Object.values(s.changes),
    ledger: { version: s.ledger.version, history: s.ledger.history, past: s.ledger.past, pendingDissolution: s.ledger.pendingDissolution, registry: s.ledger.registry || null, discrepancies: s.ledger.discrepancies || [], repKeys: Object.fromEntries(Object.values(s.ledger.agencies).filter((a) => a.rep_key).map((a) => [a.id, a.rep_key])) },
    rounds: s.rounds, audits: s.audits, exceptions: s.exceptions, blocked: s.blocked, monthlySigned: s.monthlySigned || null,
    log: [...s.log].reverse(),
    agencies: Object.values(s.ledger.agencies).map((a) => ({ id: a.id, name: a.name })),
  };
}

// ───────────────────────── 업무함
function tasksFor(s, base, v) {
  const T = [];
  const add = (role, t) => T.push({ role, ...t });
  const units = v.units;

  if (!s.cycle) add('sales_support', { title: `${C.CYCLE_PERIOD} 정산 회차 접수`, detail: '장려금 신청 40건을 접수해요. 접수하면 그룹 판정·신호·경고선이 계산돼요.', actions: [{ label: '회차 접수', type: 'RUN_CYCLE', payload: { period: C.CYCLE_PERIOD }, primary: true }] });

  if (s.cycle && !s.ledger.registry && units.some((u) => u.isGroup)) {
    const gs = units.filter((u) => u.isGroup);
    add('sales_support', { title: `대표자 동일인·관계 시작 확인(등기부) — ${gs.map((u) => u.title).join(', ')}`, detail: '이름만 같으면 같은 사람으로 추정해 묶었어요(R38). 등기부로 대표 생년·취임일, 주소 이전일, 계좌 등록일을 확인해요. 다른 사람이면 그룹이 다시 계산되고, 날짜는 1~5월 사후 검토에 쓰여요(R39). 확인 전에는 그룹 결재가 열리지 않아요.', form: [{ name: 'mockId', label: '[모의] 등기부 확인 결과', kind: 'select', options: Object.entries(M.REGISTRY_REPLIES).map(([k, x]) => [k, x.label]), default: 'same_all' }], actions: [{ label: '확인 결과 등록', type: 'REGISTRY_CHECK', payload: {}, primary: true }] });
  }

  units.forEach((u) => {
    const cs = s.cases[u.key];
    if (u.needsInquiry && !cs) { const raw = E.cycleUnits(s, base).find((x) => x.key === u.key); add('sales_support', { title: `소명 요청 — ${u.title} (가게별 ${u.members.length}통)`, detail: `합계 ${U.won(u.sum)} · 가게마다 걸린 이유에 맞는 증빙만 요청해요: ${u.members.map((m) => `${m} ${E.agencyRequired(raw, m).names.length}개`).join(', ')}. 함께 쓰는 계약서는 한쪽이 내면 둘 다 인정해요.`, draft: { kind: 'inquiry_letter', ref: u.key, field: 'text', label: 'AI ① 요청서 초안' }, actions: [{ label: '요청서 발송 승인', type: 'SEND_INQUIRY', payload: { unitKey: u.key }, primary: true, textField: 'text' }] }); }
    if (u.needsInquiry && !s.notices[u.key]) add('sales2', { title: `보류 통지 — ${u.title}`, detail: '소명·결재가 끝날 때까지 정기 지급에서 빠져요. 대리점에 미리 알려요(R11).', draft: { kind: 'hold_notice', ref: u.key, field: 'text', label: 'AI ⑤ 통지문 초안' }, actions: [{ label: '통지 발송 승인', type: 'HOLD_NOTICE', payload: { unitKey: u.key }, primary: true, textField: 'text' }] });
    const canApprove = !u.approval && (!u.needsInquiry || (cs && cs.status === 'decided'));
    const confirmedAg = cs && cs.confirmed ? cs.confirmed : u.members;
    const kids = cs && cs.children ? cs.children.map((k) => s.cases[k]) : [];
    if (canApprove && !u.repUnverified && u.approverRole === 'sales_exec') {
      add('sales_exec', {
        title: `결재 — ${u.title} ${U.won(u.sum)}`,
        detail: `한도 ${U.won(C.LIMIT)} 초과(그룹 합계 기준) → 영업임원 결재(R3). 가게별 소명: ${kids.length ? kids.map((k) => `${k.agency} ${E.caseStatusLabel(k.status)}`).join(', ') : (u.caseStatus || '불필요')}${u.warned.length ? ' · 재무 마진 경고 있음' : ''}${s.criteria.table && s.criteria.table.status === 'confirmed' ? ' · 산정 기준표 확인됨' : ''}`,
        draft: { kind: 'approval_doc', ref: u.key, field: 'doc', label: 'AI ④ 결재 문서 초안' },
        form: [
          { name: 'decision', label: '결정', kind: 'select', options: [['approve', '전체 승인'], ['partial', '일부 승인'], ['reduce', '기준 근거 감액 승인'], ['hold', '보류'], ['reject', '반려']], default: confirmedAg.length === u.members.length ? 'approve' : (confirmedAg.length ? 'partial' : 'hold') },
          { name: 'agencies', label: '일부 승인 대상(소명 확인된 곳)', kind: 'multi', options: u.members.map((m) => [m, `${m}${confirmedAg.includes(m) ? ' ✓' : ''}`]), default: confirmedAg },
          { name: 'reason', label: '사유', kind: 'text' },
        ],
        actions: [{ label: '결재', type: 'APPROVE', payload: { unitKey: u.key }, primary: true, textField: 'doc' }],
      });
    }
    kids.filter((k) => ['carry', 'insufficient'].includes(k.status)).forEach((k) => add('sales_exec', { title: `감사 의뢰 판단 — ${k.title}`, detail: `소명 상태: ${E.caseStatusLabel(k.status)}. 감사 의뢰는 조사 요청이지 부정 확정이 아니에요(R15).`, form: [{ name: 'reason', label: '사유', kind: 'text' }], actions: [{ label: '감사 의뢰', type: 'AUDIT_REFER', payload: { caseKey: k.key } }] }));
  });

  const teamUnits = units.filter((u) => !u.approval && !u.needsInquiry && u.approverRole === 'sales_support');
  if (teamUnits.length) add('sales_support', { title: `전결 — 단독 ${teamUnits.length}건 ${U.won(U.sum(teamUnits.map((u) => u.sum)))}`, detail: '그룹이 아니고 한도 이하이며 신호가 없는 건이에요. 소명을 판정한 사람은 같은 건을 전결할 수 없어요(R29).', actions: [{ label: '일괄 전결', type: 'APPROVE_BATCH', payload: { unitKeys: teamUnits.map((u) => u.key) }, primary: true }] });

  Object.values(s.cases).forEach((c) => {
    if (c.kind === 'group') return;
    const last = c.replies.length ? c.replies[c.replies.length - 1].analysis : null;
    if (['requested', 'supplement'].includes(c.status)) {
      const opts = M.replyOptions(c, last);
      add('external', { title: `[모의] 대리점 회신 입력 — ${c.title}`, detail: `기한 ${c.deadline} · 요청 증빙 ${c.requiredNames.length}개${c.status === 'supplement' ? ` · 보완 요청: ${last.missing.join(', ')}` : ''}. 회신 유형을 고르면 AI ②가 증빙을 대조해요.`, form: [{ name: 'mockId', label: '회신 유형', kind: 'select', options: opts.map((k) => [k, M.REPLY_TYPES[k].label]), default: opts.includes('supplement') ? 'supplement' : opts[0] }], actions: [{ label: '회신 입력', type: 'INQUIRY_REPLY', payload: { caseKey: c.key }, primary: true }] });
    }
    if (c.status === 'replied') {
      const an = c.replies[c.replies.length - 1].analysis;
      add('sales_support', { title: `소명 판정 — ${c.title}`, detail: `AI ② ${an.summary} → 후보 "${(c.identity ? CAND_OWNER : CAND)[an.candidate]}"${c.identity ? ` · 남은 연결: ${c.links.join(', ')} (R41)` : ''}`, analysis: an, draft: an.candidate === 'supplement' ? { kind: 'supplement', ref: c.key, field: 'text', label: 'AI ③ 보완 요청서 초안' } : null, form: [{ name: 'decision', label: '판정', kind: 'select', options: Object.entries(c.identity ? CAND_OWNER : CAND), default: an.candidate }, { name: 'reason', label: '사유(후보와 다르면 필수)', kind: 'text' }], actions: [{ label: '판정', type: 'JUDGE_INQUIRY', payload: { caseKey: c.key }, primary: true, textField: 'text' }] });
    }
    if (c.status === 'no_reply') add('sales_support', { title: `재요청 — ${c.title}`, detail: '기한이 지났어요. 1회 재요청 후에도 없으면 1회 이월하고 영업임원이 판단해요(R14).', actions: [{ label: '재요청 발송', type: 'RESEND_INQUIRY', payload: { caseKey: c.key }, primary: true }] });
    if (c.status === 'registry_error' && c.registryHint && !Object.values(s.changes).some((x) => x.source === c.key)) add('sales_support', { title: `등록정보 정정 요청 — ${c.registryHint.agency}`, detail: `소명 회신에서 확인된 오류: ${E.FIELD_LABEL[c.registryHint.field]} → ${c.registryHint.newValue}. 9번 변경 트랙(재무팀 승인)으로 보내요.`, actions: [{ label: '변경 요청', type: 'CHANGE_REQUEST', payload: { agency: c.registryHint.agency, field: c.registryHint.field, value: c.registryHint.newValue, evidence: 'addr_proof', source: c.key, reason: '소명 회신에서 확인된 등록정보 오류' }, primary: true }] });
  });

  // 재무팀
  if (s.cycle && v.margin.openCandidates.length) add('finance', {
    title: `마진 경고 판단 — 후보 ${v.margin.openCandidates.join('·')}`,
    detail: `경고선 ${U.pct(v.margin.threshold)} (중간값 ${U.pct(v.margin.median)} + ${v.margin.k}×MAD). 경고하지 않을 후보는 사유를 적어요(R37).`,
    draft: { kind: 'fin_warning', ref: v.margin.openCandidates.join(','), field: 'message', label: 'AI ⑫ 경고 메시지 초안' },
    form: [
      { name: 'targets', label: '경고 대상', kind: 'multi', options: v.margin.openCandidates.map((a) => [a, a]), default: v.margin.openCandidates },
      { name: 'excludeReason', label: '빠진 후보 제외 사유', kind: 'text' },
      { name: 'addAgency', label: '후보 밖 수동 경고(선택)', kind: 'select', options: [['', '없음'], ...v.margin.rows.filter((r) => !r.candidate && !r.warned).map((r) => [r.agency, `${r.agency} (${U.pct(r.erosion, 0)})`])], default: '' },
      { name: 'addReason', label: '수동 경고 사유', kind: 'text' },
    ],
    actions: [{ label: '경고 발송', type: 'FIN_WARNING', payload: { form: true }, primary: true, textField: 'message' }],
  });
  if (s.cycle && !v.margin.openCandidates.length && s.finWarnings.length) {
    const manual = v.margin.rows.filter((r) => !r.candidate && !r.warned && r.erosion >= 0.8);
    if (manual.length) add('finance', { title: `수동 경고 검토 — ${manual.map((r) => r.agency).join('·')}`, detail: `분포 기준 후보는 아니지만 잠식률이 80% 이상이에요(${manual.map((r) => `${r.agency} ${U.pct(r.erosion, 0)}`).join(', ')}). 절대 수준을 보고 수동 경고할지 판단해요(R37).`, form: [{ name: 'addAgency', label: '수동 경고 대상', kind: 'select', options: manual.map((r) => [r.agency, r.agency]), default: manual[0].agency }, { name: 'addReason', label: '사유', kind: 'text' }], actions: [{ label: '수동 경고 발송', type: 'FIN_WARNING', payload: { form: true } }] });
  }
  Object.values(s.changes).filter((c) => c.kind === 'identity' && c.status === 'fin_pending').forEach((c) => add('finance', { title: `동일인 아님 승인 — ${c.agency}`, detail: `등기부: ${c.to}. 그룹 ${c.before.map((g) => g.join('·')).join(', ')} → ${c.after.map((g) => g.join('·')).join(', ') || '없음'} (이탈 ${c.impact.leavers.join('·')}). 승인하면 결재자·소명·사후 검토가 다시 계산돼요(R38·R6). 다만 예전 그룹과 주소·계좌·자금 연결이 남은 곳은 실제 운영자 확인 전까지 그룹을 유지해요(R41).`, form: [{ name: 'reason', label: '사유', kind: 'text' }], actions: [{ label: '승인', type: 'IDENTITY_APPROVE', payload: { changeId: c.id, decision: 'approve' }, primary: true }, { label: '반려', type: 'IDENTITY_APPROVE', payload: { changeId: c.id, decision: 'reject' } }] }));
  Object.values(s.changes).filter((c) => c.kind !== 'identity').forEach((c) => {
    if (c.status === 'fin_pending') add('finance', { title: `거래처 정보 변경 승인 — ${c.agency} ${E.FIELD_LABEL[c.field]}`, detail: `"${c.from}" → "${c.to}" · 요청 ${(C.USERS.find((x) => x.id === c.requestedBy) || {}).name} · AI ⑩ ${c.check.summary} · 그룹 영향: ${c.impact.dissolution ? `있음(${c.impact.leavers.join('·') || '합계 한도 아래'} 이탈 → 관계 해소 소명, 변경 전 기준 유지)` : '없음'}`, form: [{ name: 'reason', label: '사유', kind: 'text' }], actions: [{ label: '승인', type: 'CHANGE_APPROVE', payload: { changeId: c.id, decision: 'approve' }, primary: true }, { label: '반려', type: 'CHANGE_APPROVE', payload: { changeId: c.id, decision: 'reject' } }] });
    if (c.status === 'callback_pending') add('finance', { title: `[모의] 계좌 변경 콜백 — ${c.agency}`, detail: `기존 등록 연락처로 확인해요(R32). 확인 전엔 새 계좌로 지급할 수 없어요. 기한 ${c.callbackDeadline}`, actions: [{ label: '확인 완료', type: 'CALLBACK', payload: { changeId: c.id, result: 'confirmed' }, primary: true }, { label: '요청 사실 부인', type: 'CALLBACK', payload: { changeId: c.id, result: 'denied' } }] });
  });
  if (s.criteria.table && s.criteria.table.status === 'pending_confirm') add('finance', { title: '산정 기준표 확인·재계산 검증', detail: `${s.criteria.table.label} — AI ⑧ 해석 결과를 확인하면 기준 대비 차액이 결재 문서에 들어가요(R26).`, actions: [{ label: '확인', type: 'CRITERIA_CONFIRM', payload: {}, primary: true }] });
  if (s.postReview && s.postReview.execDecision && !s.postReview.finCheck) add('finance', { title: `사후 검토 확정 — ${s.postReview.execDecision.decision === 'ratify' ? '사후 추인' : '감사 의뢰'}`, detail: `영업임원 결정을 검토해요. 확정하면 통제 예외로 기록돼요(R20·R30).`, form: [{ name: 'reason', label: '사유', kind: 'text' }], actions: [{ label: '확정', type: 'POST_REVIEW_FIN_CHECK', payload: { decision: 'confirm' }, primary: true }, { label: '되돌림', type: 'POST_REVIEW_FIN_CHECK', payload: { decision: 'return' } }] });
  if (s.cycle && s.log.length > 10) add('finance', { title: '월간 통제 보고서 검토(R30)', detail: s.monthlySigned ? `서명함 ${s.monthlySigned.date}` : '원장 변경·차단·보류·사후 검토·미처리 후보를 모은 보고서예요.', draft: { kind: 'monthly_report', ref: 'month', field: 'text', label: 'AI ⑨ 보고서 초안' }, actions: [{ label: '검토 서명', type: 'MONTHLY_SIGN', payload: {}, textField: 'text' }], low: true });

  // 영업임원: 산정 기준
  if (s.criteria.request && ['requested', 'no_reply'].includes(s.criteria.request.status)) add('sales_exec', { title: '장려금 산정 기준표 제공', detail: `율 신호가 있어 산정 기준을 확인해요(R26). 기한 ${s.criteria.request.deadline}`, form: [{ name: 'mockId', label: '[모의] 기준표', kind: 'select', options: Object.entries(M.CRITERIA_REPLIES).map(([k, x]) => [k, x.label]), default: 'rate12' }], actions: [{ label: '기준표 제공', type: 'CRITERIA_REPLY', payload: {}, primary: true }] });
  s.reviews.forEach((r) => {
    if (r.status === 'opinion_pending') add('sales2', { title: `기준 재검토 의견 — ${r.targets.join('·')}`, detail: '재무팀 마진 경고에 대한 대리점 매출·관계 의견이에요.', form: [{ name: 'text', label: '의견', kind: 'textarea', default: M.SALES2_OPINIONS.caution }], actions: [{ label: '의견 제출', type: 'SALES2_OPINION', payload: { reviewId: r.id }, primary: true }] });
    if (['opinion_pending', 'decision_pending'].includes(r.status)) add('sales_exec', { title: `산정 기준 재검토 — ${r.targets.join('·')}`, detail: `재무 경고 ${r.warningId}${r.sales2 ? ` · 영업2팀: ${r.sales2.text}` : ' · 영업2팀 의견 대기'}. 기준 변경은 다음 회차부터만(R35).`, draft: { kind: 'criteria_memo', ref: r.id, field: 'memo', label: 'AI ⑪ 재검토 메모' }, form: [{ name: 'decision', label: '결정', kind: 'select', options: [['change_next', '다음 회차부터 기준 변경'], ['keep', '기준 유지']], default: 'change_next' }, { name: 'reason', label: '사유', kind: 'text', default: '이번 회차는 유지하고 다음 회차부터 단계 조정' }], actions: [{ label: '결정', type: 'CRITERIA_DECISION', payload: { reviewId: r.id }, primary: true, textField: 'memo' }] });
  });

  // 사후 검토
  const pr = s.postReview;
  if (pr) {
    if (['requested', 'no_reply'].includes(pr.history.status)) add('sales_support', { title: '과거 마스터 변경 이력 회신', detail: `1~5월 당시에도 같은 그룹이었는지 확인해요(R21). 기한 ${pr.history.deadline}`, form: [{ name: 'mockId', label: '[모의] 이력 회신', kind: 'select', options: Object.entries(M.HISTORY_REPLIES).map(([k, x]) => [k, x.label]), default: 'no_change' }], actions: [{ label: '이력 회신', type: 'HISTORY_REPLY', payload: {}, primary: true }] });
    if (!pr.cause) add('sales_support', { title: '과거 승인 원인 확인', detail: '1~5월 전결 당시 그룹 합계를 알고 있었는지 답해요(R19·R20).', form: [{ name: 'cause', label: '원인', kind: 'select', options: [['unaware', '합계를 몰랐음(시스템 한계)'], ['aware', '알고 전결(권한 위반)']], default: 'unaware' }, { name: 'text', label: '설명', kind: 'text' }], actions: [{ label: '회신', type: 'CAUSE_REPLY', payload: {}, primary: true }] });
    const gc = Object.values(s.cases).find((c) => c.kind === 'group');
    const judged = gc && ['confirmed', 'decided'].includes(gc.status);
    if (pr.cause && judged && s.ledger.registry && (!pr.execDecision || (pr.finCheck && pr.finCheck.decision === 'return'))) add('sales_exec', { title: `사후 검토 결론 — ${v.postReview.items.filter((i) => i.scope === '대상').length}건 ${U.won(v.postReview.total)}`, detail: `${v.postReview.basis} · 원인: ${pr.cause.cause === 'unaware' ? '시스템 한계' : '권한 위반'} · 그룹 소명: ${E.caseStatusLabel(gc.status)}. 자동 회수는 없어요.`, draft: { kind: 'post_review_report', ref: 'post', field: 'report', label: 'AI ⑥ 사후 검토 보고서' }, form: [{ name: 'decision', label: '결정', kind: 'select', options: [['ratify', '사후 추인'], ['audit', '감사 의뢰']], default: pr.cause.cause === 'unaware' ? 'ratify' : 'audit' }, { name: 'reason', label: '사유', kind: 'text' }], actions: [{ label: '결정', type: 'POST_REVIEW_DECISION', payload: {}, primary: true, textField: 'report' }] });
  }

  // 회계
  if (s.cycle && !s.rounds.some((r) => r.type === '정기')) add('accounting', { title: `정기 회차 지급 — ${s.cycle.payDay}`, detail: s.date >= s.cycle.payDay ? '관문을 통과한 건만 지급하고, 나머지는 보류(이월)돼요(R9). 등록계좌로만 지시해요(R23).' : `정기 지급일 전이에요(지금 ${s.date}). 날짜를 넘겨야 해요.`, actions: [{ label: '정기 지급 실행', type: 'PAY_REGULAR', payload: {}, primary: s.date >= s.cycle.payDay }] });
  const extraReady = v.units.some((u) => u.items.some((i) => i.status === '지급 예정(추가)')) || Object.values(s.payments).some((p) => p.status === '은행 반려' && p.resolved && s.ledger.agencies[p.agency].bank_account_no !== p.account);
  if (s.rounds.some((r) => r.type === '정기') && extraReady) add('accounting', { title: '추가 회차 지급', detail: `승인 후 ${C.EXTRA_DAYS}영업일이 지난 보류 건을 관문을 다시 통과시켜 지급해요(R10·A-07).`, actions: [{ label: '추가 지급 실행', type: 'PAY_EXTRA', payload: {}, primary: true }] });
  Object.values(s.payments).filter((p) => p.status === '은행 반려' && !p.resolved).forEach((p) => add('accounting', { title: `은행 반려 원인 확인 — ${p.agency}`, detail: `${p.rid} ${U.won(p.amount)} · 사유 ${p.bank.reason}`, actions: [{ label: '원인 확인(계좌 해지)', type: 'BANK_REJECT_RESOLVE', payload: { rid: p.rid, cause: '계좌 해지' }, primary: true }] }));
  Object.values(s.payments).filter((p) => p.status === '은행 반려' && p.resolved && !Object.values(s.changes).some((c) => c.agency === p.agency && c.field === 'bank_account_no')).forEach((p) => add('sales_support', { title: `계좌 변경 요청 — ${p.agency}`, detail: '은행 반려(계좌 해지) 원인이 확인됐어요. 새 계좌를 9번 변경 트랙으로 요청해요.', form: [{ name: 'value', label: '새 계좌', kind: 'text', default: '신한 110-222-333444' }], actions: [{ label: '변경 요청', type: 'CHANGE_REQUEST', payload: { agency: p.agency, field: 'bank_account_no', evidence: 'account_proof', reason: '은행 반려(계좌 해지)' }, primary: true }] }));

  return T;
}

// ───────────────────────── 초안 문맥 (숫자는 엔진 값만)
function draftContext(s, base, v, kind, ref) {
  const unit = v.units.find((u) => u.key === ref);
  switch (kind) {
    case 'inquiry_letter': {
      const raw = E.cycleUnits(s, base).find((u) => u.key === ref);
      return { letters: raw.members.map((m) => ({ name: agencyName(s, m), items: E.agencyRequired(raw, m).sections })), deadline: U.addBizDays(s.date, C.INQUIRY_DAYS) };
    }
    case 'supplement': {
      const c = s.cases[ref]; const an = c.replies[c.replies.length - 1].analysis;
      return { names: agencyName(s, c.agency), missing: an.missing, deadline: U.addBizDays(s.date, C.SUPP_DAYS) };
    }
    case 'hold_notice':
      return { names: unit.members.map((m) => agencyName(s, m)).join(', '), period: s.cycle.period, payDay: s.cycle.payDay, expected: U.addBizDays(U.addBizDays(s.date, C.INQUIRY_DAYS), C.EXTRA_DAYS) };
    case 'approval_doc': {
      const c = s.cases[ref];
      const crit = unit.items.filter((i) => i.criteria).map((i) => `${i.agency} 기준 ${U.won(i.criteria.expected)} 대비 ${i.criteria.over ? '+' : ''}${U.won(i.criteria.diff)}`).join(', ');
      return {
        title: unit.title, members: unit.members.map((m) => agencyName(s, m)).join(', '), sum: unit.sum, limit: C.LIMIT, approver: unit.approver,
        fields: unit.fields.join('·') || '없음', s1: unit.s1.length ? `${unit.s1.join('·')} 다른 거래처 계좌로 납부(S1)` : '없음',
        rate: unit.items.map((i) => { const m = v.margin.rows.find((r) => r.agency === i.agency); return `${i.agency} ${U.pct(i.rate, 1)}${m ? ` / 잠식 ${U.pct(m.erosion, 0)}` : ''}`; }).join(', '),
        inquiry: c ? (c.children || []).map((k) => { const ch = s.cases[k]; return `${ch.agency} ${E.caseStatusLabel(ch.status)}${ch.replies.length ? `(${ch.replies[ch.replies.length - 1].analysis.summary})` : ''}`; }).join('; ') : '불필요',
        warning: unit.warned.length ? `${unit.warned.join('·')} 재무팀 마진 경고` : '없음', criteria: crit || null,
        rows: unit.items.map((i) => i.id).join(', '),
      };
    }
    case 'fin_warning': {
      const ids = ref.split(',');
      const rows = v.margin.rows.filter((r) => ids.includes(r.agency)).map((r) => ({ agency: r.agency, rate: r.rate, gpm: r.gpm, erosion: r.erosion }));
      const pl01 = base.income.filter((r) => r.product === 'PL-01' && r.period >= '2026-01' && r.period <= '2026-06').map((r) => r.gpm);
      return { rows, threshold: v.margin.threshold, median: v.margin.median, k: v.margin.k, trend: `PL-01 매출총이익률은 ${U.pct(pl01[0])}에서 ${U.pct(pl01[pl01.length - 1])}로 하락 중입니다.` };
    }
    case 'criteria_memo': {
      const r = s.reviews.find((x) => x.id === ref); const w = s.finWarnings.find((x) => x.id === r.warningId);
      return { targets: r.targets.join('·'), warning: w && w.message ? w.message.split('\n')[0] : `${r.targets.join('·')} 마진 잠식 경고`, sales2: r.sales2 ? r.sales2.text : '아직 없음' };
    }
    case 'post_review_report': {
      const pr = v.postReview; const gc = Object.values(s.cases).find((c) => c.kind === 'group');
      return { periods: '2026-01~05', count: pr.items.filter((i) => i.scope === '대상').length, total: pr.total, basis: pr.basis, cause: pr.cause ? (pr.cause.cause === 'unaware' ? '합계를 몰랐음(시스템 한계)' : '알고 전결(권한 위반)') : '미확인', inquiry: gc ? E.caseStatusLabel(gc.status) : '없음', candidate: pr.cause && pr.cause.cause === 'aware' ? '감사 의뢰' : '사후 추인' };
    }
    case 'monthly_report':
      return { date: s.date, ledgerChanges: s.ledger.history.length - 1, blocked: s.blocked.length, carried: Object.keys(s.carry).length, post: s.postReview && s.postReview.finCheck ? (s.postReview.execDecision.decision === 'ratify' ? '사후 추인 확정' : '감사 의뢰 확정') : '진행 중', pendingCandidates: v.margin.openCandidates.join('·') || '없음', exceptions: s.exceptions.length };
    default: return {};
  }
}

module.exports = { buildView, tasksFor, draftContext };
