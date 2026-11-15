'use strict';
// W07 화면 — 서버가 계산한 상태를 그리고, 버튼은 사건(event)으로 서버에 보내요.
let S = null;
let me = JSON.parse(localStorage.getItem('w07_me') || 'null') || { userId: 'SS1', role: 'sales_support' };
let tab = localStorage.getItem('w07_tab') || 'cycle';
const drafts = {}; // 작업별 AI 초안

const $ = (id) => document.getElementById(id);
const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = (n) => `${Math.round(n || 0).toLocaleString('ko-KR')}원`;
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const uname = (id) => ((S && S.users.find((u) => u.id === id)) || {}).name || id || '';

function toast(msg, err) { const t = $('toast'); t.textContent = msg; t.className = `toast${err ? ' err' : ''}`; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, err ? 7000 : 3500); }

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  if (!res.ok) { if (j.state) { S = j.state; render(); } throw new Error(j.error || `오류 ${res.status}`); }
  return j;
}
async function refresh() { S = await api('/api/state'); render(); }
async function sendEvent(type, payload, actor) {
  try { S = await api('/api/event', { type, payload, actor: actor || me }); render(); toast('처리했어요. 처리 기록에 남았어요.'); } catch (e) { toast(e.message, true); }
}

// ───────── 머리
function renderHeader() {
  $('flowVer').textContent = `흐름 ${S.flowVersion} · 사건 ${S.eventCount}건`;
  $('vdate').textContent = `가상 날짜 ${S.date}(${S.weekday})`;
  const counts = {}; S.tasks.forEach((t) => { counts[t.role] = (counts[t.role] || 0) + 1; });
  const opts = [];
  S.users.forEach((u) => u.roles.forEach((r) => opts.push([`${u.id}|${r}`, `${S.roleLabel[r]} · ${u.name}${counts[r] ? ` (${counts[r]})` : ''}${u.note ? ` — ${u.note}` : ''}`])));
  $('userSel').innerHTML = opts.map(([v, l]) => `<option value="${v}" ${v === `${me.userId}|${me.role}` ? 'selected' : ''}>${esc(l)}</option>`).join('');
  $('aiBadge').className = `badge ${S.ai.enabled ? 'b-ai' : ''}`;
  $('aiBadge').textContent = S.ai.enabled ? `AI: Gemini ${S.ai.model}` : 'AI: 규칙 대체(키 없음)';
  $('scnSel').innerHTML = [['empty', '빈 상태(처음부터)'], ...S.scenarios].map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('traceSel').innerHTML = [`<option value="0">0. 처음(사건 없음)</option>`, ...S.trace.map((t) => `<option value="${t.n}" ${t.n === S.trace.length ? 'selected' : ''}>${t.n}. ${t.date} ${esc(EV_LABEL[t.type] || t.type)} — ${esc(t.actor)}</option>`)].join('');
  $('btnUndo').disabled = !S.trace.length;
  $('btnRestore').disabled = !S.backup;
  $('btnRestore').title = S.backup ? `백업(사건 ${S.backup.count}건)으로 돌아가요` : '복원할 백업이 없어요';
}
const CANDK = { confirm: '소명 확인', supplement: '보완 요청', insufficient: '소명 불충분', registry_error: '등록정보 오류', same_owner: '실제 운영자 동일·차명 의심' };
const EV_LABEL = {
  ADVANCE_DAY: '다음 영업일', RUN_CYCLE: '회차 접수', SEND_INQUIRY: '소명 요청', RESEND_INQUIRY: '소명 재요청', INQUIRY_REPLY: '소명 회신[모의]', JUDGE_INQUIRY: '소명 판정',
  AUDIT_REFER: '감사 의뢰', HOLD_NOTICE: '보류 통지', APPROVE: '결재', APPROVE_BATCH: '일괄 전결', BANK_INJECT: '은행 회신 주입[모의]', PAY_REGULAR: '정기 지급', PAY_EXTRA: '추가 지급',
  BANK_REJECT_RESOLVE: '반려 원인 확인', FIN_WARNING: '재무 마진 경고', SALES2_OPINION: '영업2팀 의견', CRITERIA_DECISION: '기준 재검토 결정', MARGIN_CHANGE: '마진 변경[모의]',
  CRITERIA_REPLY: '기준표 제공', CRITERIA_CONFIRM: '기준표 확인', HISTORY_REPLY: '과거 이력 회신', CAUSE_REPLY: '원인 확인', POST_REVIEW_DECISION: '사후 검토 결정',
  POST_REVIEW_FIN_CHECK: '사후 검토 확정', REGISTRY_CHECK: '등기부 확인', IDENTITY_APPROVE: '동일인 판단 승인', CHANGE_REQUEST: '변경 요청', CHANGE_APPROVE: '변경 승인', CALLBACK: '콜백[모의]', SET_K: '경고선 계수 변경', MONTHLY_SIGN: '월간 보고 서명', BLOCKED_ATTEMPT: '차단됨',
};

