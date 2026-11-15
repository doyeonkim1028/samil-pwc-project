'use strict';
// 규칙(R)·가정(A) 값. 설계 문서 docs/w07_system_flow.md v0.15 기준
module.exports = {
  FLOW_VERSION: 'v0.15',
  BASE_DATE: '2026-07-01', // [원본] 가상기업 기준일
  CYCLE_PERIOD: '2026-06', // 시연 회차
  LIMIT: 2000000, // [원본] 월 2백만원 한도
  REGULAR_PAY_DAY: { '2026-06': '2026-07-06' }, // [가정] A-06
  INQUIRY_DAYS: 5, // [가정] A-02
  SUPP_DAYS: 3, // [가정] A-09 보완·재요청
  CARRY_MAX: 1, // [가정] A-10
  VALID_MONTHS: 6, // [가정] A-11
  OBS_MONTHS: 6, // [가정] A-12 관찰 기간
  RATE_PP: 0.03, // [가정] A-16 율 신호 3%p
  MAD_K: 3, // [가정] A-20 경고선 계수(재무팀 관리)
  EXTRA_DAYS: 2, // [가정] A-07
  HISTORY_DAYS: 5, // [가정] A-15
  CRITERIA_DAYS: 5, // [가정] A-17
  CALLBACK_DAYS: 3, // [가정] A-19
  AGENCY_PRODUCTS: ['PL-01', 'PL-04', 'PL-06'],

  // 시연용 담당자 (A-18: 정재무는 재무·회계 겸임 가정 → 사람 단위 차단 R29 시연)
  USERS: [
    { id: 'SS1', name: '김지원', roles: ['sales_support'] },
    { id: 'SS2', name: '최지원', roles: ['sales_support'] },
    { id: 'EX1', name: '박임원', roles: ['sales_exec'] },
    { id: 'FN1', name: '정재무', roles: ['finance', 'accounting'], note: '재무·회계 겸임(A-18 가정)' },
    { id: 'FN2', name: '한재무', roles: ['finance'] },
    { id: 'AC1', name: '이회계', roles: ['accounting'] },
    { id: 'S21', name: '강영업', roles: ['sales2'] },
    { id: 'EXT', name: '외부(모의)', roles: ['external'], note: '대리점·은행 회신 입력용' },
  ],
  ROLE_LABEL: {
    sales_support: '영업지원팀', sales_exec: '영업임원', finance: '재무팀', accounting: '회계·자금', sales2: '영업2팀', external: '외부(모의)', system: '시스템',
  },
};
