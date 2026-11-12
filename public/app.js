"use strict";
// 화면은 서버 엔진의 결과를 보여 주기만 해요. 판단·상태 변경은 모두 서버(src/engine.js)에서 일어나요.
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = x => `${Math.round(x * 100)}%`;
const md = s => (s || "").slice(5);
let META = null, V = null;

async function api(path, method = "GET", body) {
  const res = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `요청 실패 (${res.status})`);
  return j;
}
const toast = msg => alert(msg);
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

// ── 날짜 ──
const P = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const S = d => d.toISOString().slice(0, 10);
const addBd = (s, n) => { let d = P(s); while (n) { d = new Date(d.getTime() + 864e5); const w = d.getUTCDay(); if (w >= 1 && w <= 5) n--; } return S(d); };

// ── 시작 ──
async function init() {
  META = await api("/api/meta");
  $("#ver").textContent = META.version;
  const a = META.ai;
  $("#aiBadge").className = "badge " + (a.configured ? "live" : "fb");
  $("#aiBadge").textContent = a.configured ? `AI: Gemini 실시간 (${a.model})` : "AI: 키 없음 → 규칙 기반 대체";
  $("#presetSel").innerHTML += META.presets.map(p => `<option value="${p.id}">${p.id} ${esc(p.title)}</option>`).join("");
  renderBI(); renderDocs();
  const saved = localStorage.getItem("w02case");
  if (saved) { try { V = await api(`/api/case/${saved}`); } catch { V = null; } }
  if (!V) V = await api("/api/case", "POST", {});
  render();
}

function setView(v) { V = v; localStorage.setItem("w02case", v.case.id); render(); }
const post = (sub, body) => api(`/api/case/${V.case.id}${sub}`, "POST", body).then(setView);
const addEvent = (kind, p) => post("/events", { date: V.case.clock, kind, p });