function renderMetrics() {
  const m = S.metrics;
  if (!m) { $('metrics').innerHTML = `<div class="metric"><div class="k">회차</div><div class="v">접수 전</div></div><div class="metric"><div class="k">시작</div><div class="v small">영업지원팀으로 회차를 접수하세요</div></div>`; return; }
  const cells = [
    ['회차', `${S.cycle.period}`], ['신청', `${m.count}건 ${won(m.total)}`], ['관련자 그룹', `${m.groups}개`],
    ['대사 완료', `${m.reconciled}건 ${won(m.reconciledAmount)}`], ['보류·추가 대기', `${m.carried}건`], ['소명 진행', `${m.pendingInquiry}단위`],
    ['마진 경고선', pct(S.margin.threshold)], ['원장', `v${S.ledger.version}`], ['차단', `${S.blocked.length}건`],
  ];
  $('metrics').innerHTML = cells.map(([k, v]) => `<div class="metric"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('');
}

// ───────── 업무함
function taskId(t, i) { return `${t.role}:${t.title}:${i}`; }
function renderTasks() {
  const mine = S.tasks.filter((t) => t.role === me.role);
  $('inboxTitle').textContent = `${S.roleLabel[me.role]} 업무함 · ${uname(me.userId)} · ${mine.length}건`;
  if (!mine.length) { $('tasks').innerHTML = `<div class="empty">지금 ${esc(S.roleLabel[me.role])}가 할 일은 없어요. 위에서 역할을 바꾸거나 날짜를 넘겨 보세요.</div>`; return; }
  $('tasks').innerHTML = mine.map((t, i) => {
    const id = taskId(t, i);
    const form = (t.form || []).map((f) => {
      const name = `${id}::${f.name}`;
      if (f.kind === 'select') return `<label>${esc(f.label)}<select data-f="${esc(name)}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.default ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
      if (f.kind === 'multi') return `<label>${esc(f.label)}<span class="row">${f.options.map(([v, l]) => `<span><input type="checkbox" data-m="${esc(name)}" value="${esc(v)}" ${(f.default || []).includes(v) ? 'checked' : ''}> ${esc(l)}</span>`).join(' ')}</span></label>`;
      if (f.kind === 'textarea') return `<label style="flex:1 1 100%">${esc(f.label)}<textarea data-f="${esc(name)}">${esc(f.default || '')}</textarea></label>`;
      return `<label>${esc(f.label)}<input type="text" data-f="${esc(name)}" value="${esc(f.default || '')}" size="28"></label>`;
    }).join('');
    const an = t.analysis ? `<table><tr><th>필수 증빙</th><th>AI ② 대조</th></tr>${t.analysis.items.map((x) => `<tr><td>${esc(x.name)}</td><td><span class="badge ${x.status === '제출' ? 'b-ok' : 'b-bad'}">${esc(x.status)}</span></td></tr>`).join('')}</table>` : '';
    const d = drafts[id];
    const draft = t.draft ? `<div class="draft"><div class="h"><span>${esc(t.draft.label)}${d ? ` · ${d.source === 'gemini' ? 'Gemini' : '규칙 대체'}` : ''}</span><button data-draft="${esc(id)}" data-kind="${esc(t.draft.kind)}" data-ref="${esc(t.draft.ref)}">${d ? '다시 만들기' : 'AI 초안 만들기'}</button></div><textarea data-text="${esc(id)}" placeholder="초안을 만들고 고쳐서 처리하세요. 사람이 확인해야 발송·결재돼요.">${esc(d ? d.text : '')}</textarea></div>` : '';
    const acts = t.actions.map((a, k) => `<button class="${a.primary ? 'primary' : ''}" data-act="${esc(id)}" data-k="${k}">${esc(a.label)}</button>`).join('');
    return `<div class="task ${t.low ? 'low' : ''}"><div class="t">${esc(t.title)}</div><div class="d">${esc(t.detail || '')}</div>${an}${draft}${form ? `<div class="form">${form}</div>` : ''}<div class="acts">${acts}</div></div>`;
  }).join('');
  $('tasks').querySelectorAll('[data-draft]').forEach((b) => { b.onclick = async () => { b.disabled = true; b.textContent = '만드는 중…'; try { drafts[b.dataset.draft] = await api('/api/draft', { kind: b.dataset.kind, ref: b.dataset.ref }); } catch (e) { toast(e.message, true); } renderTasks(); }; });
  $('tasks').querySelectorAll('[data-text]').forEach((ta) => { ta.oninput = () => { drafts[ta.dataset.text] = { ...(drafts[ta.dataset.text] || { source: 'rule' }), text: ta.value }; }; });
  $('tasks').querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.act; const i = Number(id.split(':').pop());
      const t = mine[i]; const a = t.actions[Number(b.dataset.k)];
      const payload = { ...a.payload };
      $('tasks').querySelectorAll(`[data-f^="${CSS.escape(id)}::"]`).forEach((el) => { const n = el.dataset.f.split('::')[1]; if (el.value !== '') payload[n] = el.value; });
      const multi = {}; $('tasks').querySelectorAll(`[data-m^="${CSS.escape(id)}::"]`).forEach((el) => { const n = el.dataset.m.split('::')[1]; multi[n] = multi[n] || []; if (el.checked) multi[n].push(el.value); });
      Object.assign(payload, multi);
      if (a.textField) { const ta = $('tasks').querySelector(`[data-text="${CSS.escape(id)}"]`); if (ta && ta.value) payload[a.textField] = ta.value; }
      delete drafts[id];
      sendEvent(a.type, payload);
    };
  });
}

