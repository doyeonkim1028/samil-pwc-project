"""앱이 쓰는 데이터 파일(data/app_data.json)을 만들어요.

원본(01_참가자_배포용/04_원본데이터)은 읽기만 하고 git 에 올리지 않아요. 앱에는 이 스크립트가 만든
**계산 결과(집계값)** 만 들어가요. 모든 값에 출처(원본 파일·계산·가정)를 함께 적어요.

실행: python analysis/build_app_data.py   (먼저 analysis/w02_influencer_contribution.py 를 실행)
"""
import csv
import json
import os
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "01_참가자_배포용", "04_원본데이터", "02_masil")
OUT = os.path.join(ROOT, "data", "app_data.json")


def read(rel):
    with open(os.path.join(SRC, rel), encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f, delimiter="|"))


def main():
    with open(os.path.join(ROOT, "analysis", "output", "w02_influencer_contribution.csv"), encoding="utf-8-sig") as f:
        contrib = list(csv.DictReader(f, delimiter="|"))
    influencers = []
    for r in contrib:
        influencers.append({
            "id": r["influencer_id"], "name": r["name"], "tier": r["tier"], "country": r["country"],
            "fee_type": r["fee_type"], "orders": int(r["orders"]), "gmv": int(r["gmv"]), "refund": int(r["refund"]),
            "marketing_spend": int(r["marketing_spend"]), "influencer_fee": int(r["influencer_fee"]),
            "cogs": int(r["cogs"]), "channel_fee": int(r["channel_fee"]), "shipping": int(r["shipping"]),
            "return_logistics": int(r["return_logistics"]),
            "contribution_profit": int(r["cp_base"]), "real_roas": float(r["real_roas_base"]),
            "real_roas_fee_back": float(r["real_roas_fee_back"]), "real_roas_cogs_back": float(r["real_roas_cogs_back"]),
            "nominal_roas": float(r["nominal_roas"]), "return_rate": float(r["return_rate"]),
            "spend_share": float(r["spend_share"]), "spend_rank": int(r["rank_spend_share"]),
            "roas_rank": int(r["rank_real_roas_base"]), "cp_rank": int(r["rank_cp_base"]),
            "order_period": r["order_period"], "spend_period": r["spend_period"],
        })

    campaigns = {c["campaign_id"]: c for c in read("master/m_campaign_ms.csv")}
    plans = [{
        "id": p["plan_id"], "campaign_id": p["campaign_id"], "campaign_name": campaigns[p["campaign_id"]]["campaign_name"],
        "influencer_id": campaigns[p["campaign_id"]]["influencer_id"],
        "requested": int(p["requested_budget_krw"]), "expected_gmv": int(p["expected_gmv_krw"]),
        "settlement_date": p["settlement_date"], "deadline": p["contract_deadline"],
    } for p in read("marketing/mkt_budget_plan_ms.csv")]

    # 반기별 GMV vs 실질 공헌이익 (R17 이사회 지표, 표본 · 방향·비율만)
    cost = {(c["sku_id"], c["channel_id"]): c for c in read("marketing/mkt_cost_master_ms.csv")}
    refunds = {x["order_id"]: int(x["refund_amount_krw"]) for x in read("marketing/mkt_returns_ms.csv")}
    half = lambda d: d[:4] + (" 상반기" if d[5:7] <= "06" else " 하반기")
    gmv, cp = defaultdict(int), defaultdict(float)
    for o in read("marketing/mkt_orders_ms.csv"):
        c, g, k = cost[(o["sku_id"], o["channel_id"])], int(o["gmv_krw"]), half(o["order_date"])
        rf = refunds.get(o["order_id"], 0)
        gmv[k] += g
        cp[k] += (g - rf - int(c["product_cost_krw"]) - g * float(c["channel_fee_pct"]) / 100
                  - int(c["shipping_cost_krw"]) - (int(c["return_logistics_cost_krw"]) if rf else 0))
    for s in read("marketing/mkt_ad_spend_ms.csv"):
        cp[half(s["spend_date"])] -= int(s["ad_cost_krw"])
    board = []
    prev = None
    for k in sorted(gmv):
        row = {"period": k, "gmv": gmv[k], "contribution_profit": round(cp[k])}
        if prev:
            row["gmv_change"] = gmv[k] / prev["gmv"] - 1
            row["cp_change"] = cp[k] / prev["contribution_profit"] - 1 if prev["contribution_profit"] else None
        board.append(row)
        prev = row

    heyin = next(i for i in influencers if i["id"] == "INF-001")
    data = {
        "version": "v0.6",
        "as_of": "2026-07-01",
        "note": "커머스 계열은 대표 표본이에요(A05 3항). 비중·순위·방향으로만 쓰고 계약 28억(풀스케일)과 곱하지 않아요.",
        "sources": {
            "influencers": "analysis/w02_influencer_contribution.py ← mkt_orders_ms · mkt_returns_ms · mkt_ad_spend_ms · mkt_cost_master_ms · m_campaign_ms · m_influencer_ms",
            "plans": "02_masil/marketing/mkt_budget_plan_ms.csv (원본)",
            "board": "analysis/build_app_data.py — 주문일·광고비 집행일 기준 반기 집계 (계산)",
            "contract": "02_masil/marketing/inf001_exclusive_contract_notice.md (원본)",
            "approval": "00_common/approval_authority_policy.md (원본)",
        },
        "contract": {"id": "INF-001", "influencer": "혜인", "fixed_fee_krw": 2_800_000_000, "expiry": "2026-08-31",
                     "notice_deadline": "2026-07-17", "auto_renew": "미통보 시 동일 조건 1년 자동 갱신",
                     "penalty": "갱신 후 중도 해지 시 잔여 고정 피 50%", "approver": "CEO/이사회 (연 10억 초과)"},
        "breakeven": {"fee_cut": -heyin["contribution_profit"] / heyin["influencer_fee"],
                      "basis": "표본에서 혜인 인플루언서 비용을 줄였을 때 공헌이익이 0이 되는 인하율 (매출·반품·다른 광고비는 그대로 가정, A-02)"},
        "influencers": influencers,
        "plans": plans,
        "board": board,
        "board_date": "2026-07-06",
        "benchmark": {"return_rate": 0.08, "repurchase_rate": 0.22, "source": "05_external/benchmark/ext_industry_benchmark.csv"},
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print("저장:", OUT, f"· 인플루언서 {len(influencers)} · 기안 {len(plans)} · 반기 {len(board)} · 탈출선 {data['breakeven']['fee_cut']:.1%}")


if __name__ == "__main__":
    main()
