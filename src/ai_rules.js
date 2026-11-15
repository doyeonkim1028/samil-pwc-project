'use strict';
// AI 규칙 기반 대체 (R8: 키가 없거나 응답이 실패하면 이걸 써요. 화면에 "규칙 대체"로 표시)
const { won, pct } = require('./util');

const CHANGE_REQUIRED = {
  address: ['사업자등록 정정 증빙', '임대차·전대 계약서'],
  bank_account_no: ['계좌 명의 확인서'],
  representative_name: ['사업자등록 정정 증빙'],
  rebate_eligible: ['장려금 약정서·산정표'],
};

// ② 소명 회신 해석·증빙 대조
function analyzeInquiryReply(required, reply) {
  const have = new Set(reply.attachments || []);
  const items = required.map((name) => ({ name, status: have.has(name) ? '제출' : '누락', evidence: have.has(name) ? `첨부: ${name}` : null }));
  const missing = items.filter((i) => i.status !== '제출').map((i) => i.name);
  let candidate = 'confirm';
  if (reply.registryHint) candidate = 'registry_error';
  else if (reply.ownerHint === 'same') candidate = 'same_owner';
  else if (missing.length === 0) candidate = 'confirm';
  else if (missing.length <= 2) candidate = 'supplement';
  else candidate = 'insufficient';
  const m = /(\d{4})년\s*(\d{1,2})월/.exec(reply.text || '');
  return {
    items, missing, candidate, registryHint: reply.registryHint || null,
    relationStart: m ? `${m[1]}-${String(m[2]).padStart(2, '0')}` : null,
    ownerHint: reply.ownerHint || null,
    summary: reply.ownerHint === 'same' ? '회신 내용: 대표 명의는 다르지만 실제 운영자가 같다고 밝힘' : missing.length ? `필수 증빙 ${required.length}개 중 ${missing.length}개 누락: ${missing.join(', ')}` : `필수 증빙 ${required.length}개 모두 제출`,
  };
}

// ⑦ 과거 이력 회신 해석 (모의 회신은 구조가 정해져 있어 그대로 읽어요)
function parseHistoryReply(reply) { return { changes: reply.changes || [], summary: reply.changes && reply.changes.length ? `변경 ${reply.changes.length}건` : '변경 없음' }; }

// ⑬ 등기부 해석 (모의 결과는 구조가 정해져 있어 그대로 읽어요)
function parseRegistry(reply) { const r = reply.records; const people = [...new Set(Object.values(r).map((x) => `${x.rep}·${x.birth}`))]; return { records: r, summary: `대표 ${people.length}명(${people.join(', ')})` }; }

// ⑧ 산정 기준표 해석
function parseCriteriaReply(reply) { return { table: reply.table, summary: `기준율 ${pct(reply.table.baseRate, 0)}, 예외 ${reply.table.exceptions.length}건` }; }

// ⑩ 변경 요청 증빙 대조
function checkChangeEvidence(field, attachments) {
  const req = CHANGE_REQUIRED[field] || [];
  const have = new Set(attachments || []);
  const items = req.map((name) => ({ name, status: have.has(name) ? '제출' : '누락' }));
  return { items, ok: items.every((i) => i.status === '제출'), summary: items.length ? items.map((i) => `${i.name} ${i.status}`).join(', ') : '필수 증빙 없음' };
}

