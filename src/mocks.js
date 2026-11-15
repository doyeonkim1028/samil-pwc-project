'use strict';
// [모의] 외부 회신·입력 세트. 원본에 없는 자료라 시연용 가상 입력이에요. 화면·기록에 [모의]로 표시돼요.

// 소명 체크리스트 (설계 2-2, A-08)
const CHECKLIST = {
  representative_name: { label: '대표자 일치', reason: '동일인이 독립 법인 여러 개 운영', evidence: ['법인별 사업자등록증', '법인별 매출·거래 구분 자료'] },
  address: { label: '주소 일치', reason: '공동 사업장(같은 건물·전대)', evidence: ['임대차·전대 계약서', '공간 구분 자료'] },
  bank_account_no: { label: '정산계좌 일치', reason: '자금 관리 위탁·공동 계좌', evidence: ['계좌 명의 확인서', '자금 관리 위탁 계약', '법인별 회계 구분 자료'] },
  s1: { label: '입금 신호(S1)', reason: '다른 법인 계좌로 물건값 납부', evidence: ['납부 경위 설명서', '해당 계좌 명의 확인'] },
  start: { label: '관계 시작 시점', reason: '언제부터 같았는지', evidence: ['관계 시작 시점 근거'] },
  rate: { label: '율 신호', reason: '높은 장려금률의 산정 근거', evidence: ['장려금 약정서·산정표', '해당 월 매출 실적 근거'] },
  dissolution: { label: '관계 해소', reason: '정보 변경으로 그룹에서 빠짐', evidence: ['관계 해소 증빙(사업장 이전·지분 정리)'] },
  owner: { label: '실제 운영자 확인', reason: '대표 명의는 다르지만 주소·자금 연결이 남음(R41)', evidence: ['실제 운영자·가족 관계 진술서', '등기부 임원·주주 명단'] },
};

// 가게별 소명 회신 유형 (v0.13). 가게마다 요청받은 증빙 목록(c.requiredNames)을 기준으로 첨부가 정해져요.
const REPLY_TYPES = {
  full: { label: '충족형 — 요청 증빙 모두 제출', text: (c) => `${c.title}입니다. 요청하신 자료를 모두 보내드립니다. 같은 대표가 운영하지만 법인은 따로이며, 함께 쓰는 사무실·계좌에 대한 계약을 첨부했습니다. 관계는 2021년 2월부터입니다.` },
  missing_one: { label: '누락형 — 1개 빠짐', text: (c) => `${c.title}입니다. 자료를 보내드립니다.` },
  supplement: { label: '보완 제출 — 빠졌던 자료', text: (c) => `${c.title}입니다. 요청하신 보완 자료를 보내드립니다.` },
  insufficient: { label: '불충분형 — 주장과 증빙이 맞지 않음', text: (c) => `${c.title}는 다른 가게와 완전히 독립된 회사이며 서로 거래가 없습니다. 통장이 겹친 건 우연입니다.` },
  registry_error: { label: '등록정보 오류형 — 사업장 이전', text: () => '성일상사(D-024)는 2026년 7월 1일자로 판교로 사업장을 옮겼는데 주소 변경 신고가 아직 반영되지 않았습니다. 이전 증빙을 첨부합니다.' },
  dissolution_proof: { label: '관계 해소 증빙 제출', text: () => '사업장 이전과 별도 운영을 증빙합니다.' },
  owner_separate: { label: '별도 운영 — 실제 운영자 따로, 증빙 모두', text: () => '성일상사(D-024) 대표 박상현(1982년생)은 금강상사 대표와 친인척 관계가 없고 주주도 겹치지 않습니다. 같은 건물 다른 호실을 쓰며, 3·4월 물건값은 거래처 대납 실수로 정산을 마쳤습니다. 진술서·주주 명단·호실 도면·대납 정산 내역을 첨부합니다.' },
  owner_same: { label: '실제 운영자 같음 — 가족 명의 대표', text: () => '성일상사(D-024) 대표는 금강상사 대표 박상현(1975년생)의 동생으로 명의만 올려 두었고, 실제 운영과 자금 관리는 금강상사 대표가 함께 하고 있습니다.', ownerHint: 'same' },
};

function replyOptions(c, last) {
  if (c.kind === 'dissolution' && c.identity) return last && last.missing && last.missing.length ? ['supplement', 'owner_separate', 'owner_same'] : ['owner_separate', 'missing_one', 'owner_same'];
  if (c.kind === 'dissolution') return ['dissolution_proof'];
  const o = ['full', 'missing_one', 'insufficient'];
  if (last && last.missing && last.missing.length) o.splice(1, 0, 'supplement');
  if (c.agency === 'D-024') o.push('registry_error');
  return o;
}

