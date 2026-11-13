'use strict';
// 원본·도출 데이터 읽기 (data/README.md 참고)
const path = require('path');
const { readCsv } = require('./util');

function loadBase(root = path.join(__dirname, '..', 'data')) {
  const agencies = readCsv(path.join(root, 'source', 'm_agency_cv.csv')).map((a) => ({
    id: a.agency_id,
    name: a.agency_name,
    representative_name: a.representative_name,
    business_reg_no: a.business_reg_no,
    address: a.address,
    bank_account_no: a.bank_account_no,
    rebate_eligible: a.rebate_eligible === 'True',
    registered_date: a.registered_date,
  }));
  const rebates = readCsv(path.join(root, 'source', 'sales_rebate_payment_cv.csv')).map((r) => ({
    id: r.rebate_id,
    agency: r.agency_id,
    period: r.period_ym,
    sales: Number(r.sales_performance_krw),
    amount: Number(r.rebate_amount_krw),
    status: r.approval_status,
    approver: r.approver,
    payment_date: r.payment_date,
  }));
  const deposits = readCsv(path.join(root, 'source', 'fin_collection_history_cv.csv')).map((d) => ({
    id: d.deposit_id, agency: d.agency_id, date: d.deposit_date, amount: Number(d.amount_krw), account: d.bank_account_no, ar: d.matched_ar_id,
  }));
  const income = readCsv(path.join(root, 'source', 'fin_income_statement_cv.csv')).map((r) => ({
    period: r.period_ym, product: r.product_id, gpm: Number(r.gpm_pct) / 100,
  }));
  const orders = readCsv(path.join(root, 'derived', 'agency_orders_cv.csv')).map((o) => ({
    id: o.order_id, date: o.order_date, agency: o.agency_id, product: o.product_id, amount: Number(o.order_amount_krw), team: o.sales_team,
  }));
  return { agencies, rebates, deposits, income, orders };
}

module.exports = { loadBase };