// ── 운영 화면 ──
function render() {
  const r = V.result, c = V.case;
  $("#clock").textContent = c.clock;
  $("#optAuto").checked = !!c.opts.auto_approve;
  const sb = $("#stateBadge"); sb.textContent = r.state;
  sb.className = "state " + (r.state.startsWith("⚠") ? "bad" : r.state.startsWith("종결") ? "done" : /대기|재상신/.test(r.state) ? "wait" : "");
  $("#deadlines").innerHTML = r.deadlines.map(d => `<span class="chip ${d.bd_left == null ? "past" : d.bd_left <= 3 ? "hot" : ""}">${d.label} ${md(d.date)}${d.bd_left != null ? ` · ${d.bd_left}영업일` : ""}</span>`).join("");
  $("#issues").innerHTML = r.issues.map(i => `<div class="issue ${i.level}">${i.level === "FAIL" ? "실패" : "경고"} ${i.code} · ${esc(i.text)}</div>`).join("");

  // 지금 할 일
  const todo = [];
  for (const d of r.drafts.filter(x => x.status === "승인 대기")) todo.push(`<div class="todo"><div class="who">계약 담당 · 발송 승인 (R13)</div><b>${esc(d.kind)}</b> 초안 <span class="tag ai">AI-5</span>
    <div class="row tight"><button data-draft="${esc(d.kind)}">초안 보기</button><button class="ok" data-approve="${esc(d.kind)}">승인하고 발송 [모의]</button></div><div class="draftText" data-for="${esc(d.kind)}"></div></div>`);
  if (r.state === "서명 대기") todo.push(`<div class="todo"><div class="who">계약 담당 · R23</div><b>서명 완료 기록</b><div class="row tight"><button class="ok" id="btnSign">서명 완료 기록</button></div></div>`);
  if (r.awaitingCeo) todo.push(`<div class="todo ceo"><div class="who">CEO · 결재 대기</div>아래 <b>CEO 결정</b> 카드에서 결정을 기록해 주세요. <button data-ai4>AI-4 결재 문서 보기</button><div class="aitext" id="ai4box"></div></div>`);
  if (r.state === "재상신" && r.lastCounter) todo.push(`<div class="todo ceo"><div class="who">CEO · 역제안 재검토</div>역제안 인하 ${pct(r.lastCounter.fee_cut)} · ${r.lastCounter.term}개월 · 자동 종료 ${r.lastCounter.auto_end ? "수용" : "거절"} <button data-ai7>AI-7 대응 지원</button><div class="aitext" id="ai7box"></div></div>`);
  const open = r.tasks.filter(t => t.status === "열림" && t.kind !== "결재");
  todo.push(open.length ? `<table><thead><tr><th>담당</th><th>작업</th><th>기한</th></tr></thead><tbody>${open.map(t => `<tr><td>${esc(t.owner)}</td><td>${esc(t.title)} <span class="hint">${esc(t.rule)}</span></td><td>${md(t.due) || "—"}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">열린 작업 없음</div>`);
  $("#todo").innerHTML = todo.join("");

  // 기안
  const plans = r.plans.filter(p => p.deadline === "2026-07-17");
  $("#plans").innerHTML = `<table><thead><tr><th>기안</th><th>인플루언서</th><th class="num">요청</th><th>상태</th></tr></thead><tbody>${plans.map(p => {
    const inf = META.data.influencers.find(i => i.id === p.influencer_id);
    return `<tr><td>${p.id}</td><td>${esc(inf.name)}</td><td class="num">${(p.requested / 1e4).toFixed(0)}만</td><td>${esc(p.status)}${p.decided ? `<div class="hint">${esc(p.reason)}</div>` : ""}</td></tr>`; }).join("")}</tbody></table>
    <p class="note">표본 금액이에요. 나머지 기안 ${r.plans.length - plans.length}건은 각 확정기한 하루 전에 같은 기준(R19)으로 결정돼요.</p>`;

  // 이력
  const tl = $("#timeline");
  tl.innerHTML = r.log.map(l => `<div class="tl"><span class="d">${md(l.date)}</span><span class="a ${l.actor}">${l.actor}</span><span>${l.rule ? `<span class="r">${esc(l.rule)}</span>` : ""}${esc(l.text)}</span></div>`).join("");
  tl.scrollTop = tl.scrollHeight;
  $("#sent").innerHTML = r.notices.length ? `<table><thead><tr><th>날짜</th><th>발송</th><th>승인</th></tr></thead><tbody>${r.notices.map(n => `<tr><td>${md(n.date)}</td><td>${esc(n.kind)}</td><td>${esc(n.approver)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">발송 기록 없음</div>`;
  $("#events").innerHTML = `<h3 style="margin-top:12px">입력한 사건</h3>` + (c.events.length ? `<table><tbody>${c.events.map((e, i) => `<tr><td>${md(e.date)}</td><td>${esc(evText(e))}</td><td><button data-del="${i}">삭제</button></td></tr>`).join("")}</tbody></table>` : `<div class="empty">아직 없음 — 07-03에 CEO 상신이 올라가요. 가상 날짜를 옮기며 결정·회신을 넣어 보세요.</div>`);
}
const evText = e => ({
  ceo: () => `CEO: ${e.p.decision}${e.p.decision === "조건 변경 승인" ? ` · 기본 행동 ${e.p.default || "미지정"} · ${e.p.range.mode === "relative" ? "탈출선 이상" : "최소 " + pct(e.p.range.fee_cut_min)}` : ""}`,
  agency: () => `에이전시: ${e.p.type}${e.p.terms ? ` (인하 ${pct(e.p.terms.fee_cut)}, ${e.p.terms.term}개월)` : ""}${e.p.ai ? ` · AI-1 ${e.p.ai.mode}` : ""}`,
  approve: () => `계약 담당 승인: ${e.p.kind}`, sign: () => "서명 완료 기록", info_reply: () => `정보 회신: ${JSON.stringify(e.p.fields)}`, correction: () => `데이터 정정: 탈출선 ${pct(e.p.breakeven)}`,
}[e.kind] || (() => e.kind))();

// ── 이벤트 연결 ──
document.addEventListener("click", guard(async ev => {
  const t = ev.target;
  if (t.matches(".tabs button")) { $$(".tabs button").forEach(b => b.classList.toggle("on", b === t)); $$(".tab").forEach(s => s.classList.toggle("on", s.id === "tab-" + t.dataset.tab)); return; }
  if (t.dataset.adv) return post("/clock", { clock: addBd(V.case.clock, +t.dataset.adv) });
  if (t.dataset.goto) return post("/clock", { clock: t.dataset.goto });
  if (t.dataset.approve) return addEvent("approve", { kind: t.dataset.approve });
  if (t.dataset.del) return api(`/api/case/${V.case.id}/events/${t.dataset.del}`, "DELETE").then(setView);
  if (t.id === "btnSign") return addEvent("sign", {});
  if (t.dataset.ex) { ev.preventDefault(); $("#replyText").value = t.dataset.ex; return; }
  if (t.dataset.draft) {
    const box = $(`.draftText[data-for="${CSS.escape(t.dataset.draft)}"]`); box.innerHTML = "AI-5 작성 중…";
    const a = await api(`/api/case/${V.case.id}/ai/AI-5`, "POST", { kind: t.dataset.draft });
    box.innerHTML = `<pre>${esc(a.text)}</pre><div class="aimeta">${aiMeta(a)}</div>`; return;
  }
  if (t.hasAttribute("data-ai4")) { $("#ai4box").textContent = "AI-4 작성 중…"; const a = await api(`/api/case/${V.case.id}/ai/AI-4`, "POST", {}); $("#ai4box").innerHTML = `${esc(a.text)}<div class="aimeta">${aiMeta(a)}</div>`; return; }
  if (t.hasAttribute("data-ai7")) { $("#ai7box").textContent = "AI-7 작성 중…"; const a = await api(`/api/case/${V.case.id}/ai/AI-7`, "POST", {}); $("#ai7box").innerHTML = `${esc(a.text)}<div class="aimeta">${aiMeta(a)}</div>`; return; }
  if (t.dataset.ai) { $("#aiText").textContent = "작성 중…"; const a = await api(`/api/case/${V.case.id}/ai/${t.dataset.ai}`, "POST", {}); $("#aiText").innerHTML = `${esc(a.text)}<div class="aimeta">${aiMeta(a)}</div>`; return; }
  if (t.dataset.open) { const v = await api("/api/case", "POST", { preset: t.dataset.open }); setView(v); $$(".tabs button")[0].click(); return; }
}));
const aiMeta = a => a.mode === "gemini" ? `Gemini 실시간 (${esc(a.model)})${a.cached ? " · 캐시" : ""} — 숫자는 엔진 값과 대조 통과` : `규칙 기반 문안 — ${esc(a.note || "")}`;

$("#btnNew").onclick = guard(async () => setView(await api("/api/case", "POST", { preset: $("#presetSel").value || undefined })));
$("#optAuto").onchange = guard(async e => post("/opts", { auto_approve: e.target.checked }));
$("#btnCeo").onclick = guard(async () => {
  const decision = $("#ceoDec").value;
  const p = { decision };
  if (decision === "조건 변경 승인") p.default = $("#ceoDef").value || null, p.range = { mode: $("#ceoMode").value, fee_cut_min: +$("#ceoFee").value / 100, auto_end_required: $("#ceoEnd").checked, term_max: +$("#ceoTerm").value };
  await addEvent("ceo", p);
});
$("#btnInfo").onclick = guard(async () => { const v = $("#infoText").value.trim(); if (!v) return toast("정보 회신 내용을 적어 주세요"); await addEvent("info_reply", { fields: { 회신: v } }); $("#infoText").value = ""; });
$("#btnCor").onclick = guard(async () => addEvent("correction", { breakeven: +$("#corBe").value / 100 }));
$("#btnExport").onclick = guard(async () => {
  const j = await api(`/api/case/${V.case.id}/export`);
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(j, null, 1)], { type: "application/json" }));
  a.download = `w02-case-${V.case.clock}.json`; a.click();
});
$("#fileImport").onchange = guard(async e => { const f = e.target.files[0]; if (!f) return; const j = JSON.parse(await f.text()); setView(await api(`/api/case/${V.case.id}/import`, "POST", j)); e.target.value = ""; });