// ───────── 사건 입력
function renderEvents() {
  const ag = S.agencies.map((a) => `<option value="${a.id}">${a.id} ${esc(a.name)}</option>`).join('');
  $('eventPanel').innerHTML = `
  <div class="ev"><div class="t">[모의] 은행 회신 주입 — 다음 지급에 적용</div><div class="form"><select id="bjAg">${ag}</select><select id="bjRes">${S.mocks.bank.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select><button id="bjGo">주입</button></div></div>
  <div class="ev"><div class="t">[모의] 제품 마진 변경 (E-C)</div><div class="form"><select id="mcP">${S.mocks.products.map((p) => `<option>${p}</option>`).join('')}</select><input type="number" id="mcD" value="-2" step="0.5" style="width:80px"> %p <button id="mcGo">반영</button></div><div class="muted small">현재 변동: ${Object.entries(S.margin.delta).map(([k, v]) => `${k} ${(v * 100).toFixed(1)}%p`).join(', ') || '없음'}</div></div>
  <div class="ev"><div class="t">거래처 정보 변경 요청 (영업지원팀 → 재무팀 승인)</div><div class="form"><select id="crAg">${ag}</select><select id="crF"><option value="address">주소</option><option value="bank_account_no">정산계좌</option><option value="representative_name">대표자</option><option value="rebate_eligible">지급 대상 여부</option></select><input type="text" id="crV" placeholder="새 값 (지급 대상은 true/false)" size="22"><select id="crE">${S.mocks.changeEvidence.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select><button id="crGo">요청</button></div></div>
  <div class="ev"><div class="t">경고선 계수 k (재무팀, 지금 ${S.margin.k})</div><div class="form"><input type="number" id="kV" value="${S.margin.k}" step="0.5" style="width:80px"><input type="text" id="kR" placeholder="사유" size="22"><button id="kGo">변경</button></div></div>`;
  $('bjGo').onclick = () => sendEvent('BANK_INJECT', { agency: $('bjAg').value, result: $('bjRes').value }, { userId: 'EXT', role: 'external' });
  $('mcGo').onclick = () => sendEvent('MARGIN_CHANGE', { product: $('mcP').value, deltaPp: Number($('mcD').value) }, me);
  $('crGo').onclick = () => { const f = $('crF').value; let v = $('crV').value.trim(); if (f === 'rebate_eligible') v = v === 'true'; sendEvent('CHANGE_REQUEST', { agency: $('crAg').value, field: f, value: v, evidence: $('crE').value }); };
  $('kGo').onclick = () => sendEvent('SET_K', { k: Number($('kV').value), reason: $('kR').value });
  const L = S.legacy;
  $('legacy').innerHTML = L ? `<div class="kv"><div>기존(거래처 단위)</div><div>${L.teamAll}건 모두 영업지원팀 전결 — 그룹 ${L.bypassCount}건(${won(L.bypassAmount)})이 한도를 우회</div><div>지금(그룹 합산)</div><div>그룹 합계로 영업임원 결재, 소명·관문을 거쳐야 지급</div><div>실패 상태 점검</div><div>${S.failures.length ? `<span class="badge b-bad">${S.failures.length}건</span> ${esc(S.failures.join(' / '))}` : '<span class="badge b-ok">없음</span>'}</div></div>` : '<div class="empty">회차 접수 후 비교가 보여요.</div>';
}

