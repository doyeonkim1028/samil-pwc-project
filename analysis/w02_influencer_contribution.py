"""W02 · 인플루언서별 실질 공헌이익과 집행 비중 비교.

원본(01_참가자_배포용/04_원본데이터)은 읽기만 하고, 결과는 analysis/output/ 에 따로 써요.

계산 기준 (calculation_definitions 1.4 · data_dictionary 4항):
  Net Revenue          = GMV - 반품환불액            (GMV 는 쿠폰 반영 후·VAT 제외)
  Contribution Profit  = Net Revenue - COGS - 쿠폰 - 마케팅지출 - 채널수수료
                         - 배송비 - 반품물류비
  Marketing Spend      = mkt_ad_spend_ms.ad_cost_krw 전액 (인플루언서+퍼포먼스+오프라인)
                         (influencer_fee_krw 는 ad_cost_krw 안에 포함돼 있어 따로 빼지 않아요)
  Real ROAS            = Contribution Profit / Marketing Spend
  COGS·수수료율·물류비 = mkt_cost_master_ms (SKU×채널 고정값), 캠페인 귀속 = 주문의 campaign_id

[참가자 가정]
  A1. 주문 1행 = 1 EA 로 보고 제품원가·배송비를 주문당 1회 적용해요 (주문 파일에 수량 컬럼이 없어요).
  A2. 채널수수료 = GMV × channel_fee_pct.
  A3. 반품물류비는 반품된 주문에만 1회 적용해요.
  A4. 쿠폰은 두 정의 문서가 모두 별도 차감 항목으로 적고 있어 정의 그대로 차감해요.
      (GMV 가 이미 쿠폰 반영 후라 중복 차감 소지가 있어서, 쿠폰을 빼지 않은 값도 민감도로 함께 내요.)

주의: 커머스 계열은 대표 표본이에요 (data_dictionary 6항). 결과는 비중·순위·방향으로만 쓰고,
      전속계약 28억(풀스케일)과 곱하거나 절대금액으로 대사하지 않아요.
"""
import csv
import os
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "01_참가자_배포용", "04_원본데이터", "02_masil")
OUT = os.path.join(ROOT, "analysis", "output")


def read(rel):
    with open(os.path.join(DATA, rel), encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f, delimiter="|"))


influencers = {r["influencer_id"]: r for r in read("master/m_influencer_ms.csv")}
campaigns = {r["campaign_id"]: r for r in read("master/m_campaign_ms.csv")}
cost = {(r["sku_id"], r["channel_id"]): r for r in read("marketing/mkt_cost_master_ms.csv")}
refunds = {r["order_id"]: int(r["refund_amount_krw"]) for r in read("marketing/mkt_returns_ms.csv")}

FIELDS = ["orders", "gmv", "refund", "cogs", "coupon", "channel_fee", "shipping",
          "return_logistics", "returned_orders", "marketing_spend", "influencer_fee"]
agg = defaultdict(lambda: dict.fromkeys(FIELDS, 0))
missing_cost = 0

for o in read("marketing/mkt_orders_ms.csv"):
    camp = campaigns.get(o["campaign_id"])
    if camp is None:
        continue
    a = agg[camp["influencer_id"]]
    c = cost.get((o["sku_id"], o["channel_id"]))
    if c is None:
        missing_cost += 1
        continue
    gmv = int(o["gmv_krw"])
    a["orders"] += 1
    a["gmv"] += gmv
    a["coupon"] += int(o["coupon_discount_krw"])
    a["cogs"] += int(c["product_cost_krw"])                      # A1
    a["shipping"] += int(c["shipping_cost_krw"])                 # A1
    a["channel_fee"] += gmv * float(c["channel_fee_pct"]) / 100  # A2
    if o["order_id"] in refunds:
        a["refund"] += refunds[o["order_id"]]
        a["return_logistics"] += int(c["return_logistics_cost_krw"])  # A3
        a["returned_orders"] += 1

for s in read("marketing/mkt_ad_spend_ms.csv"):
    a = agg[campaigns[s["campaign_id"]]["influencer_id"]]
    a["marketing_spend"] += int(s["ad_cost_krw"])
    a["influencer_fee"] += 0 if s["influencer_fee_krw"] == "NONE" else int(s["influencer_fee_krw"])

rows = []
for inf_id, a in agg.items():
    net_rev = a["gmv"] - a["refund"]
    before_mkt = (net_rev - a["cogs"] - a["channel_fee"] - a["shipping"] - a["return_logistics"])
    cp = before_mkt - a["coupon"] - a["marketing_spend"]
    cp_no_coupon = before_mkt - a["marketing_spend"]  # A4 민감도
    rows.append({
        "influencer_id": inf_id,
        "name": influencers[inf_id]["influencer_name"],
        "tier": influencers[inf_id]["tier"],
        "country": influencers[inf_id]["primary_country"],
        "fee_type": influencers[inf_id]["fee_type"],
        **{k: round(v) for k, v in a.items()},
        "net_revenue": net_rev,
        "contribution_profit": round(cp),
        "contribution_profit_no_coupon": round(cp_no_coupon),
        "nominal_roas": a["gmv"] / a["marketing_spend"],
        "real_roas": cp / a["marketing_spend"],
        "real_roas_no_coupon": cp_no_coupon / a["marketing_spend"],
        "return_rate": a["returned_orders"] / a["orders"],
    })

total_spend = sum(r["marketing_spend"] for r in rows)
total_gmv = sum(r["gmv"] for r in rows)
for r in rows:
    r["spend_share"] = r["marketing_spend"] / total_spend
    r["gmv_share"] = r["gmv"] / total_gmv


def rank(key):
    for i, r in enumerate(sorted(rows, key=lambda r: r[key], reverse=True), 1):
        r["rank_" + key] = i


for k in ["spend_share", "gmv", "contribution_profit", "real_roas", "real_roas_no_coupon"]:
    rank(k)

rows.sort(key=lambda r: r["rank_spend_share"])
os.makedirs(OUT, exist_ok=True)
out_path = os.path.join(OUT, "w02_influencer_contribution.csv")
with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), delimiter="|")
    w.writeheader()
    for r in rows:
        w.writerow({k: (f"{v:.4f}" if isinstance(v, float) else v) for k, v in r.items()})

print(f"원가 매칭 실패 주문: {missing_cost}")
print(f"{'인플루언서':<14}{'집행비중':>7}{'순위':>4} | {'GMV순위':>6} | {'공헌이익':>14}{'순위':>4} | "
      f"{'실질ROAS':>8}{'순위':>4} | {'쿠폰미차감ROAS':>10}{'순위':>4} | {'반품률':>6}")
for r in rows:
    print(f"{r['influencer_id']+' '+r['name']:<14}{r['spend_share']*100:6.1f}%{r['rank_spend_share']:>4} | "
          f"{r['rank_gmv']:>6} | {r['contribution_profit']:>14,}{r['rank_contribution_profit']:>4} | "
          f"{r['real_roas']:>8.2f}{r['rank_real_roas']:>4} | {r['real_roas_no_coupon']:>10.2f}"
          f"{r['rank_real_roas_no_coupon']:>4} | {r['return_rate']*100:5.1f}%")
print(f"\n저장: {out_path}")
