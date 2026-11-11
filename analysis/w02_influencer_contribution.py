"""W02 · 인플루언서별 실질 공헌이익과 집행 비중 비교.

원본(01_참가자_배포용/04_원본데이터)은 읽기만 하고, 결과는 analysis/output/ 에 따로 써요.

계산 기준 — A05 5항 (구판 calculation_definitions 1.4 와 충돌하면 A05 가 우선):
  Net Revenue          = GMV - 반품환불액   (GMV 는 원본 정의상 쿠폰 반영 후·VAT 제외)
  Contribution Profit  = Net Revenue - 제품원가 - 마케팅비 - 채널수수료 - 출고물류비 - 반품물류비
                         (각 한 번씩. 같은 주문에 쿠폰·환불을 다시 차감하지 않아요)
  Marketing Spend      = mkt_ad_spend_ms.ad_cost_krw 합계 (인플루언서+퍼포먼스+오프라인)
                         (influencer_fee_krw 는 ad_cost_krw 에 이미 포함돼 있어 다시 더하지 않아요)
  명목 ROAS = GMV / Marketing Spend,  실질 ROAS = Contribution Profit / Marketing Spend
  원가·수수료율·물류비 = mkt_cost_master_ms (SKU×채널 고정값)

집계 기준:
  - 모집단: 캠페인에 귀속된 주문 전체(mkt_orders_ms.campaign_id, last-click 7일 귀속값 그대로)
  - 방식: 주문 기준 집단 + 기준일(2026-07-01)까지 확인된 해당 주문의 환불을 연결
  - 마케팅비: 해당 인플루언서 캠페인에 귀속된 ad_cost_krw 전액 (기간은 출력에 표시)

[참가자 가정] — 원본에 없는 부분이라 명시해요 (A05 5항 요구)
  A1. 주문 1행 = 1 EA. 제품원가·출고물류비를 주문당 1회 적용 (주문 파일에 수량 컬럼 없음).
  A2. 채널수수료 = GMV × channel_fee_pct (매출 기준).
  A3. 반품물류비는 환불된 주문에 1회 적용.
  A4. 기본 시나리오는 환불 시 제품원가·채널수수료를 회수하지 않는다고 봐요
      (회수 근거 자료가 없어 확정 사실로 가정하지 않음). 회수 가정은 아래 시나리오로만 비교해요.

시나리오 (같은 데이터, 비용 가정만 다름):
  base      : A1~A4 그대로
  fee_back  : 환불 주문의 채널수수료를 돌려받는다고 가정 (수수료 = Net Revenue 기준)
  cogs_back : 환불 주문의 제품원가를 회수(재판매 가능)한다고 가정

주의: 커머스 계열은 대표 표본이에요 (A05 3항). 결과는 비중·순위·방향으로만 쓰고,
      전속계약 28억(풀스케일)과 곱하거나 연간 예산에 곱해 확정 손익으로 제시하지 않아요.
"""
import csv
import os
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "01_참가자_배포용", "04_원본데이터", "02_masil")
OUT = os.path.join(ROOT, "analysis", "output")
AS_OF = "2026-07-01"
SCENARIOS = ["base", "fee_back", "cogs_back"]


def read(rel):
    with open(os.path.join(DATA, rel), encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f, delimiter="|"))


def krw(v):
    """NONE(해당 없음)은 0과 구분해야 하지만, 비용 합산에서는 '발생 없음'이라 0으로 더해요."""
    return 0 if v == "NONE" else int(v)


influencers = {r["influencer_id"]: r for r in read("master/m_influencer_ms.csv")}
campaigns = {r["campaign_id"]: r for r in read("master/m_campaign_ms.csv")}
cost = {(r["sku_id"], r["channel_id"]): r for r in read("marketing/mkt_cost_master_ms.csv")}
refunds = {r["order_id"]: r for r in read("marketing/mkt_returns_ms.csv")
           if r["refund_completed_date"] < AS_OF}

FIELDS = ["orders", "gmv", "refund", "returned_orders", "cogs", "cogs_refunded_orders",
          "channel_fee", "channel_fee_refunded", "shipping", "return_logistics",
          "marketing_spend", "influencer_fee"]
agg = defaultdict(lambda: dict.fromkeys(FIELDS, 0))
period = defaultdict(lambda: {"order_min": "9999", "order_max": "0000",
                              "spend_min": "9999", "spend_max": "0000"})
missing_cost = 0