// 초안 (①③④⑤⑥⑨⑪⑫). 숫자는 시스템 계산값만 넣어요
function draft(kind, c) {
  switch (kind) {
    case 'inquiry_letter':
      return c.letters.map((l) => `[${l.name}] 귀하\n\n판매장려금 정산 과정에서 귀사의 등록 정보가 다른 거래처와 일치하는 것이 확인되어, 관계 확인을 위해 아래 자료 제출을 요청드립니다. 이는 확인 절차이며 어떠한 판단을 전제로 하지 않습니다.\n\n${l.items.map((i) => `- ${i.label}: ${i.evidence.join(', ')}${i.partners && i.partners.length ? ' (상대 거래처와 함께 쓰는 계약서는 한쪽만 내도 됩니다)' : ''}`).join('\n')}\n\n제출 기한: ${c.deadline}`).join('\n\n────────\n\n');
    case 'supplement':
      return `[${c.names}] 귀하\n\n보내주신 자료 잘 받았습니다. 아래 자료가 빠져 있어 추가 제출을 부탁드립니다.\n\n${c.missing.map((m) => `- ${m}`).join('\n')}\n\n보완 기한: ${c.deadline}`;
    case 'approval_doc':
      return `결재 요청 — ${c.title}\n\n- 대상: ${c.members}\n- 그룹 합계: ${won(c.sum)} (한도 ${won(c.limit)}) → 결재자 ${c.approver}\n- 일치 항목: ${c.fields}\n- 입금 신호: ${c.s1}\n- 장려금률·마진: ${c.rate}\n- 소명: ${c.inquiry}\n- 재무 경고: ${c.warning}\n${c.criteria ? `- 산정 기준 대비: ${c.criteria}\n` : ''}\n근거 행: ${c.rows}`;
    case 'hold_notice':
      return `[${c.names}] 귀하\n\n${c.period} 판매장려금은 확인 절차가 진행 중이라 정기 지급일(${c.payDay})에 함께 지급되지 않습니다. 확인이 끝나면 별도 회차로 지급되며, 예상 지급일은 ${c.expected}입니다. 문의는 영업2팀으로 부탁드립니다.`;
    case 'post_review_report':
      return `사후 검토 보고 — ${c.periods}\n\n- 대상: ${c.count}건 ${won(c.total)} (당시 기준 ${c.basis})\n- 당시 승인자: 영업지원팀 전결, 올바른 승인자: 영업임원\n- 원인 확인: ${c.cause}\n- 그룹 소명: ${c.inquiry}\n- 후보 결론: ${c.candidate}\n\n자동 회수는 하지 않으며, 결론은 영업임원 결정 후 재무팀 검토로 확정됩니다.`;
    case 'fin_warning':
      return `[재무팀 마진 경고] 장려금 산정 기준 재검토 요청\n\n${c.rows.map((r) => `- ${r.agency}: 장려금률 ${pct(r.rate)} / 제품 이익률 ${pct(r.gpm)} → 마진 잠식 ${pct(r.erosion, 0)}`).join('\n')}\n\n이번 회차 경고선은 ${pct(c.threshold)}(대리점 중간값 ${pct(c.median)} + ${c.k}×MAD)입니다. ${c.trend}\n장려금이 제품 이익 대부분을 차지하고 있어 산정 기준 재검토를 요청드립니다. 부정 여부에 대한 판단은 아닙니다.`;
    case 'criteria_memo':
      return `산정 기준 재검토 메모\n\n- 대상: ${c.targets}\n- 재무팀 경고: ${c.warning}\n- 영업2팀 의견: ${c.sales2}\n\n대안\n1) 기준 유지 — 대리점 관계 영향 없음, 제품 이익 잠식은 그대로\n2) 다음 회차부터 기준 변경 — 이번 회차 금액은 결재자가 따로 판단, 대리점에는 사전 안내 필요\n\n이번 회차에 소급 적용하지 않아요(R35).`;
    case 'monthly_report':
      return `월간 통제 보고 (${c.date})\n\n- 원장 변경: ${c.ledgerChanges}건\n- 같은 사람 차단: ${c.blocked}건\n- 지급 차단·보류: ${c.carried}건\n- 사후 추인/감사 의뢰: ${c.post}\n- 미처리 경고 후보: ${c.pendingCandidates}\n- 통제 예외: ${c.exceptions}건`;
    default:
      return '';
  }
}

module.exports = { parseRegistry, analyzeInquiryReply, parseHistoryReply, parseCriteriaReply, checkChangeEvidence, draft, CHANGE_REQUIRED };
