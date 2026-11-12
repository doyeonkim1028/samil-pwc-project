"""W02 설계 검증용 시뮬레이터 — 흐름 v0.5 규칙을 코드로 옮겨, 혜인(에이전시) 반응 시나리오를 돌려 봐요.

이건 앱이 아니라 **설계 점검 도구**예요. AI 해석(AI-1)은 시나리오에 미리 적은 분류로 대신하고(모의),
CEO·계약 담당·에이전시 회신도 모두 모의 입력이에요.

점검하는 불변 조건 (깨지면 FAIL):
  I1  07-17까지 유효한 통보가 없는데 CEO의 원조건 갱신 승인도 없음 → 승인 없는 자동 갱신
  I2  07-17에 기안이 보류 상태로 남음 → 기안 자동 확정
  I3  통보·발송이 사람 승인 없이 나감
  I4  서로 충돌하는 통보가 함께 나감 (해지 + 합의 등)
  I5  CEO 승인 범위 밖 조건으로 합의
  I6  끝났을 때 종결 상태도 아니고 다음 기한도 없는 '멈춘' 상태
설계에 규칙이 없는 상황을 만나면 UNDEFINED 로 기록하고, 시뮬레이터가 임시로 고른 처리를 함께 적어요.
"""
import csv
import os
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "analysis", "output")
Y = 2026
D = lambda m, d: date(Y, m, d)

AS_OF, BOARD, DEADLINE, EXPIRY = D(7, 1), D(7, 6), D(7, 17), D(8, 31)
BREAKEVEN_V1 = 0.38  # 적자 탈출선 (계산 스냅샷 v1, 가정 A-02 기반 시뮬레이션)


def add_bd(d, n):
    step = 1 if n >= 0 else -1
    while n:
        d += timedelta(days=step)
        if d.weekday() < 5:
            n -= step
    return d


def bd_between(a, b):
    n, d = 0, a
    while d < b:
        d += timedelta(days=1)
        if d.weekday() < 5:
            n += 1
    return n


def load_snapshot():
    path = os.path.join(OUT, "w02_influencer_contribution.csv")
    with open(path, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f, delimiter="|"))
    return {r["influencer_id"]: {"name": r["name"], "spend_rank": int(r["rank_spend_share"]),
                                 "roas": float(r["real_roas_base"])} for r in rows}


SNAP = load_snapshot()
PLANS = {"PLAN-001": "INF-001", "PLAN-002": "INF-001", "PLAN-003": "INF-001",
         "PLAN-004": "INF-003", "PLAN-005": "INF-005"}


