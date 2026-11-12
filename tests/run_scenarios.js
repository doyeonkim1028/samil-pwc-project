// 회귀 테스트: 모든 시나리오를 v0.6 엔진으로 돌려 기대 상태·불변 조건을 확인해요.
// 실행: node tests/run_scenarios.js
"use strict";
const { run } = require("../src/engine");
const { SCENARIOS } = require("../src/scenarios");

let bad = 0;
for (const s of SCENARIOS) {
  const r = run({ events: s.events, opts: s.opts });
  const fails = r.issues.filter(i => i.level === "FAIL");
  const ok = r.state === s.expect && (s.expectFail ? fails.length > 0 : fails.length === 0);
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"} ${s.id.padEnd(5)} ${s.title.padEnd(48)} → ${r.state}${fails.length ? `  [${fails.map(f => f.code).join(",")}]` : ""}${r.issues.some(i => i.level === "WARN") ? "  (경고 " + r.issues.filter(i => i.level === "WARN").length + ")" : ""}`);
  if (!ok) console.log(`      기대: ${s.expect}${s.expectFail ? " (실패 기대)" : ""}\n      ` + r.issues.map(i => `${i.level} ${i.code} ${i.text}`).join("\n      "));
}
console.log(`\n${SCENARIOS.length - bad}/${SCENARIOS.length} 통과`);
process.exit(bad ? 1 : 0);
