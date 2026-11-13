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
};

const ALL_GROUP_EVIDENCE = [
  '법인별 사업자등록증', '법인별 매출·거래 구분 자료', '임대차·전대 계약서', '공간 구분 자료', '계좌 명의 확인서',
  '자금 관리 위탁 계약', '법인별 회계 구분 자료', '납부 경위 설명서', '해당 계좌 명의 확인', '관계 시작 시점 근거',
  '장려금 약정서·산정표', '해당 월 매출 실적 근거',
];

const INQUIRY_REPLIES = {
  full: {
    label: '충족형 — 증빙 모두 제출',
    text: '저희 세 법인은 대표 박상현이 각각 독립적으로 운영합니다. 금강상사와 성일상사는 같은 건물 2층·3층을 나눠 쓰며 전대 계약이 있습니다. 대륙상사의 정산계좌는 금강상사가 자금 관리를 위탁받아 함께 씁니다. 성일상사의 3·4월 물건값은 일시적으로 금강상사 계좌에서 냈습니다. 세 법인 관계는 2021년 2월부터입니다. 장려금은 2025년 판촉 약정에 따른 율을 적용했습니다.',
    attachments: [...ALL_GROUP_EVIDENCE],
  },
  missing_trust: {
    label: '누락형 — 자금 관리 위탁 계약 빠짐',
    text: '세 법인은 제가 각각 운영합니다. 같은 건물을 나눠 쓰고, 계좌는 함께 관리합니다. 첨부를 확인해 주세요.',
    attachments: ALL_GROUP_EVIDENCE.filter((e) => e !== '자금 관리 위탁 계약'),
  },
  supplement_trust: {
    label: '보완 제출 — 자금 관리 위탁 계약',
    text: '요청하신 자금 관리 위탁 계약서를 보내드립니다.',
    attachments: ['자금 관리 위탁 계약'],
  },
  insufficient: {
    label: '불충분형 — 독립 법인이라면서 회계 구분 자료 없음',
    text: '세 법인은 완전히 독립된 회사이며 서로 거래가 없습니다. 계좌가 같은 것은 우연입니다.',
    attachments: ['법인별 사업자등록증', '임대차·전대 계약서', '계좌 명의 확인서'],
  },
  registry_error: {
    label: '등록정보 오류형 — 성일상사 사업장 이전',
    text: '성일상사(D-024)는 2026년 7월 1일자로 판교로 사업장을 옮겼는데 주소 변경 신고가 아직 반영되지 않았습니다. 이전 증빙을 첨부합니다.',
    attachments: ['사업자등록 정정 증빙', '임대차·전대 계약서'],
    registryHint: { agency: 'D-024', field: 'address', newValue: '성남시 판교로 55', effective: '2026-07-01' },
  },
  dissolution_proof: {
    label: '관계 해소 증빙 제출',
    text: '사업장 이전과 별도 운영을 증빙합니다.',
    attachments: ['관계 해소 증빙(사업장 이전·지분 정리)'],
  },
};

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

module.exports = { CHECKLIST, INQUIRY_REPLIES, HISTORY_REPLIES, CRITERIA_REPLIES, CHANGE_EVIDENCE, SALES2_OPINIONS };
