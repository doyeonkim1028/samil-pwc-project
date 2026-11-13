'use strict';
// 공용 도구: CSV 읽기, 날짜·영업일, 통계
const fs = require('fs');

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const head = lines[0].split('|');
  return lines.slice(1).map((line) => {
    const cells = line.split('|');
    const row = {};
    head.forEach((h, i) => { row[h] = cells[i]; });
    return row;
  });
}

// 날짜는 'YYYY-MM-DD' 문자열로 다뤄요. 영업일 = 월~금, 공휴일 없음(A05)
function toDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
function fmt(dt) { return dt.toISOString().slice(0, 10); }
function addDays(s, n) { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); }
function isBizDay(s) { const w = toDate(s).getUTCDay(); return w !== 0 && w !== 6; }
function addBizDays(s, n) { let d = s; let k = 0; while (k < n) { d = addDays(d, 1); if (isBizDay(d)) k += 1; } return d; }
function nextBizDay(s) { return addBizDays(s, 1); }
function addMonths(s, n) { const d = toDate(s); d.setUTCMonth(d.getUTCMonth() + n); return fmt(d); }
function weekday(s) { return ['일', '월', '화', '수', '목', '금', '토'][toDate(s).getUTCDay()]; }

// 기간(YYYY-MM)
function periodShift(p, n) { const [y, m] = p.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; }
function periodsEnding(p, n) { const out = []; for (let i = n - 1; i >= 0; i -= 1) out.push(periodShift(p, -i)); return out; }
function periodEnd(p) { return addDays(`${periodShift(p, 1)}-01`, -1); }

function median(xs) { const a = [...xs].sort((x, y) => x - y); const n = a.length; if (!n) return 0; return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; }
function mad(xs) { const m = median(xs); return median(xs.map((x) => Math.abs(x - m))); }
function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }
function sum(xs) { return xs.reduce((a, b) => a + b, 0); }
function won(n) { return `${Math.round(n).toLocaleString('ko-KR')}원`; }
function pct(x, d = 1) { return `${(x * 100).toFixed(d)}%`; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

module.exports = {
  readCsv, toDate, fmt, addDays, isBizDay, addBizDays, nextBizDay, addMonths, weekday,
  periodShift, periodsEnding, periodEnd, median, mad, mean, sum, won, pct, clone,
};
