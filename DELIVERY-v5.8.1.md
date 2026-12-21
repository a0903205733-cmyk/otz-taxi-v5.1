# OTZ v5.8.1 接單群組 AI 補位判定

- 規則先行：上下車齊全且像地址（高信心）直接派單，不呼叫 AI。
- 規則抓不到上下車或信心低（缺下車、地址太短/不像地址）才呼叫既有 Gemini（`src/intake-ai.js`，6 秒逾時）。
- AI 結構化 JSON 嚴格 schema：多餘欄位/型別錯誤作廢；地址、加價、付款、代碼必須能在原文找到，編造整筆作廢；AI 不輸出車資。
- AI 結果地址必須地圖驗證（validateLocation）通過才派單；驗不過不派，通知後台即時處置（monitor_alert）＋ audit `intake.parse_failed`。
- AI 逾時/無 key：規則有上車地點降級照規則派；完全抓不到通知後台不派。
- 判定來源記錄：AI 單 ride_details 備註「判定來源：AI補位」，規則單 source=rule，供每日檢討學習。
- 測試：新增 `test/v581-intake-ai.test.js`（mock AI 6 項），全套 776/776。
- 未部署，等 parent push。無 DB migration，沿用 GEMINI_API_KEY。