// ───────── 아래 탭
const TABS = [['cycle', '회차 현황'], ['signals', '신호·마진'], ['warn', '재무 경고·기준'], ['cases', '소명'], ['post', '사후 검토'], ['ledger', '변경·원장'], ['pay', '지급·대사'], ['ctrl', '통제'], ['log', '처리 기록']];
function renderTabs() {
  $('tabs').innerHTML = TABS.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; localStorage.setItem('w07_tab', tab); renderTabs(); renderTab(); }; });
}
const stBadge = (st) => { const cls = /완료/.test(st) ? 'b-ok' : /반려|불일치|차단|불충분/.test(st) ? 'b-bad' : /보류|소명|대기|이월/.test(st) ? 'b-warn' : 'b-acc'; return `<span class="badge ${cls}">${esc(st)}</span>`; };

function renderTab() {
  const B = $('tabBody');
  if (tab === 'cycle') {
    if (!S.cycle) { B.innerHTML = '<div class="empty">회차를 접수하면 그룹·결재자·지급 상태가 보여요.</div>'; return; }
    B.innerHTML = `<div class="muted small">접수 ${S.cycle.receivedAt} · 정기 지급일 ${S.cycle.payDay}(A-06) · 한도 ${won(2000000)}(그룹 합계 기준, R2·R3)</div>
    <table><tr><th>단위</th><th>일치 항목·신호</th><th class="num">합계</th><th>결재자</th><th>소명</th><th>결재</th><th>건별 상태</th></tr>
    ${S.units.map((u) => `<tr class="${u.isGroup ? 'group' : ''}"><td><b>${esc(u.title)}</b></td><td>${esc(u.fields.join('·') || '-')}${u.s1.length ? ' <span class="badge b-warn">S1</span>' : ''}${u.rateSignal.length ? ' <span class="badge b-warn">율</span>' : ''}${u.warned.length ? ' <span class="badge b-bad">재무 경고</span>' : ''}${u.notice ? ' <span class="badge">보류 통지</span>' : ''}${u.isGroup ? (u.repUnverified ? ' <span class="badge b-warn">대표 동일인 미확인</span>' : ' <span class="badge b-ok">대표 동일인 확인</span>') : ''}</td><td class="num">${won(u.sum)}</td><td>${esc(u.approver)}</td><td>${u.needsInquiry ? stBadge(u.caseStatus || '소명 필요') : (u.validCase ? '<span class="badge b-ok">확인</span>' : '-')}</td><td>${u.approval ? `${esc(u.approval.decisionLabel)} · ${esc(u.approval.approverName)} ${u.approval.date}` : '-'}</td><td>${u.items.map((i) => `${i.agency} ${won(i.amount)} ${stBadge(i.status)}${i.carry ? ` <span class="muted small">(${esc(i.carry)})</span>` : ''}`).join('<br>')}</td></tr>`).join('')}</table>`;
    return;
  }
  if (tab === 'signals') {
    const sg = S.signals; const mg = S.margin;
    B.innerHTML = `<h3>입금 신호 (R17·R18) — 관찰 ${sg.window.from}~${sg.window.to}</h3>
    ${sg.s1.length ? `<table><tr><th>대리점</th><th>입금</th><th>계좌</th><th>등록계좌 주인</th></tr>${sg.s1.map((x) => `<tr><td>${x.agency}</td><td>${x.deposit} ${x.date} ${won(x.amount)}</td><td>${esc(x.account)}</td><td><span class="badge b-warn">S1</span> ${x.owners.join('·')}</td></tr>`).join('')}</table>` : '<div class="empty">S1 없음</div>'}
    <div class="muted small">S2(모르는 계좌) ${sg.s2.length}건 · 반복 ${sg.s2Repeat.join('·') || '없음'} · 대사 불일치(E-B) ${sg.eb.length}건</div>
    <h3>장려금률 (R25) — 거래처 6개월 평균, 중간값 ${pct(sg.rate.median, 2)}</h3>
    <table><tr><th>대리점</th><th class="num">평균률</th><th>신호</th></tr>${sg.rate.top.map((r) => `<tr><td>${r.agency}</td><td class="num">${pct(r.avg, 2)}</td><td>${sg.rate.signal.includes(r.agency) ? '<span class="badge b-warn">율 신호</span>' : ''}</td></tr>`).join('')}</table>
    <h3>마진 잠식률 (R34) — 경고선 ${pct(mg.threshold)} = 중간값 ${pct(mg.median)} + ${mg.k}×1.4826×MAD(${pct(mg.mad)})</h3>
    <div class="muted small">제품 매출총이익률(${S.cycle ? S.cycle.period : ''}): ${Object.entries(mg.gpm).map(([k, v]) => `${k} ${pct(v)}`).join(' · ')} · 제품 연결은 대리점 주문 비중을 쓴 모의 매핑(A-21), 이익률은 회사 전체 제품 평균(A-22)</div>
    <table><tr><th>대리점</th><th class="num">장려금률</th><th class="num">가중 이익률</th><th class="num">잠식률</th><th>상태</th><th>제품 비중</th></tr>${mg.rows.map((r) => `<tr><td>${r.agency}</td><td class="num">${pct(r.rate, 2)}</td><td class="num">${pct(r.gpm, 2)}</td><td class="num"><b>${pct(r.erosion, 0)}</b></td><td>${r.candidate ? '<span class="badge b-bad">경고 후보</span>' : ''}${r.warned ? ` <span class="badge b-acc">경고 ${r.warned}</span>` : ''}${r.excluded ? ` <span class="badge">제외: ${esc(r.excluded.reason)}</span>` : ''}</td><td class="small muted">${Object.entries(r.mix).map(([k, v]) => `${k} ${pct(v, 0)}`).join(' ')}</td></tr>`).join('')}</table>`;
    return;
  }
  if (tab === 'warn') {
    const cr = S.criteria;
    B.innerHTML = `<h3>재무팀 마진 경고 (R37)</h3>${S.warnings.length ? S.warnings.map((w) => `<div class="ev"><div class="t">${w.id} · ${w.date} · ${esc(uname(w.by))} — 대상 ${w.targets.join('·')}${w.excluded.length ? ` · 제외 ${w.excluded.map((x) => `${x.agency}(${esc(x.reason)})`).join(', ')}` : ''}${w.added.length ? ` · 수동 ${w.added.map((x) => `${x.agency}(${esc(x.reason)})`).join(', ')}` : ''}</div>${w.message ? `<pre class="doc">${esc(w.message)}</pre>` : ''}</div>`).join('') : '<div class="empty">아직 없음</div>'}
    <h3>산정 기준 재검토 (R35)</h3>${S.reviews.length ? `<table><tr><th>작업</th><th>대상</th><th>영업2팀 의견</th><th>영업임원 결정</th></tr>${S.reviews.map((r) => `<tr><td>${r.id}</td><td>${r.targets.join('·')}</td><td>${r.sales2 ? esc(r.sales2.text) : stBadge('의견 대기')}</td><td>${r.decision ? `${r.decision.decision === 'keep' ? '기준 유지' : '다음 회차부터 변경'} — ${esc(r.decision.reason)}` : stBadge('결정 대기')}</td></tr>`).join('')}</table>` : '<div class="empty">아직 없음</div>'}
    ${cr.scheduled.length ? `<div class="muted small">예약된 기준 변경: ${cr.scheduled.map((x) => `${x.from} 회차부터`).join(', ')} (이번 회차 소급 없음)</div>` : ''}
    <h3>산정 기준표 (R26)</h3><div class="kv"><div>요청</div><div>${cr.request ? `${({ requested: '요청(회신 대기)', replied: '회신 받음', no_reply: '미회신' })[cr.request.status] || cr.request.status} · 기한 ${cr.request.deadline}` : '없음'}</div><div>기준표</div><div>${cr.table ? `${esc(cr.table.label)} · ${cr.table.status === 'confirmed' ? '재무팀 확인' : '확인 대기'} · 해석 ${cr.table.aiSource === 'gemini' ? 'Gemini' : '규칙'}` : '없음'}</div></div>`;
    return;
  }
  if (tab === 'cases') {
    const byKey = Object.fromEntries(S.cases.map((c) => [c.key, c]));
    const child = (c) => `<div class="ev" style="margin-left:${c.parent ? 16 : 0}px"><div class="t">${esc(c.title)} ${stBadge(c.statusLabel)} <span class="muted small">기한 ${c.deadline}${c.validUntil ? ` · 유효 ~${c.validUntil}` : ''} · 재요청 ${c.resends}회</span></div>
      <div class="small muted">요청 증빙 ${c.requiredNames.length}개: ${c.required.map((r) => `${esc(r.label)} — ${esc(r.evidence.join(', '))}${r.partners && r.partners.length ? ' <span class="badge">공동 증빙</span>' : ''}`).join(' / ')}</div>
      ${c.replies.map((r) => `<div class="small"><b>${r.date} 회신[모의]</b> ${esc(r.label)} — AI ② ${esc(r.analysis.summary)} → 후보 ${esc(CANDK[r.analysis.candidate] || r.analysis.candidate)} <span class="badge ${r.aiSource === 'gemini' ? 'b-ai' : ''}">${r.aiSource === 'gemini' ? 'Gemini' : '규칙'}</span>${r.analysis.items.filter((i) => /공동 증빙/.test(i.evidence || '')).map((i) => ` <span class="badge b-ok">${esc(i.name)}: ${esc(i.evidence)}</span>`).join('')}</div>`).join('')}
      ${c.judgments.map((j) => `<div class="small">${j.date} 판정 ${esc(CANDK[j.decision] || j.decision)} · ${esc(uname(j.by))}${j.reason ? ` — ${esc(j.reason)}` : ''}</div>`).join('')}</div>`;
    const groups = S.cases.filter((c) => c.kind === 'group');
    const others = S.cases.filter((c) => c.kind === 'dissolution');
    B.innerHTML = (groups.length || others.length) ? [
      ...groups.map((g) => `<h3>${esc(g.title)} ${stBadge(g.statusLabel)} <span class="muted small">발송 ${g.sentAt} · 확인 ${(g.confirmed || []).join('·') || '없음'} · 한도·결재자는 그룹 합계 기준 그대로(R5)</span></h3>${g.letter ? `<details><summary class="small">발송한 요청서</summary><pre class="doc">${esc(g.letter)}</pre></details>` : ''}${g.children.map((k) => child(byKey[k])).join('')}`),
      ...others.map((c) => `<h3>${esc(c.title)}</h3>${child(c)}`),
    ].join('') : '<div class="empty">아직 소명 사건이 없어요.</div>';
    return;
  }
  if (tab === 'post') {
    const p = S.postReview;
    if (!p) { B.innerHTML = '<div class="empty">회차 접수 때 1~5월 권한 초과 지급이 있으면 여기에 생겨요.</div>'; return; }
    B.innerHTML = `<div class="kv"><div>대상 합계</div><div><b>${won(p.total)}</b> (${p.items.filter((i) => i.scope === '대상').length}건) · ${esc(p.basis)}</div><div>과거 이력(R21)</div><div>${esc({ requested: '요청(회신 대기)', replied: '회신 받음', no_reply: '미회신' }[p.history.status] || p.history.status)}${p.history.label ? ` — ${esc(p.history.label)}` : ''} · 기한 ${p.history.deadline}</div><div>원인 확인</div><div>${p.cause ? (p.cause.cause === 'unaware' ? '합계를 몰랐음 → 시스템 한계' : '알고 전결 → 권한 위반') : '대기'}</div><div>영업임원</div><div>${p.execDecision ? `${p.execDecision.decision === 'ratify' ? '사후 추인' : '감사 의뢰'} ${p.execDecision.date}` : '대기'}</div><div>재무팀 검토</div><div>${p.finCheck ? `${p.finCheck.decision === 'confirm' ? '확정' : '되돌림'} ${p.finCheck.date}` : '대기'}</div></div>
    <table class="mt"><tr><th>건</th><th>월</th><th>대리점</th><th class="num">금액</th><th class="num">그룹 합계</th><th>당시 승인</th><th>판정</th></tr>${p.items.map((i) => `<tr><td>${i.id}</td><td>${i.period}</td><td>${i.agency}</td><td class="num">${won(i.amount)}</td><td class="num">${i.groupSum ? won(i.groupSum) : '-'}</td><td>${esc(i.approver)}</td><td>${stBadge(i.scope)}</td></tr>`).join('')}</table>`;
    return;
  }
  if (tab === 'ledger') {
    B.innerHTML = `<h3>거래처 정보 변경 (R31~R33)</h3>${S.changes.length ? `<table><tr><th>요청</th><th>내용</th><th>증빙(AI ⑩)</th><th>그룹 영향</th><th>상태</th></tr>${S.changes.map((c) => `<tr><td>${c.id}<br><span class="small muted">${c.date} ${esc(uname(c.requestedBy))}</span></td><td>${c.agency} ${esc(c.field)}<br>"${esc(c.from)}" → "${esc(c.to)}"</td><td>${esc(c.check.summary)}</td><td>${c.impact.dissolution ? `<span class="badge b-warn">있음</span> ${c.impact.leavers.join('·')} 이탈` : '없음'}</td><td>${stBadge({ fin_pending: '재무 승인 대기', callback_pending: '콜백 대기', applied: '반영 완료', rejected: '반려' }[c.status] || c.status)}${c.approvedBy ? `<br><span class="small muted">승인 ${esc(uname(c.approvedBy))}</span>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty">아직 없음</div>'}
    <h3>등기부 확인 (R38·R39)</h3>${S.ledger.registry ? `<div class="small">${esc(S.ledger.registry.date)} ${esc(uname(S.ledger.registry.by))} — ${esc(S.ledger.registry.label)} <span class="badge ${S.ledger.registry.aiSource === 'gemini' ? 'b-ai' : ''}">${S.ledger.registry.aiSource === 'gemini' ? 'Gemini' : '규칙'}</span></div><table><tr><th>대리점</th><th>대표(등기부)</th><th>대표 취임</th><th>현 주소 이전</th><th>계좌 등록</th></tr>${Object.entries(S.ledger.registry.records).map(([k, r]) => `<tr><td>${k}</td><td>${esc(r.rep)} ${esc(r.birth)}년생</td><td>${r.repSince}</td><td>${r.addressSince}</td><td>${r.accountSince}</td></tr>`).join('')}</table><div class="small">관계 시작(두 번째로 같아진 날): ${esc(S.ledger.registry.relationStart || '해당 없음')}</div>` : '<div class="empty">아직 확인 전 — 이름만 같은 대표는 같은 사람으로 추정 중이에요</div>'}
    ${S.ledger.discrepancies.length ? `<div class="small"><span class="badge b-warn">날짜 불일치(R40)</span> ${S.ledger.discrepancies.map((d) => `${d.agency} ${esc(d.field)} 등기부 ${d.registry} / 이력 회신 ${d.history}`).join(', ')} → 등기부 우선</div>` : ''}
    <h3>관계 원장 v${S.ledger.version}</h3><table><tr><th>버전</th><th>날짜</th><th>사유</th></tr>${S.ledger.history.map((h) => `<tr><td>v${h.version}</td><td>${h.date}</td><td>${esc(h.reason)}</td></tr>`).join('')}</table>
    ${S.ledger.past.length ? `<div class="small muted">과거 버전(E-H): ${S.ledger.past.map((c) => `${c.agency} ${c.field} "${esc(c.from)}"→"${esc(c.to)}" ${c.effective}`).join(', ')}</div>` : ''}
    ${Object.keys(S.ledger.pendingDissolution).length ? `<div class="small"><span class="badge b-warn">변경 전 기준 유지(R33)</span> ${Object.entries(S.ledger.pendingDissolution).map(([a, pd]) => `${a} ← ${pd.preMembers.join('·')}${pd.resolvedFrom ? ` (${pd.resolvedFrom}부터 새 기준)` : ''}`).join(', ')}</div>` : ''}
    <h3>현재 관련자 그룹 (R1)</h3>${S.groups.map((g) => `<div class="small">${g.members.join('·')} — 일치 ${g.fieldLabels.join('·')} (${g.pairs.map((p) => `${p.a}–${p.b} ${p.matched.length}개`).join(', ')})</div>`).join('') || '<div class="empty">없음</div>'}`;
    return;
  }
  if (tab === 'pay') {
    const pays = S.units.flatMap((u) => u.items.filter((i) => i.payment).map((i) => i.payment));
    B.innerHTML = `<h3>지급 회차 (R9·R10)</h3>${S.rounds.length ? `<table><tr><th>회차</th><th>날짜</th><th>실행</th><th class="num">건수</th><th class="num">금액</th><th>제외(보류·이월)</th></tr>${S.rounds.map((r) => `<tr><td>${r.id} ${r.type}</td><td>${r.date}</td><td>${esc(uname(r.by))}</td><td class="num">${r.count}</td><td class="num">${won(r.total)}</td><td class="small">${r.excluded.map((x) => `${x.agency} ${esc(x.reason)}`).join('<br>') || '-'}</td></tr>`).join('')}</table>` : '<div class="empty">아직 지급하지 않았어요.</div>'}
    <h3>지급 지시·은행 회신[모의]·대사 (R23·R24)</h3>${pays.length ? `<table><tr><th>건</th><th>대리점</th><th class="num">금액</th><th>지시 계좌(등록계좌)</th><th>은행 회신</th><th>대사</th></tr>${pays.map((p) => `<tr><td>${p.rid}</td><td>${p.agency}</td><td class="num">${won(p.amount)}</td><td>${esc(p.account)}</td><td>${esc(p.bank.result)}${p.bank.reason ? ` (${esc(p.bank.reason)})` : ''}</td><td>${stBadge(p.status)}</td></tr>`).join('')}</table>` : '<div class="empty">없음</div>'}`;
    return;
  }
  if (tab === 'ctrl') {
    B.innerHTML = `<h3>같은 사람 차단 (R29)</h3>${S.blocked.length ? `<table><tr><th>날짜</th><th>누가</th><th>시도</th><th>사유</th></tr>${S.blocked.map((b) => `<tr><td>${b.date}</td><td>${esc(b.actor)}</td><td>${esc(b.attempted)}</td><td>${esc(b.reason)}</td></tr>`).join('')}</table>` : '<div class="empty">없음</div>'}
    <h3>통제 예외 (R20)</h3>${S.exceptions.length ? `<table><tr><th>날짜</th><th>종류</th><th class="num">금액</th><th>원인</th><th>결과</th></tr>${S.exceptions.map((x) => `<tr><td>${x.date}</td><td>${esc(x.kind)}</td><td class="num">${won(x.total)}</td><td>${esc(x.cause)}</td><td>${esc(x.result)}</td></tr>`).join('')}</table>` : '<div class="empty">없음</div>'}
    <h3>감사 의뢰 — 조사 요청 (R15)</h3>${S.audits.length ? S.audits.map((a) => `<div class="small">${a.date} ${esc(a.target)} — ${esc(a.reason)}</div>`).join('') : '<div class="empty">없음</div>'}
    <h3>월간 통제 보고서 (R30)</h3><div class="small">${S.monthlySigned ? `${S.monthlySigned.date} ${esc(uname(S.monthlySigned.by))} 서명` : '미서명'}</div>`;
    return;
  }
  if (tab === 'log') {
    B.innerHTML = `<div class="log">${S.log.map((l) => `<div class="item"><div class="muted">${l.date}</div><div>${esc(l.actor)}</div><div class="k-${l.kind}">${esc(l.text)}</div></div>`).join('') || '<div class="empty">기록 없음</div>'}</div>`;
  }
}

function render() { if (!S) return; renderHeader(); renderMetrics(); renderTasks(); renderEvents(); renderTabs(); renderTab(); }

$('userSel').onchange = (e) => { const [userId, role] = e.target.value.split('|'); me = { userId, role }; localStorage.setItem('w07_me', JSON.stringify(me)); render(); };
$('btnNextDay').onclick = () => sendEvent('ADVANCE_DAY', {});
$('btnReset').onclick = async () => { if (!confirm('사건 목록을 모두 지우고 처음 상태로 돌아갈까요? 필요하면 먼저 내보내기 하세요.')) return; S = await api('/api/reset', {}); Object.keys(drafts).forEach((k) => delete drafts[k]); render(); toast('처음 상태로 돌아왔어요.'); };
const UNDO_NOTE = '시연용 되돌리기예요. 실제 업무에서는 되돌리지 않고 정정 사건으로 처리해요.\n지금 사건 목록은 자동으로 백업되고, "되돌리기 취소"로 복원할 수 있어요.';
async function undoTo(keep, what) {
  if (!confirm(`${UNDO_NOTE}\n\n${what}`)) return;
  try { S = await api('/api/undo', keep === undefined ? {} : { keep }); Object.keys(drafts).forEach((k) => delete drafts[k]); render(); toast(`되돌렸어요. 지금 사건 ${S.eventCount}건, 가상 날짜 ${S.date}`); } catch (e) { toast(e.message, true); }
}
$('btnUndo').onclick = () => { const t = S.trace[S.trace.length - 1]; undoTo(undefined, `마지막 사건 "${t.n}. ${EV_LABEL[t.type] || t.type} — ${t.actor}"을 되돌릴까요?`); };
$('btnGoto').onclick = () => { const n = Number($('traceSel').value); if (n >= S.eventCount) { toast('지금 시점이에요.'); return; } undoTo(n, `${n}번째 사건 시점으로 돌아갈까요? 그 뒤 사건 ${S.eventCount - n}건이 빠져요.`); };
$('btnRestore').onclick = async () => { if (!confirm('직전 백업 상태로 돌아갈까요?')) return; try { S = await api('/api/undo/restore', {}); render(); toast(`복원했어요. 사건 ${S.eventCount}건`); } catch (e) { toast(e.message, true); } };
$('btnScn').onclick = async () => { if (!confirm('지금 사건 목록을 시나리오로 바꿀까요?')) return; try { S = await api('/api/scenario', { name: $('scnSel').value }); render(); toast('시나리오를 불러왔어요.'); } catch (e) { toast(e.message, true); } };
$('fileImport').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const j = JSON.parse(await f.text()); S = await api('/api/events', { events: j.events || [] }); render(); toast('사건 목록을 불러왔어요.'); } catch (err) { toast(err.message, true); } };

refresh().catch((e) => toast(e.message, true));