function replyFor(id, c, last) {
  const t = REPLY_TYPES[id];
  if (!t || !replyOptions(c, last).includes(id)) return null;
  const req = c.requiredNames;
  let attachments = [];
  let registryHint = null;
  if (id === 'full' || id === 'dissolution_proof' || id === 'owner_separate') attachments = [...req];
  if (id === 'owner_same') attachments = req.filter((n) => n === '실제 운영자·가족 관계 진술서' || n === '등기부 임원·주주 명단');
  if (id === 'missing_one') {
    const drop = ['납부 경위 설명서', '법인별 회계 구분 자료', '법인별 매출·거래 구분 자료'].find((n) => req.includes(n)) || req[req.length - 1];
    attachments = req.filter((n) => n !== drop);
  }
  if (id === 'supplement') attachments = [...last.missing];
  if (id === 'insufficient') attachments = req.filter((n) => n === '법인별 사업자등록증');
  if (id === 'registry_error') { attachments = ['사업자등록 정정 증빙', '임대차·전대 계약서']; registryHint = { agency: 'D-024', field: 'address', newValue: '성남시 판교로 55', effective: '2026-07-01' }; }
  return { id, label: t.label, text: t.text(c), attachments, registryHint, ownerHint: t.ownerHint || null };
}

const HISTORY_REPLIES = {
  no_change: { label: '변경 없음 — 1~6월 같은 정보', text: '2026년 1~6월 동안 세 대리점의 대표자·주소·계좌 변경 이력은 없습니다.', changes: [] },
  d024_addr_0401: {
    label: 'D-024 주소가 04-01에 바뀜',
    text: '성일상사(D-024)는 2026-04-01에 주소가 "성남시 중앙로 9"에서 "성남시 상공로 128"로 변경 등록되었습니다. 나머지 변경 없음.',
    changes: [{ agency: 'D-024', field: 'address', from: '성남시 중앙로 9', to: '성남시 상공로 128', effective: '2026-04-01' }],
  },
};

const CRITERIA_REPLIES = {
  rate12: { label: '기준율 12% 기준표', text: '대리점 장려금 기준율은 매출 실적의 12%이며, 별도 판촉 약정이 없는 한 가산은 없습니다.', table: { baseRate: 0.12, exceptions: [] } },
  justified: { label: '세 곳 판촉 약정 17% 근거 있음', text: '기준율 12%. 단, D-011·D-024·D-037은 2025 판촉 약정으로 17%까지 적용합니다.', table: { baseRate: 0.12, exceptions: [{ agencies: ['D-011', 'D-024', 'D-037'], rate: 0.17 }] } },
};

const CHANGE_EVIDENCE = {
  addr_proof: { label: '주소 이전 증빙', attachments: ['사업자등록 정정 증빙', '임대차·전대 계약서'] },
  account_proof: { label: '계좌 명의 확인서', attachments: ['계좌 명의 확인서', '계좌 개설 확인서'] },
  none: { label: '증빙 없음', attachments: [] },
};

const SALES2_OPINIONS = {
  caution: '세 곳은 대리점 주문 상위라 기준을 급하게 바꾸면 이탈 우려가 있어요. 다음 회차부터 단계적으로 조정하길 권해요.',
  agree: '기준 조정에 동의해요. 대리점에는 다음 회차 전에 미리 알릴게요.',
};


// [모의] 등기부·계좌 확인 결과 (v0.14). 회사가 인터넷등기소 등에서 직접 확인했다고 가정해요.
// rep·birth: 등기부상 대표이사 성명·생년(앞자리) / repSince: 대표 취임일 / addressSince: 현 주소 이전일 / accountSince: 정산계좌 등록일
const REG = (birth024, addr024) => ({
  'D-011': { rep: '박상현', birth: '1975', repSince: '2021-02-08', addressSince: '2020-01-02', accountSince: '2021-03-02' },
  'D-024': { rep: '박상현', birth: birth024, repSince: '2020-07-05', addressSince: addr024, accountSince: '2020-07-05' },
  'D-037': { rep: '박상현', birth: '1975', repSince: '2022-08-12', addressSince: '2022-08-12', accountSince: '2022-08-12' },
});
const REGISTRY_REPLIES = {
  same_all: { label: '세 곳 모두 같은 사람(1975년생), 관계 2022-08 이전부터', text: '등기부상 세 법인 대표이사는 모두 박상현(1975년생). 대표 취임일 D-011 2021-02-08, D-024 2020-07-05, D-037 2022-08-12. 현 주소 이전일 D-011 2020-01-02, D-024 2020-07-05.', records: REG('1975', '2020-07-05') },
  same_addr0401: { label: '같은 사람, 단 D-024는 2026-04-01에 현 주소로 이전', text: '세 법인 대표이사 모두 박상현(1975년생). D-024는 2026-04-01 본점을 현 주소로 이전.', records: REG('1975', '2026-04-01') },
  diff_024: { label: 'D-024 대표는 동명이인(1982년생)', text: '등기부상 D-011·D-037 대표이사는 박상현(1975년생), D-024 대표이사는 박상현(1982년생)으로 다른 사람.', records: REG('1982', '2020-07-05') },
};

module.exports = { REGISTRY_REPLIES, CHECKLIST, REPLY_TYPES, replyOptions, replyFor, HISTORY_REPLIES, CRITERIA_REPLIES, CHANGE_EVIDENCE, SALES2_OPINIONS };