class Sim:
    def __init__(self, scn):
        self.s = scn
        self.log, self.issues = [], []
        self.state = "통보 접수"
        self.notices = []            # (date, kind, approver)
        self.ceo = None              # 승인 범위·기본 행동
        self.breakeven = BREAKEVEN_V1
        self.reply_due = add_bd(DEADLINE, -scn.get("buffer_bd", 3))
        self.plans = {p: "대기" for p in PLANS}
        self.agreed_terms = None
        self.awaiting_ceo_since = None
        self.next_deadline = None

    # ── 기록 ──
    def L(self, d, msg):
        self.log.append(f"{d:%m-%d} {msg}")

    def I(self, kind, msg):
        self.issues.append((kind, msg))

    def send(self, d, kind):
        conflict = {"해지 통보": {"합의 확정 통보"}, "합의 확정 통보": {"해지 통보"}}
        for _, k, _ in self.notices:
            if k in conflict.get(kind, ()):
                self.I("FAIL", f"I4 충돌 통보: '{k}' 뒤에 '{kind}'")
        self.notices.append((d, kind, "계약 담당"))
        self.L(d, f"📨 {kind} 발송 (AI-5 초안 → 계약 담당 승인) [모의]")

    def valid_notice_by_deadline(self):
        kinds = {"조건 변경 통보", "해지 통보"}
        if self.s.get("a03_false"):
            kinds = {"해지 통보", "갱신 거절 + 조건 변경 통보"}
        return any(d <= DEADLINE and k in kinds for d, k, _ in self.notices)

    def in_range(self, t):
        r = self.ceo["range"]
        bad = []
        if t["fee_cut"] < r["fee_cut_min"]:
            bad.append(f"인하 {t['fee_cut']:.0%} < 최소 {r['fee_cut_min']:.0%}")
        if r["auto_end_required"] and not t["auto_end"]:
            bad.append("자동 종료 조항 거절")
        if t["term"] > r["term_max"]:
            bad.append(f"기간 {t['term']}개월 > 최대 {r['term_max']}개월")
        return bad

    # ── 처리 ──
    def start(self):
        d = AS_OF
        self.L(d, "E1 갱신 통보 접수 · AI-1 기한·금액 추출 · 기한 등록 · 하위 기안 3건 '계약 연동 보류'")
        for p in ("PLAN-001", "PLAN-002", "PLAN-003"):
            self.plans[p] = "계약 연동 보류"
        self.L(d, f"R18 내부 기한: 정보 회신 {add_bd(d, 4):%m-%d} · 에이전시 회신 {self.reply_due:%m-%d}")
        self.send(d, "정보 요청 메일")
        flagged = [f"{v['name']}" for k, v in SNAP.items() if v["spend_rank"] <= 3 and v["roas"] < 0]
        self.L(d, f"R16 전체 검토 → 검토 대상: {', '.join(flagged)} · Ava Glow 계약 확인 요청 · PLAN-005 기한 감시")
        self.L(add_bd(d, 1), "R17 이사회 지표 병기 작업 → 재무 · Masil 대표 승인 [모의]")
        self.state = "상신"
        self.awaiting_ceo_since = add_bd(d, 2)
        self.L(self.awaiting_ceo_since, "AI-4 대안 3개 + 추천(조건 변경 갱신) → CEO 상신")

    def ceo_decide(self, d, p):
        self.awaiting_ceo_since = None
        kind = p["decision"]
        self.L(d, f"E4 CEO 회신 [모의]: {kind}")
        if kind == "반려(정보 부족)":
            self.state = "정보 확인 중"
            self.L(d, "R8 확인 요청 재발송 → 회신 후 재상신 대기")
            self.awaiting_ceo_since = d
            return
        if kind == "해지":
            self.state = "해지 통보 대기"
            self.send(d, "해지 통보")
            self.state = "종결(해지)"
            return
        if kind == "원조건 갱신":
            self.state = "종결(원조건 갱신 · CEO 승인)"
            self.ceo = {"renew_ok": True}
            return
        # 조건 변경 승인 / 조건부 승인
        self.ceo = {"range": p.get("range", {"fee_cut_min": self.breakeven, "auto_end_required": True, "term_max": 6}),
                    "default": p.get("default"), "range_basis": self.breakeven}
        if self.state in ("재상신", "회신 대기", "협상 중") and any(k.startswith("조건 변경") or k.startswith("갱신 거절")
                                                          for _, k, _ in self.notices):
            self.L(d, "범위 재설정 → 협상 재개")
            self.state = "협상 중" if d > self.reply_due else "회신 대기"
            if p.get("pending_terms"):
                self.check_terms(d, p["pending_terms"])
            return
        window = bd_between(d, self.reply_due)
        kind_notice = "갱신 거절 + 조건 변경 통보" if self.s.get("fix_notice_wording") else "조건 변경 통보"
        self.send(d, kind_notice)
        if window < 2:
            self.I("WARN", f"R18 여유 부족: 에이전시 회신까지 {window}영업일")
            new_due = add_bd(EXPIRY, -5)
            self.I("UNDEFINED", f"여유 부족 시 새 회신 기한·기본 행동 시점이 정해져 있지 않음 → 임시로 {new_due:%m-%d}로 둠")
            self.reply_due = new_due
        self.state = "회신 대기"
        self.next_deadline = self.reply_due

    def check_terms(self, d, t):
        bad = self.in_range(t)
        if not bad:
            self.agreed_terms = t
            self.state = "합의"
            self.send(d, "합의 확정 통보")
            self.state = "종결(조건 변경 갱신)"
            return
        self.L(d, f"R10 범위 밖: {'; '.join(bad)} → CEO 긴급 재상신")
        self.state = "재상신"
        self.awaiting_ceo_since = d

    def agency(self, d, p):
        kind = p["type"]
        label = p.get("ai1", kind)
        self.L(d, f"E5 에이전시 회신 [모의] · AI-1 분류: {label}")
        if self.state.startswith("종결(해지)") or any(k == "해지 통보" for _, k, _ in self.notices):
            if kind in ("수락", "역제안"):
                self.I("UNDEFINED", "해지 통보를 이미 보낸 뒤 수락·역제안이 도착 — 철회할지 무시할지 규칙 없음 → 임시로 무시")
                return
        if self.state.startswith("종결(조건 변경") and kind == "번복":
            self.I("UNDEFINED", "합의 확정 통보 뒤 상대가 번복 — 재협상 vs 계약 위반 처리 규칙 없음 → 임시로 '협상 중'으로 되돌림")
            self.state = "협상 중"
            self.notices = [n for n in self.notices if n[1] != "합의 확정 통보"]
            return
        if kind == "불명확":
            hc = p.get("human_class")
            if hc:
                self.L(d, f"계약 담당이 직접 분류 → {hc}")
                return self.agency(d, {**p, "type": hc, "ai1": hc})
            self.I("UNDEFINED", "불명확 회신을 사람이 분류하지 않으면 회신 기한 타이머를 계속 둘지 규칙 없음 → 임시로 미회신 취급")
            return
        if kind == "기한 연장 요청":
            self.I("UNDEFINED", f"에이전시가 통보 기한 연장({p['to']})을 요청 — 서면 합의 전까지 07-17 유지 규칙 없음 → 임시로 07-17 유지")
            return
        if kind == "A-03 반박":
            self.L(d, "에이전시: '조건 변경 통보는 갱신 거절이 아니므로 원조건 자동 갱신'")
            if not self.valid_notice_by_deadline() and d <= DEADLINE:
                self.I("UNDEFINED", "A-03이 깨질 때의 분기가 없음 → 임시로 CEO 긴급 재상신")
                self.state = "재상신"
                self.awaiting_ceo_since = d
            return
        if kind == "경쟁사 이적 언급":
            self.L(d, "AI-7 위험 표시(협상력 변화) → CEO 참고 보고, 상태 유지")
            return
        if kind == "수락":
            return self.check_terms(d, p.get("terms", {"fee_cut": self.ceo["range"]["fee_cut_min"],
                                                       "auto_end": True, "term": 6}))
        if kind == "역제안":
            return self.check_terms(d, p["terms"])
        if kind == "거절":
            self.L(d, "원조건 고수 → CEO 긴급 재상신 (해지 or 원조건 갱신)")
            self.state = "재상신"
            self.awaiting_ceo_since = d

    def correction(self, d, p):
        old, self.breakeven = self.breakeven, p["breakeven"]
        self.L(d, f"E3 데이터 정정 → 스냅샷 v2 · AI-6: 적자 탈출선 {old:.0%} → {self.breakeven:.0%}")
        if self.ceo and "range" in self.ceo and self.ceo["range_basis"] != self.breakeven:
            self.I("UNDEFINED", "CEO 승인 범위가 v1 탈출선(절대값)으로 저장돼, 정정 후 범위를 자동으로 바꿀지 재승인할지 규칙 없음 → 임시로 v1 범위 유지")

    def tick(self, d):
        if self.awaiting_ceo_since:
            if d == add_bd(DEADLINE, -3):
                self.L(d, "R6 D-3: CEO 결재 미완료 → 긴급 상신")
            if d == add_bd(DEADLINE, -1):
                self.L(d, "R6 D-1: 통보 초안 붙여 CEO 최종 상신")
        if d == self.reply_due and self.state == "회신 대기":
            dft = self.ceo.get("default") if self.ceo else None
            self.L(d, f"⏰ 회신 기한 경과 · 미회신 → R15 기본 행동: {dft or '미지정'}")
            if dft == "해지":
                self.send(add_bd(d, 1), "해지 통보")
                self.state = "종결(해지)"
            elif dft == "협상 계속":
                self.state = "협상 중"
                self.next_deadline = EXPIRY
            elif dft == "원조건 갱신":
                self.state = "종결(원조건 갱신 · CEO 사전 승인)"
            else:
                self.state = "재상신"
                self.awaiting_ceo_since = d
        if d == add_bd(DEADLINE, -1):
            final = self.state.startswith("종결")
            for p, inf in PLANS.items():
                if self.plans[p] in ("대기", "계약 연동 보류"):
                    roas = SNAP[inf]["roas"]
                    if inf == "INF-001" and not final:
                        self.plans[p] = "부결(계약 미종결 · R5)"
                    elif roas < 0:
                        self.plans[p] = "부결(실질 ROAS < 0)"
                    else:
                        self.plans[p] = "축소 승인(임시)"
                        self.I("UNDEFINED", f"{p}({SNAP[inf]['name']}, ROAS {roas:.2f}) 부결/축소/승인 기준과 축소 비율이 없음 → 임시로 '축소'")
            self.L(d, "R5 07-17 전 기안 결정: " + ", ".join(f"{k} {v}" for k, v in self.plans.items()))
        if d == DEADLINE:
            renew_ok = self.ceo and self.ceo.get("renew_ok") or "원조건 갱신" in self.state
            if not self.valid_notice_by_deadline() and not renew_ok and not self.state.startswith("종결(해지)"):
                self.I("FAIL", "I1 07-17까지 유효한 통보 없음 → 승인 없는 자동 갱신")
                self.state = "⚠ 무권한 자동 갱신"
            if any(v in ("대기", "계약 연동 보류") for v in self.plans.values()):
                self.I("FAIL", "I2 기안이 보류인 채 07-17 경과 → 자동 확정")
        if d == EXPIRY and self.state in ("협상 중", "회신 대기", "재상신"):
            self.I("UNDEFINED", "08-31 만료까지 합의 없음 — 만료 후 상태(계약 종료·전속 해제·후속 작업)가 정의돼 있지 않음 → 임시로 '종결(만료)'")
            self.state = "종결(만료)"

    def run(self):
        self.start()
        events = sorted(self.s["events"], key=lambda e: e[0])
        d = AS_OF
        while d <= add_bd(EXPIRY, 1):
            for ed, kind, payload in events:
                if ed == d:
                    {"ceo": self.ceo_decide, "agency": self.agency, "correction": self.correction}[kind](d, payload)
            self.tick(d)
            d += timedelta(days=1)
        if any(a != "계약 담당" for _, _, a in self.notices):
            self.I("FAIL", "I3 사람 승인 없는 발송")
        if self.agreed_terms and self.ceo and "range" in self.ceo and self.in_range(self.agreed_terms):
            self.I("FAIL", "I5 승인 범위 밖 합의")
        if not self.state.startswith("종결") and not self.next_deadline:
            self.I("FAIL", f"I6 멈춘 상태: {self.state}")
        return self


