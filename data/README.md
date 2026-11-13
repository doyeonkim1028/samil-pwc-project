# 앱 데이터 출처

앱은 아래 파일만 읽어요. 원본(`01_참가자_배포용/`)은 git에서 빠져 있어서, 배포 이미지에 넣으려고 **그대로 복사**했어요. 내용은 바꾸지 않았어요.

| 파일 | 성격 | 출처 | 비고 |
|---|---|---|---|
| `source/m_agency_cv.csv` | [원본] 복사 | `04_원본데이터/01_corevia/master/m_agency_cv.csv` | 대리점 50곳 |
| `source/sales_rebate_payment_cv.csv` | [원본] 복사 | `04_원본데이터/01_corevia/sales/sales_rebate_payment_cv.csv` | 장려금 240건, 2026-01~06 |
| `source/fin_collection_history_cv.csv` | [원본] 복사 | `04_원본데이터/01_corevia/financials/fin_collection_history_cv.csv` | 회수(입금) 32건 |
| `source/fin_income_statement_cv.csv` | [원본] 복사 | `04_원본데이터/01_corevia/financials/fin_income_statement_cv.csv` | 제품별 월 손익 |
| `derived/agency_orders_cv.csv` | [도출] 행 필터 | `04_원본데이터/01_corevia/sales/sales_orders_cv.csv` 중 `agency_id`≠`NONE` 행 | 601건, 열·값 그대로(원본 `order_id`로 추적) |

- 형식: UTF-8, 파이프(`|`) 구분, 금액 KRW 정수(VAT 제외), `NONE` = 해당 없음
- 앱 실행 중 생기는 사건 기록은 `runtime/events.json`(git 제외)에 저장돼요
- 모의 입력(대리점 회신·은행 회신·과거 이력 회신 등)은 `src/mocks.js`에 있고, 화면과 기록에 `[모의]`로 표시돼요
