// 운영 중 AI (설계 문서 2-1장) — Gemini(OpenAI 호환 방식) + 규칙 기반 대체 + 결과 검사
// 키: 환경변수 LLM_API_KEY (axhub 비밀 환경변수 / 로컬은 .env). 코드·git·브라우저에는 두지 않아요.
// AI는 해석·설명·초안만 해요. 결정·발송·숫자 생성은 하지 않아요(R13). 숫자는 엔진이 준 값만 인용하게 검사해요.
"use strict";
const crypto = require("crypto");

const BASE = (process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/$/, "");
const MODEL = process.env.LLM_MODEL || "gemini-2.5-flash";
const TIMEOUT_MS = 20000;
const REPLY_TYPES = ["수락", "역제안", "거절", "불명확", "기한 연장 요청", "번복", "A-03 반박", "경쟁사 이적 언급"];
const cache = new Map();

const status = () => ({ configured: !!process.env.LLM_API_KEY, model: MODEL, base: BASE.replace(/\/\/([^/]+).*/, "//$1") });

async function chat(messages, { json = false } = {}) {
  if (!process.env.LLM_API_KEY) throw new Error("LLM_API_KEY 없음");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({ model: MODEL, messages, temperature: 0.2, ...(json ? { response_format: { type: "json_object" } } : {}) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const text = body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
    if (!text) throw new Error("빈 응답");
    return text;
  } finally { clearTimeout(timer); }
}

// ── AI-1 회신 해석 ──
function ruleClassify(text) {
  const t = text.replace(/\s+/g, " ");
  const has = re => re.test(t);
  let type = "불명확";
  if (has(/자동\s*갱신|갱신\s*거절이\s*아니|원조건으로\s*갱신/)) type = "A-03 반박";
  else if (has(/철회|번복|없던\s*일|취소하겠/)) type = "번복";
  else if (has(/연장|미뤄|늦춰|기한을\s*\d|까지\s*시간/)) type = "기한 연장 요청";
  else if (has(/경쟁|다른\s*브랜드|타사|이적/) && !has(/\d+\s*%/)) type = "경쟁사 이적 언급";
  else if (has(/\d+\s*(%|퍼센트|프로)/) || has(/대신|역제안|조정해\s*주|으로\s*하자|으로\s*해\s*주/)) type = "역제안";
  else if (has(/거절|어렵|불가|기존\s*조건|원래\s*조건|그대로\s*유지|받아들일\s*수\s*없/)) type = "거절";
  else if (has(/수락|동의|받아들이|합의|좋습니다|진행하겠|그렇게\s*하겠/)) type = "수락";
  const fee = t.match(/(\d{1,2})\s*(%|퍼센트|프로)/);
  const months = t.match(/(\d{1,2})\s*개월/);
  const years = t.match(/(\d)\s*년/);
  const term = months ? +months[1] : years ? +years[1] * 12 : null;
  const autoEndRejected = has(/자동\s*종료[^.。]*?(빼|삭제|거절|어렵|불가|없이|제외)/);
  const to = (t.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/) || []).slice(1);
  return {
    type,
    terms: type === "역제안" || (type === "수락" && fee) ? { fee_cut: fee ? +fee[1] / 100 : null, auto_end: !autoEndRejected, term: term || 6 } : null, // 수락에 숫자가 없으면 우리 제안 그대로 수락
    to: to.length ? `${to[0].padStart(2, "0")}-${to[1].padStart(2, "0")}` : null,
    confidence: type === "불명확" ? 0.3 : 0.7,
    evidence: "규칙(키워드·숫자) 기반",
  };
}

function validateClassification(c, text) {
  const errs = [];
  if (!REPLY_TYPES.includes(c.type)) errs.push(`알 수 없는 유형 ${c.type}`);
  if (c.terms && c.terms.fee_cut != null) {
    const n = Math.round(c.terms.fee_cut * 100);
    if (!(c.terms.fee_cut > 0 && c.terms.fee_cut < 1)) errs.push("인하율 범위 밖");
    else if (!new RegExp(`(^|\\D)${n}\\s*(%|퍼센트|프로)`).test(text)) errs.push(`원문에 없는 인하율 ${n}%`);
  }
  if (c.terms && c.terms.term != null && c.terms.term !== 6) {
    const ok = new RegExp(`(^|\\D)${c.terms.term}\\s*개월`).test(text) || (c.terms.term % 12 === 0 && new RegExp(`(^|\\D)${c.terms.term / 12}\\s*년`).test(text));
    if (!ok) errs.push(`원문에 없는 기간 ${c.terms.term}개월`);
  }
  return errs;
}