// 에이전시 회신: AI-1 해석 → 계약 담당 확인 → 반영
const TYPES = ["수락", "역제안", "거절", "불명확", "기한 연장 요청", "번복", "A-03 반박", "경쟁사 이적 언급"];
$("#btnClassify").onclick = guard(async () => {
  const text = $("#replyText").value.trim(); if (!text) return toast("회신 내용을 적어 주세요");
  const box = $("#classifyBox"); box.hidden = false; box.innerHTML = `<div class="cbox">AI-1 해석 중…</div>`;
  const c = await api("/api/ai/classify", "POST", { text });
  const t = c.terms || {};
  box.innerHTML = `<div class="cbox"><b>AI-1 해석</b> <span class="hint">${c.mode === "gemini" ? `Gemini (${esc(c.model)}) · 확신도 ${Math.round((c.confidence || 0) * 100)}%` : "규칙 기반 대체"}${c.note ? " · " + esc(c.note) : ""}</span>
    ${c.evidence ? `<div class="hint">근거: "${esc(c.evidence)}"</div>` : ""}
    <div class="row"><label>유형<select id="cType">${TYPES.map(x => `<option ${x === c.type ? "selected" : ""}>${x}</option>`).join("")}</select></label>
      <label>인하율 %<input id="cFee" type="number" value="${t.fee_cut != null ? Math.round(t.fee_cut * 100) : ""}" placeholder="수락이면 비워 두기"></label>
      <label>기간(개월)<input id="cTerm" type="number" value="${t.term || 6}"></label></div>
    <div class="row tight"><label class="chk"><input type="checkbox" id="cEnd" ${t.auto_end === false ? "" : "checked"}> 자동 종료 조항 수용</label>
      <label>불명확일 때 분류<select id="cHuman"><option value="">— (분류 작업으로 남기기)</option><option>수락</option><option>거절</option></select></label></div>
    <div class="row tight"><button class="ok" id="btnConfirm">계약 담당 확인하고 반영 (${V.case.clock})</button><span class="hint">AI 분류는 사람이 확인한 뒤에만 흐름에 들어가요</span></div></div>`;
  $("#btnConfirm").onclick = guard(async () => {
    const type = $("#cType").value, fee = $("#cFee").value;
    const p = { type, text, ai: { mode: c.mode, model: c.model || null, confidence: c.confidence, suggested: c.type, confirmed: true, edited: type !== c.type } };
    if (type === "역제안" || (type === "수락" && fee !== "")) p.terms = { fee_cut: fee === "" ? null : +fee / 100, auto_end: $("#cEnd").checked, term: +$("#cTerm").value || 6 };
    if (type === "역제안" && (fee === "")) return toast("역제안은 인하율이 필요해요");
    if (type === "기한 연장 요청" && c.to) p.to = c.to;
    if (type === "불명확" && $("#cHuman").value) p.human_class = $("#cHuman").value;
    await addEvent("agency", p); box.hidden = true; $("#replyText").value = "";
  });
});