R = lambda fee=0.38, end=True, term=6: {"fee_cut_min": fee, "auto_end_required": end, "term_max": term}
T = lambda fee, end=True, term=6: {"fee_cut": fee, "auto_end": end, "term": term}
CE = lambda d, dec="조건 변경 승인", default="협상 계속", rng=None, **kw: (d, "ceo", {"decision": dec, "default": default, "range": rng or R(), **kw})
AG = lambda d, t, **kw: (d, "agency", {"type": t, **kw})

SCENARIOS = [
    ("S01", "즉시 수락", [CE(D(7, 8)), AG(D(7, 10), "수락")]),
    ("S02", "범위 안 역제안 (인하 40%, 12개월)", [CE(D(7, 8), rng=R(term=12)), AG(D(7, 13), "역제안", terms=T(0.40, term=12))]),
    ("S03", "범위 밖 역제안 (20%) → CEO가 25%까지 허용 → 재역제안 25%", [
        CE(D(7, 8)), AG(D(7, 13), "역제안", terms=T(0.20)),
        CE(D(7, 15), rng=R(fee=0.25)), AG(D(7, 22), "역제안", terms=T(0.25))]),
    ("S04", "자동 종료 조항만 거절 → CEO가 조항 선택으로 완화", [
        CE(D(7, 8)), AG(D(7, 13), "역제안", terms=T(0.40, end=False)),
        CE(D(7, 15), rng=R(end=False), pending_terms=T(0.40, end=False))]),
    ("S05", "거절(원조건 고수) → CEO 해지", [CE(D(7, 8)), AG(D(7, 13), "거절"), CE(D(7, 15), dec="해지")]),
    ("S06", "거절 → CEO 원조건 갱신 수용", [CE(D(7, 8)), AG(D(7, 13), "거절"), CE(D(7, 15), dec="원조건 갱신")]),
    ("S07", "무응답 · 기본 행동 해지", [CE(D(7, 8), default="해지")]),
    ("S08", "무응답 · 기본 행동 협상 계속 → 08-10 수락", [CE(D(7, 8)), AG(D(8, 10), "수락")]),
    ("S09", "무응답 · 협상 계속 → 08-31까지 끝내 무응답", [CE(D(7, 8))]),
    ("S10", "무응답 · 기본 행동 미지정 → CEO 07-16 해지", [CE(D(7, 8), default=None), CE(D(7, 16), dec="해지")]),
    ("S11", "기본 행동 해지 실행 뒤 07-15 늦은 수락", [CE(D(7, 8), default="해지"), AG(D(7, 16), "수락")]),
    ("S12", "07-16 늦은 범위 안 역제안 (기본 행동 협상 계속)", [CE(D(7, 8)), AG(D(7, 16), "역제안", terms=T(0.45))]),
    ("S13a", "불명확 회신('긍정 검토 중') → 사람이 '수락'으로 분류", [CE(D(7, 8)), AG(D(7, 13), "불명확", human_class="수락")]),
    ("S13b", "불명확 회신 → 아무도 분류 안 함", [CE(D(7, 8)), AG(D(7, 13), "불명확")]),
    ("S14", "통보 기한 연장 요청 (08-01까지)", [CE(D(7, 8)), AG(D(7, 10), "기한 연장 요청", to="08-01"), AG(D(7, 24), "수락")]),
    ("S15", "수락 후 번복", [CE(D(7, 8)), AG(D(7, 10), "수락"), AG(D(7, 20), "번복"), AG(D(8, 5), "역제안", terms=T(0.40))]),
    ("S16a", "A-03 반박: '조건 변경 통보는 갱신 거절 아님'", [CE(D(7, 8)), AG(D(7, 15), "A-03 반박")], {"a03_false": True}),
    ("S16b", "A-03 반박 + 통보 문안을 '갱신 거절 + 조건 변경'으로 보완", [CE(D(7, 8)), AG(D(7, 15), "A-03 반박")], {"a03_false": True, "fix_notice_wording": True}),
    ("S17", "여러 차례 역제안 (07-20 → 08-05 → 08-20)", [
        CE(D(7, 8)), AG(D(7, 20), "역제안", terms=T(0.20)), CE(D(7, 22), rng=R(fee=0.30)),
        AG(D(8, 5), "역제안", terms=T(0.28)), CE(D(8, 7), rng=R(fee=0.30)), AG(D(8, 20), "역제안", terms=T(0.30))]),
    ("S18", "CEO 결재 07-13 지연 → 여유 부족", [CE(D(7, 13)), AG(D(7, 20), "수락")]),
    ("S19", "경쟁사 이적 언급 + 범위 밖 역제안", [CE(D(7, 8)), AG(D(7, 10), "경쟁사 이적 언급"), AG(D(7, 13), "역제안", terms=T(0.15))]),
    ("S20", "협상 중 반품 정정 (탈출선 38%→30%) + 32% 역제안", [CE(D(7, 8)), (D(7, 9), "correction", {"breakeven": 0.30}), AG(D(7, 13), "역제안", terms=T(0.32))]),
    ("S21", "CEO 반려(성과 피 미확인) → 07-10 재상신 승인 → 수락", [CE(D(7, 6), dec="반려(정보 부족)"), CE(D(7, 10)), AG(D(7, 14), "수락")]),
]