for o in read("marketing/mkt_orders_ms.csv"):
    camp = campaigns.get(o["campaign_id"])
    if camp is None:
        continue
    inf = camp["influencer_id"]
    c = cost.get((o["sku_id"], o["channel_id"]))
    if c is None:
        missing_cost += 1
        continue
    a, p = agg[inf], period[inf]
    gmv = int(o["gmv_krw"])
    fee = gmv * float(c["channel_fee_pct"]) / 100                # A2
    a["orders"] += 1
    a["gmv"] += gmv
    a["cogs"] += int(c["product_cost_krw"])                       # A1
    a["shipping"] += int(c["shipping_cost_krw"])                  # A1
    a["channel_fee"] += fee
    p["order_min"] = min(p["order_min"], o["order_date"])
    p["order_max"] = max(p["order_max"], o["order_date"])
    rf = refunds.get(o["order_id"])
    if rf:
        amt = int(rf["refund_amount_krw"])
        a["refund"] += amt
        a["returned_orders"] += 1
        a["return_logistics"] += int(c["return_logistics_cost_krw"])  # A3
        a["cogs_refunded_orders"] += int(c["product_cost_krw"])       # cogs_back 용
        a["channel_fee_refunded"] += amt * float(c["channel_fee_pct"]) / 100  # fee_back 용

for s in read("marketing/mkt_ad_spend_ms.csv"):
    inf = campaigns[s["campaign_id"]]["influencer_id"]
    agg[inf]["marketing_spend"] += krw(s["ad_cost_krw"])
    agg[inf]["influencer_fee"] += krw(s["influencer_fee_krw"])
    p = period[inf]
    p["spend_min"] = min(p["spend_min"], s["spend_date"])
    p["spend_max"] = max(p["spend_max"], s["spend_date"])


def contribution(a, scenario):
    net_rev = a["gmv"] - a["refund"]
    cogs = a["cogs"] - (a["cogs_refunded_orders"] if scenario == "cogs_back" else 0)
    fee = a["channel_fee"] - (a["channel_fee_refunded"] if scenario == "fee_back" else 0)
    return net_rev - cogs - a["marketing_spend"] - fee - a["shipping"] - a["return_logistics"]


rows = []
for inf_id, a in agg.items():
    info, p = influencers[inf_id], period[inf_id]
    spend = a["marketing_spend"]
    r = {
        "influencer_id": inf_id,
        "name": info["influencer_name"],
        "tier": info["tier"],
        "country": info["primary_country"],
        "fee_type": info["fee_type"],
        "order_period": f"{p['order_min']}~{p['order_max']}",
        "spend_period": f"{p['spend_min']}~{p['spend_max']}",
        **{k: round(v) for k, v in a.items()},
        "net_revenue": a["gmv"] - a["refund"],
        "nominal_roas": a["gmv"] / spend if spend else None,
        "return_rate": a["returned_orders"] / a["orders"],
    }
    for sc in SCENARIOS:
        cp = contribution(a, sc)
        r[f"cp_{sc}"] = round(cp)
        r[f"real_roas_{sc}"] = cp / spend if spend else None
    rows.append(r)

total_spend = sum(r["marketing_spend"] for r in rows)
total_gmv = sum(r["gmv"] for r in rows)
for r in rows:
    r["spend_share"] = r["marketing_spend"] / total_spend
    r["gmv_share"] = r["gmv"] / total_gmv


def rank(key):
    ordered = sorted(rows, key=lambda r: (r[key] is None, -(r[key] or 0)))
    for i, r in enumerate(ordered, 1):
        r["rank_" + key] = i


for k in ["spend_share", "gmv", *[f"cp_{s}" for s in SCENARIOS], *[f"real_roas_{s}" for s in SCENARIOS]]:
    rank(k)

rows.sort(key=lambda r: r["rank_spend_share"])
os.makedirs(OUT, exist_ok=True)
out_path = os.path.join(OUT, "w02_influencer_contribution.csv")
with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), delimiter="|")
    w.writeheader()
    for r in rows:
        w.writerow({k: ("NONE" if v is None else f"{v:.4f}" if isinstance(v, float) else v)
                    for k, v in r.items()})

print(f"기준일 {AS_OF} · 원가 매칭 실패 주문 {missing_cost}건 · 환불 연결 {sum(r['returned_orders'] for r in rows)}건")
print(f"주문 기간 {min(p['order_min'] for p in period.values())}~{max(p['order_max'] for p in period.values())}"
      f" · 광고비 기간 {min(p['spend_min'] for p in period.values())}~{max(p['spend_max'] for p in period.values())}\n")
print(f"{'인플루언서':<16}{'집행비중':>8}{'순위':>4} {'GMV순위':>6} {'공헌이익(base)':>16}{'순위':>4}"
      f" {'실질ROAS':>8}{'순위':>4} | {'fee_back':>8}{'순위':>4} {'cogs_back':>9}{'순위':>4} {'반품률':>7}")
for r in rows:
    print(f"{r['influencer_id']+' '+r['name']:<16}{r['spend_share']*100:7.1f}%{r['rank_spend_share']:>4}"
          f" {r['rank_gmv']:>6} {r['cp_base']:>16,}{r['rank_cp_base']:>4}"
          f" {r['real_roas_base']:>8.2f}{r['rank_real_roas_base']:>4} |"
          f" {r['real_roas_fee_back']:>8.2f}{r['rank_real_roas_fee_back']:>4}"
          f" {r['real_roas_cogs_back']:>9.2f}{r['rank_real_roas_cogs_back']:>4}"
          f" {r['return_rate']*100:6.1f}%")
print(f"\n저장: {out_path}")