async function classifyReply(text) {
  const fallback = () => ({ ...ruleClassify(text), mode: "fallback" });
  if (!process.env.LLM_API_KEY) return { ...fallback(), note: "키 없음 → 규칙 기반 대체" };
  try {
    const sys = `너는 Masil Commerce 계약 담당을 돕는 AI-1(회신 해석)이다. 인플루언서 혜인(INF-001) 소속 에이전시의 회신 메일을 읽고 JSON 하나만 출력한다.
우리 제안: 현 조건 갱신 거절 + 새 조건(고정 피 인하, 실질 공헌이익 연동 성과 피, 반품률 조건, 6개월, 만료 시 자동 종료 조항).
type은 다음 중 하나: ${REPLY_TYPES.join(", ")}. 판단이 애매하면 "불명확".
terms는 수락·역제안일 때만: {"fee_cut": 고정 피 인하율(0~1, 원문에 숫자가 있을 때만, 없으면 null), "auto_end": 자동 종료 조항 수용 여부(언급 없으면 true), "term": 계약 기간 개월(언급 없으면 6)}.
기한 연장 요청이면 "to": "MM-DD". 원문에 없는 숫자를 만들지 마라. confidence는 0~1, evidence는 근거가 된 원문 구절.
형식: {"type":"","terms":null,"to":null,"confidence":0.0,"evidence":""}`;
    const out = JSON.parse((await chat([{ role: "system", content: sys }, { role: "user", content: text }], { json: true })).replace(/^```json|```$/g, "").trim());
    const c = { type: out.type, terms: out.terms || null, to: out.to || null, confidence: +out.confidence || 0, evidence: out.evidence || "" };
    if (c.terms) c.terms = { fee_cut: c.terms.fee_cut == null ? null : +c.terms.fee_cut, auto_end: c.terms.auto_end !== false, term: +c.terms.term || 6 };
    if (c.type === "수락" && c.terms && c.terms.fee_cut == null) c.terms = null; // 숫자 없는 수락 = 우리 제안 그대로
    if (c.type === "역제안" && (!c.terms || c.terms.fee_cut == null)) c.type = "불명확", c.note = "역제안인데 인하율이 없음 → 불명확(R24)";
    const errs = validateClassification(c, text);
    if (errs.length) return { ...fallback(), note: `Gemini 결과 검사 실패(${errs.join("; ")}) → 규칙 기반 대체` };
    if (c.confidence < 0.6 && c.type !== "불명확") c.type = "불명확", c.note = "확신도 낮음 → 불명확(R24)";
    return { ...c, mode: "gemini", model: MODEL };
  } catch (e) {
    return { ...fallback(), note: `Gemini 호출 실패(${e.message}) → 규칙 기반 대체` };
  }
}

// ── AI-3·4·5·6·7 글쓰기: 엔진이 준 사실(facts)만 인용 ──
const ROLE_GUIDE = {
  "AI-3": "성과 해석: 왜 이런 결과인지 3~5문장으로 설명한다. 표본 데이터라 비중·순위·방향으로만 말하고, 28억과 곱한 금액을 만들지 않는다.",
  "AI-4": "CEO 결재 문서: 대안 3개(갱신·조건 변경 갱신·해지)의 근거·위험·필요 승인을 표 없이 짧은 항목으로 쓰고, 추천안과 이유를 쓴다. 결정은 CEO가 한다고 끝에 적는다.",
  "AI-5": "메일 초안: 상대방(에이전시) 또는 내부 담당자에게 보낼 정중한 한국어 메일. 제목 1줄 + 본문. 우리가 이미 정한 조건만 쓴다.",
  "AI-6": "변경 영향 분석: 무엇이 바뀌었고, 진행 중인 결재·제안의 결론이 바뀌는지 유지되는지, 그 근거를 3~4문장으로.",
  "AI-7": "역제안 대응 지원: 역제안을 CEO 승인 범위와 비교하고, 받아들이면 무엇이 달라지는지, 대응안 1~2개를 제시한다.",
};

function allowedNumbers(facts) {
  const set = new Set();
  const walk = v => {
    if (v == null) return;
    if (typeof v === "number") { if (v < 0) return walk(-v); set.add(String(v)); set.add(String(Math.round(v))); set.add(String(Math.round(v * 100))); set.add(v.toFixed(1)); set.add(v.toFixed(2)); set.add((v * 100).toFixed(1)); return; }
    if (typeof v === "string") { (v.match(/\d+(\.\d+)?/g) || []).forEach(n => set.add(n)); return; }
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(facts);
  ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "28", "2026", "2025", "12"].forEach(n => set.add(n));
  return set;
}

function checkNumbers(text, facts) {
  const ok = allowedNumbers(facts);
  const bad = (text.replace(/[,]/g, "").match(/\d+(\.\d+)?/g) || []).filter(n => !ok.has(n) && !ok.has(String(+n)));
  return [...new Set(bad)];
}

async function write(role, facts, fallbackText) {
  const key = role + ":" + crypto.createHash("sha1").update(JSON.stringify(facts)).digest("hex");
  if (cache.has(key)) return { ...cache.get(key), cached: true };
  let result;
  if (!process.env.LLM_API_KEY) result = { text: fallbackText, mode: "fallback", note: "키 없음 → 규칙 기반 문안" };
  else {
    try {
      const sys = `너는 Aurora Holdings 계열 Masil Commerce의 운영 시스템 안에서 일하는 ${role}이다. ${ROLE_GUIDE[role] || ""}
규칙: 한국어로 간결하게. 아래 facts에 있는 숫자·날짜만 쓴다(새 숫자를 만들지 않는다). 결정하거나 승인했다고 쓰지 않는다. 원본 사실과 가정(A-xx)을 구분해 표시한다.`;
      const text = (await chat([{ role: "system", content: sys }, { role: "user", content: "facts:\n" + JSON.stringify(facts, null, 1) }])).trim();
      const bad = checkNumbers(text, facts);
      result = bad.length
        ? { text: fallbackText, mode: "fallback", note: `Gemini 문안에 facts에 없는 숫자(${bad.slice(0, 5).join(", ")}) → 규칙 기반 문안` }
        : { text, mode: "gemini", model: MODEL };
    } catch (e) {
      result = { text: fallbackText, mode: "fallback", note: `Gemini 호출 실패(${e.message}) → 규칙 기반 문안` };
    }
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, result);
  return result;
}

module.exports = { status, classifyReply, ruleClassify, write, checkNumbers, REPLY_TYPES };