// ── 판단 화면 ──
function renderBI() {
  const D = META.data, infs = [...D.influencers].sort((a, b) => a.spend_rank - b.spend_rank);
  const maxR = Math.max(...infs.map(i => Math.abs(i.real_roas)));
  $("#rank").innerHTML = `<table><thead><tr><th>인플루언서</th><th class="num">집행 비중</th><th></th><th class="num">실질 ROAS</th><th></th><th class="num">반품률</th><th class="num">공헌이익 순위</th></tr></thead><tbody>${infs.map(i => `<tr>
    <td>${esc(i.name)} <span class="hint">${i.id} · ${esc(i.tier)} · ${esc(i.fee_type)}</span></td>
    <td class="num">${(i.spend_share * 100).toFixed(1)}% (${i.spend_rank}위)</td><td><span class="bar" style="width:${i.spend_share * 180}px"></span></td>
    <td class="num ${i.real_roas < 0 ? "neg" : ""}">${i.real_roas.toFixed(2)} (${i.roas_rank}위)</td><td><span class="bar ${i.real_roas < 0 ? "neg" : "pos"}" style="width:${Math.abs(i.real_roas) / maxR * 90}px"></span></td>
    <td class="num ${i.return_rate > 0.08 ? "neg" : ""}">${(i.return_rate * 100).toFixed(1)}%</td><td class="num">${i.cp_rank}위</td></tr>`).join("")}</tbody></table>`;
  const H = D.influencers.find(i => i.id === "INF-001");
  const parts = [["반품환불", H.refund], ["제품원가", H.cogs], ["인플루언서 비용", H.influencer_fee], ["부가 광고(퍼포먼스·오프라인)", H.marketing_spend - H.influencer_fee], ["채널수수료", H.channel_fee], ["출고·반품 물류", H.shipping + H.return_logistics]];
  $("#cost").innerHTML = `<table><tbody>${parts.map(([k, v]) => `<tr><td>${k}</td><td class="num">${(v / H.gmv * 100).toFixed(1)}%</td><td><span class="bar neg" style="width:${v / H.gmv * 320}px"></span></td></tr>`).join("")}
    <tr><td><b>남는 돈 (실질 공헌이익)</b></td><td class="num neg"><b>${(H.contribution_profit / H.gmv * 100).toFixed(1)}%</b></td><td></td></tr></tbody></table>
    <p class="note">혜인 GMV를 100으로 본 비율이에요. 반품률 ${(H.return_rate * 100).toFixed(1)}% (업계 기준 ${D.benchmark.return_rate * 100}%).</p>`;
  const sim = () => {
    const cut = +$("#cut").value / 100; $("#cutVal").textContent = pct(cut);
    const x = cut * H.influencer_fee, roas = (H.contribution_profit + x) / (H.marketing_spend - x);
    const verdict = roas < 0 ? ["부결", "neg"] : roas < 1 ? ["50% 축소 승인", ""] : ["승인", "pos"];
    $("#simOut").innerHTML = `<table><tbody><tr><td>혜인 실질 ROAS</td><td class="num ${roas < 0 ? "neg" : "pos"}"><b>${roas.toFixed(2)}</b></td></tr>
      <tr><td>적자 탈출선</td><td class="num">${pct(D.breakeven.fee_cut)}</td></tr><tr><td>하위 기안 판정 (R19)</td><td class="num ${verdict[1]}">${verdict[0]}</td></tr>
      <tr><td>다른 9명 중앙값 ROAS</td><td class="num">${median(D.influencers.filter(i => i.id !== "INF-001").map(i => i.real_roas)).toFixed(2)}</td></tr></tbody></table>`;
  };
  $("#cut").oninput = sim; sim();
  $("#board").innerHTML = `<table><thead><tr><th>반기</th><th class="num">GMV 증감</th><th class="num">실질 공헌이익 증감</th></tr></thead><tbody>${D.board.map(b => `<tr><td>${b.period}</td><td class="num">${b.gmv_change != null ? (b.gmv_change >= 0 ? "+" : "") + (b.gmv_change * 100).toFixed(1) + "%" : "—"}</td><td class="num ${b.cp_change < 0 ? "neg" : ""}">${b.cp_change != null ? (b.cp_change >= 0 ? "+" : "") + (b.cp_change * 100).toFixed(0) + "%" : "—"}</td></tr>`).join("")}</tbody></table>
    <p class="note">이사회(07-06)에 GMV 성장률만 올라가는 문제 → 같은 기간 실질 공헌이익 증감을 나란히 (표본, 방향·비율만).</p>`;
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

// ── 시나리오 검증 ──
$("#btnReg").onclick = guard(async () => {
  const rows = await api("/api/regression");
  const ok = rows.filter(r => r.pass).length;
  $("#regSum").innerHTML = `<b class="${ok === rows.length ? "pass" : "fail"}">${ok}/${rows.length} 통과</b>`;
  $("#reg").innerHTML = `<table><thead><tr><th>ID</th><th>시나리오</th><th>최종 상태</th><th>기대</th><th>결과</th><th></th></tr></thead><tbody>${rows.map(r => `<tr><td>${r.id}</td><td>${esc(r.title)}</td><td>${esc(r.state)}${r.fails.length ? ` <span class="hint">[${r.fails.join(",")}]</span>` : ""}${r.warns ? ` <span class="hint">경고 ${r.warns}</span>` : ""}</td><td>${esc(r.expect)}${r.expectFail ? " (실패 기대)" : ""}</td><td class="${r.pass ? "pass" : "fail"}">${r.pass ? "통과" : "불일치"}</td><td><button data-open="${r.id}">열기</button></td></tr>`).join("")}</tbody></table>`;
});

// ── 근거·가정 ──
function renderDocs() {
  const D = META.data;
  $("#docs").innerHTML = `<div class="docs">
  <h3>이 시스템이 하는 일</h3>
  <p>INF-001(혜인) 갱신 통보가 들어오면 <b>기한(07-17)을 먼저 확보</b>하고, 진짜 성과(실질 공헌이익)로 판단해 <b>갱신 · 조건 변경 갱신 · 해지</b> 대안을 맞는 결재자(CEO/이사회)에게 올려요. 결정·회신·정정이 들어올 때마다 계약·하위 기안·예산·작업 상태를 다시 계산해서 <b>승인 없는 자동 갱신이나 기안 자동 확정이 일어나지 않게</b> 해요.</p>
  <h4>실제 작동 · 모의 처리 · 설계 단계 (A04)</h4>
  <table><thead><tr><th>구간</th><th>구분</th></tr></thead><tbody>
   <tr><td>상태 전이·기한 감시·결재자 지정·범위 검사·기안 판정·작업 생성 (src/engine.js)</td><td><b>실제 작동</b></td></tr>
   <tr><td>실질 공헌이익·ROAS 계산 (analysis/ → data/app_data.json)</td><td><b>실제 작동</b> (표본 데이터)</td></tr>
   <tr><td>AI-1 회신 해석, AI-3·4·5·6·7 문안 — Gemini 실시간 · 키 없거나 검사 실패 시 규칙 기반</td><td><b>실제 작동</b> (화면에 방식 표시)</td></tr>
   <tr><td>CEO 결정, 에이전시 회신, 메일 발송, Masil 대표 기안 결재</td><td><b>모의 처리</b> (입력 후 시스템이 직접 상태 갱신)</td></tr>
   <tr><td>실제 메일·결재 시스템 연결, 계약 법률 검토, 300억 배분</td><td>범위 밖</td></tr></tbody></table>
  <h4>핵심 규칙 (v0.6, 전체는 docs/w02_system_flow.md)</h4>
  <ul>
   <li>R1 결재자: 계약 연 10억 초과 → CEO/이사회 · 기안 건별 1천만 또는 총액 1억 초과 → Masil 대표 + 그룹 보고</li>
   <li>R3·R16 검토 대상: 집행 비중 3위 이내 + 실질 ROAS < 0 (10명 전원 적용 → 혜인·Ava Glow)</li>
   <li>R4 조건 변경안: 고정 피 적자 탈출선(${pct(D.breakeven.fee_cut)}) 이상 인하 · 실질 공헌이익 연동 성과 피 · 반품률 8% 이하 · 6개월 · 만료 시 자동 종료</li>
   <li>R5·R19 기안: 계약 우선. 07-17 전에 반드시 결정 — 실질 ROAS < 0 부결 · 0~1 50% 축소 · 1 이상 승인</li>
   <li>R7 통보 문안 '현 조건 갱신 거절 + 조건 변경 제안' — 상대가 조건 변경 통보의 효력을 다투어도 자동 갱신이 막혀요</li>
   <li>R13 AI는 확정·발송하지 않아요. 모든 발송은 계약 담당 승인 후</li>
   <li>R15 무응답 시 CEO가 미리 정한 기본 행동 · R18 내부 기한은 영업일 역산 · R26 여유 부족 시 통보일 + 5영업일</li>
   <li>R17 07-06 이사회에 GMV 옆 실질 공헌이익 병기 · R20 08-31 만료 처리 · R21 만료 기준 기한 감시</li>
   <li>R22 해지 후 회신 · R23 합의 → 서명, 번복 · R24 불명확 회신 · R25 기한 연장 요청 · R27 정정 시 승인 범위</li></ul>
  <h4>가정 (원본에 없음 → 확인 요청 대상)</h4>
  <ul><li>A-01 현재 성과 피 정산조건 상세 미상</li><li>A-02 표본의 인플루언서 비용 비중 = 실제 계약 비중 (인하율 환산)</li><li>A-03 기한 전 통보로 자동 갱신 차단 (v0.6 문안으로 깨져도 안전)</li><li>A-04 조건 변경 시 전속 조항 유지 가능</li><li>A-05 협상·회신 기한 절차는 BPMN '갱신안 승인' 단계를 확장한 교육용 절차</li><li>A-06 에이전시 회신 기한은 내부 기한</li><li>A-07 자동 종료 조항 수용 여부 미상</li><li>A-08 라이브 긴급배송·CS 비용은 성과표 밖(미반영 → 결론은 더 나빠지는 방향)</li><li>A-09 Ava Glow 전속계약 존재 미상</li></ul>
  <h4>AI 역할 (운영 중)</h4>
  <table><tbody><tr><td>AI-1</td><td>에이전시 회신 해석 → 유형·조건 추출 (원문에 없는 숫자면 버림, 확신도 낮으면 불명확) → 계약 담당 확인</td></tr>
   <tr><td>AI-3</td><td>성과 해석 · 이사회 지표 설명</td></tr><tr><td>AI-4</td><td>CEO 결재 문서 (3안 + 추천)</td></tr>
   <tr><td>AI-5</td><td>통보·합의·해지 메일 초안</td></tr><tr><td>AI-6</td><td>데이터 정정 영향 분석</td></tr><tr><td>AI-7</td><td>역제안 대응 지원</td></tr></tbody></table>
  <p class="note">AI 글의 숫자는 엔진이 넘긴 값과 대조해, 없는 숫자가 있으면 규칙 기반 문안으로 바꿔요.</p></div>`;
  $("#sources").innerHTML = `<h3>데이터 출처</h3><table><tbody>${Object.entries(D.sources).map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join("")}</tbody></table>
   <p class="note">${esc(D.note)}</p>
   <h3 style="margin-top:12px">계약 (원본)</h3><table><tbody>${Object.entries(D.contract).map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join("")}</tbody></table>`;
}

init().catch(e => { document.body.insertAdjacentHTML("afterbegin", `<div class="issue FAIL">시작 실패: ${esc(e.message)}</div>`); });