def main():
    lines = ["# W02 흐름 v0.5 시뮬레이션 결과", "",
             "> `analysis/w02_flow_sim.py` 실행 결과. 설계 점검용이며 모든 회신·결재는 **모의 입력**, AI-1 분류도 시나리오에 미리 적은 값이에요.", ""]
    summary = []
    for item in SCENARIOS:
        sid, title, events = item[:3]
        opts = item[3] if len(item) > 3 else {}
        sim = Sim({"events": events, **opts}).run()
        n = {k: sum(1 for x, _ in sim.issues if x == k) for k in ("FAIL", "UNDEFINED", "WARN")}
        verdict = "❌" if n["FAIL"] else ("⚠️" if n["UNDEFINED"] else "✅")
        summary.append((sid, title, sim.state, verdict, n))
        lines += [f"## {sid} {title}", "", f"**결과:** {verdict} 최종 상태 `{sim.state}`", "", "```"] + sim.log + ["```", ""]
        if sim.issues:
            lines += [f"- **{k}** {m}" for k, m in sim.issues] + [""]
    head = ["## 요약", "", "| 시나리오 | 내용 | 최종 상태 | 판정 | FAIL | 규칙 없음 | 경고 |", "|---|---|---|---|---|---|---|"]
    head += [f"| {a} | {b} | {c} | {v} | {n['FAIL']} | {n['UNDEFINED']} | {n['WARN']} |" for a, b, c, v, n in summary]
    lines = lines[:4] + head + [""] + lines[4:]
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, "w02_flow_sim_report.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    for a, b, c, v, n in summary:
        print(f"{v} {a:5} {b:45} → {c:28} F{n['FAIL']} U{n['UNDEFINED']} W{n['WARN']}")
    print("\n저장:", path)


if __name__ == "__main__":
    main()
