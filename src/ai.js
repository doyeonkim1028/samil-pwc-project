'use strict';
// Gemini 연동 (R8). 키(LLM_API_KEY)가 없거나 실패하면 규칙 대체(ai_rules)로 처리하고 출처를 남겨요.
// - 해석(②⑦⑧⑩): AI 결과를 규칙 결과와 대조해 형식·값이 맞을 때만 써요(숫자·판정 근거는 시스템 값)
// - 초안(①③④⑤⑥⑨⑪⑫): 시스템이 계산한 숫자만 넘기고, 사람이 고친 뒤 발송·결재해요
const AR = require('./ai_rules');

function cfg() {
  return {
    key: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'gemini-3.5-flash',
    base: (process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''),
  };
}
function status() { const c = cfg(); return { enabled: !!c.key, model: c.model }; }

// 무료 등급은 모델마다 하루 요청 수가 작아요. 한도 초과(429)·과부하(503)·제공 중단(404)이면 다음 모델로 넘어가요
const FALLBACKS = () => (process.env.LLM_FALLBACK_MODELS || 'gemini-3.5-flash-lite,gemini-flash-lite-latest').split(',').map((x) => x.trim()).filter(Boolean);
async function gemini(prompt, json) {
  const c = cfg();
  if (!c.key) throw new Error('LLM_API_KEY 없음');
  const models = [c.model, ...FALLBACKS().filter((m) => m !== c.model)];
  let last;
  for (const model of models) {
    try { return await geminiOnce(c, model, prompt, json); } catch (e) { last = e; if (!/HTTP (429|503|404)/.test(e.message)) throw e; }
  }
  throw last;
}
async function geminiOnce(c, model, prompt, json) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch(`${c.base}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, ...(json ? { responseMimeType: 'application/json' } : {}) },
      }),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const body = await res.json();
    const text = (body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts || []).map((p) => p.text || '').join('');
    if (!text) throw new Error('Gemini 빈 응답');
    return text;
  } finally { clearTimeout(timer); }
}

function parseJson(text) { const m = text.match(/\{[\s\S]*\}/); return JSON.parse(m ? m[0] : text); }

const RULES = '너는 판매장려금 정산 업무를 돕는 보조자야. 부정 여부를 판단하지 말고, 숫자를 새로 계산하거나 지어내지 마. 주어진 목록과 글에 있는 사실만 써.';

// ② 소명 회신 해석·증빙 대조
async function analyzeInquiry(required, reply) {
  const rule = AR.analyzeInquiryReply(required, reply);
  try {
    const text = await gemini(`${RULES}
대리점 소명 회신을 읽고 필수 증빙마다 제출 여부를 표시해.
필수 증빙 목록: ${JSON.stringify(required)}
회신 글: ${reply.text}
첨부 파일 이름: ${JSON.stringify(reply.attachments)}
JSON으로만 답해: {"items":[{"name":"목록의 이름 그대로","status":"제출|누락|불명확","evidence":"근거 문장 또는 첨부 이름"}],"candidate":"confirm|supplement|insufficient|registry_error","relationStart":"YYYY-MM 또는 null","summary":"한 문장"}
판정 후보 기준: 등록정보(주소·계좌 등)가 틀렸다는 내용과 정정 증빙이 있으면 registry_error, 모두 제출이면 confirm, 1~2개 누락이면 supplement, 그보다 많이 빠지거나 주장과 증빙이 맞지 않으면 insufficient.`, true);
    const ai = parseJson(text);
    const names = (ai.items || []).map((i) => i.name);
    const okShape = names.length === required.length && required.every((n) => names.includes(n)) && ai.items.every((i) => ['제출', '누락', '불명확'].includes(i.status)) && ['confirm', 'supplement', 'insufficient', 'registry_error'].includes(ai.candidate);
    if (!okShape) return { source: 'rule', result: rule, note: 'Gemini 응답 형식이 맞지 않아 규칙 결과 사용' };
    const missing = ai.items.filter((i) => i.status !== '제출').map((i) => i.name);
    const agrees = missing.length === rule.missing.length && missing.every((m) => rule.missing.includes(m));
    if (!agrees) return { source: 'rule', result: rule, note: `Gemini 대조 결과(누락 ${missing.length})가 첨부 목록과 달라 규칙 결과 사용` };
    return { source: 'gemini', result: { ...rule, items: ai.items, candidate: rule.registryHint ? 'registry_error' : (rule.candidate === 'same_owner' ? 'same_owner' : ai.candidate), relationStart: ai.relationStart || rule.relationStart, summary: ai.summary || rule.summary } };
  } catch (e) { return { source: 'rule', result: rule, note: `규칙 대체: ${e.message}` }; }
}

// ⑦ 과거 이력 회신 해석 — 원장 과거 버전에 쓰므로 규칙 결과와 같을 때만 Gemini로 표시
async function parseHistory(reply) {
  const rule = AR.parseHistoryReply(reply);
  try {
    const text = await gemini(`${RULES}
대리점 마스터 변경 이력 회신을 읽고 변경 내역을 뽑아.
회신: ${reply.text}
JSON으로만 답해: {"changes":[{"agency":"D-000","field":"representative_name|address|bank_account_no","from":"이전 값","to":"새 값","effective":"YYYY-MM-DD"}]}`, true);
    const ai = parseJson(text);
    const same = JSON.stringify((ai.changes || []).map((c) => [c.agency, c.field, c.from, c.to, c.effective])) === JSON.stringify(rule.changes.map((c) => [c.agency, c.field, c.from, c.to, c.effective]));
    return same ? { source: 'gemini', result: rule } : { source: 'rule', result: rule, note: 'Gemini 해석이 회신 원문 구조와 달라 규칙 결과 사용' };
  } catch (e) { return { source: 'rule', result: rule, note: `규칙 대체: ${e.message}` }; }
}

// ⑬ 등기부 해석 — 대표자 동일인 판단에 쓰므로 규칙 결과와 같을 때만 Gemini로 표시
async function parseRegistry(reply) {
  const rule = AR.parseRegistry(reply);
  try {
    const text = await gemini(`${RULES}
법인 등기부 확인 결과 글을 읽고 대리점별 대표이사 성명·생년을 뽑아.
글: ${reply.text}
JSON으로만 답해: {"records":{"D-000":{"rep":"성명","birth":"YYYY"}}}`, true);
    const ai = parseJson(text);
    const same = Object.keys(rule.records).every((k) => ai.records && ai.records[k] && ai.records[k].rep === rule.records[k].rep && String(ai.records[k].birth) === rule.records[k].birth);
    return same ? { source: 'gemini', result: rule } : { source: 'rule', result: rule, note: 'Gemini 해석이 등기부 결과와 달라 규칙 결과 사용' };
  } catch (e) { return { source: 'rule', result: rule, note: `규칙 대체: ${e.message}` }; }
}

// ⑧ 산정 기준표 해석
async function parseCriteria(reply) {
  const rule = AR.parseCriteriaReply(reply);
  try {
    const text = await gemini(`${RULES}
장려금 산정 기준 문서를 읽고 기준율과 예외를 뽑아.
문서: ${reply.text}
JSON으로만 답해: {"baseRate":0.12,"exceptions":[{"agencies":["D-000"],"rate":0.17}]}`, true);
    const ai = parseJson(text);
    const same = Math.abs((ai.baseRate || 0) - rule.table.baseRate) < 1e-9 && (ai.exceptions || []).length === rule.table.exceptions.length;
    return same ? { source: 'gemini', result: rule } : { source: 'rule', result: rule, note: 'Gemini 해석이 기준표와 달라 규칙 결과 사용' };
  } catch (e) { return { source: 'rule', result: rule, note: `규칙 대체: ${e.message}` }; }
}

// ⑩ 변경 요청 증빙 대조
async function checkChange(field, attachments) {
  const rule = AR.checkChangeEvidence(field, attachments);
  try {
    const text = await gemini(`${RULES}
거래처 정보 변경 요청의 증빙을 확인해. 필요한 증빙: ${JSON.stringify(rule.items.map((i) => i.name))}. 받은 첨부: ${JSON.stringify(attachments)}.
JSON으로만 답해: {"items":[{"name":"필요 증빙 이름","status":"제출|누락"}],"summary":"한 문장"}`, true);
    const ai = parseJson(text);
    const same = (ai.items || []).length === rule.items.length && rule.items.every((r) => (ai.items || []).some((i) => i.name === r.name && i.status === r.status));
    return same ? { source: 'gemini', result: { ...rule, summary: ai.summary || rule.summary } } : { source: 'rule', result: rule, note: 'Gemini 대조가 첨부 목록과 달라 규칙 결과 사용' };
  } catch (e) { return { source: 'rule', result: rule, note: `규칙 대체: ${e.message}` }; }
}

// 초안
const DRAFT_PURPOSE = {
  inquiry_letter: '대리점에 보내는 소명 요청서(정중하게, 확인 절차임을 밝히고 부정을 단정하지 않기)',
  supplement: '대리점에 보내는 보완 요청서(빠진 자료만)',
  approval_doc: '결재자에게 올리는 결재 문서(사실 나열, 결론은 결재자가 정함)',
  hold_notice: '대리점에 보내는 보류 통지(확인 절차 진행 중, 부정 단정 금지, 예상 지급일 안내)',
  post_review_report: '영업임원에게 올리는 사후 검토 보고서(회수 안 함, 결론은 영업임원·재무팀)',
  fin_warning: '재무팀이 영업임원·영업2팀에 보내는 마진 경고 메시지(산정 기준 재검토 요청)',
  criteria_memo: '영업임원용 산정 기준 재검토 메모(대안 비교, 결정은 영업임원)',
  monthly_report: '재무 책임자용 월간 통제 보고서',
};
async function draft(kind, ctx) {
  const rule = AR.draft(kind, ctx);
  try {
    const text = await gemini(`${RULES}
아래 정보로 ${DRAFT_PURPOSE[kind] || '업무 문서'} 초안을 한국어로 써. 숫자·날짜·대리점 코드는 아래 값만 그대로 써. 6~12줄, 제목 한 줄 포함.
정보(JSON): ${JSON.stringify(ctx)}
참고 초안: ${rule}`, false);
    return { source: 'gemini', text: text.trim() };
  } catch (e) { return { source: 'rule', text: rule, note: `규칙 대체: ${e.message}` }; }
}

module.exports = { status, parseRegistry, analyzeInquiry, parseHistory, parseCriteria, checkChange, draft };
