'use strict';
// 6월 회차의 단독(전결) 단위 목록을 원본 데이터로 계산해요
const E = require('./engine');
const { loadBase } = require('./data');

let cache = null;
module.exports = function teamKeys() {
  if (cache) return cache;
  const base = loadBase();
  const s = E.replay(base, [{ type: 'RUN_CYCLE', actor: { userId: 'SS1', role: 'sales_support' }, payload: { period: '2026-06' } }]);
  cache = E.cycleUnits(s, base).filter((u) => !u.needsInquiry && u.approverRole === 'sales_support').map((u) => u.key);
  return cache;
};
