# OTZ v5.4 AI 客服層交付說明

版本：5.3.6 → 5.4.0。包含改造第 1 步（對話紀錄表）、第 2 步（AI 客服層），並一併納入先前跳過的安全修復與東港 150 時段修正。既有叫車、報價、確認 1/2、人工接手、派單流程不變。

## 改了哪些檔案

| 檔案 | 內容 |
|---|---|
| `database/upgrade_v5_4_messages.sql`（新增） | 建立 messages 對話紀錄表，開 RLS、不建公開 policy |
| `src/ai-knowledge.js`（新增） | AI 知識庫提示詞（2026-12-20 確認定版），日後學習更新只改這支 |
| `src/ai.js`（新增） | Gemini REST 呼叫（無新依賴）、8 秒逾時、結構化 JSON 解析、程式層把關（不編報價、來回/包車/客訴等強制轉真人、不保證有車） |
| `src/server.js` | 來訊與所有回覆/推播集中記錄到 messages；AI 只接個人聊天且規則無法處理的訊息；escalate 觸發既有人工接手；東港 150 加時段判斷；移除寫死的預設管理員權杖 |
| `src/db.js` | 新增 logMessage()（失敗只記 log，不影響回覆）、listRecentMessages()（AI 上下文） |
| `src/fare.js` | 低消 100 實作；新增 isDonggangNightFareTime()（台北 00:00–06:00） |
| `test/ai.test.js`（新增） | AI 解析/escalate/無金鑰/逾時、東港時段、低消測試（mock fetch，不打真 API） |
| `test/ride-validation.test.js` | 測試 harness 補新函式 stub（僅測試，不影響正式運作） |
| `package.json` | 版本 5.4.0，test 指令加入 ai.test.js |

測試：165 個全過（既有 157 + 新增 8）。

## 使用者上傳步驟（順序重要）

1. **Supabase 先建表**：SQL Editor 貼上 `database/upgrade_v5_4_messages.sql` 內容執行。沒先建表程式也不會壞（記錄失敗只寫 log），但對話不會被記錄。
2. **Railway 設環境變數**（Variables）：
   - `ADMIN_TOKEN`：⚠️ 必設。舊版寫死的預設管理員權杖已被移除，沒設 ADMIN_TOKEN 後台將無法登入。設一串自己想的長密碼（20 字元以上），之後後台用這組登入。
   - `GEMINI_API_KEY`：Google AI Studio 申請的金鑰，自己貼進 Railway，不要貼到聊天室或 GitHub。建議同時在 Google 後台設每月支出上限。
   - `GEMINI_MODEL`：可不設，預設 gemini-3.1-flash-lite。
   - 另確認 `NIGHT_SURCHARGE` 與 settings 的 night_surcharge 為 0（東港以外無夜間加成）。
3. **GitHub 上傳覆蓋**：把 ZIP 解壓後依目錄結構上傳覆蓋同名檔案（src/、database/、test/、package.json），Commit 後 Railway 自動部署。
4. **驗證**：部署完成後開管理後台用新 ADMIN_TOKEN 登入；用個人 LINE 傳一句規則處理不了的話（例如「可以 LINE Pay 嗎」）看 AI 是否回覆；Supabase Table Editor 看 messages 表有無新紀錄。

## 如何停用 AI

拿掉 Railway 的 `GEMINI_API_KEY`（或設空值）重新部署，AI 層自動停用，回到純規則回覆；對話紀錄照常運作。AI 呼叫失敗或逾時也會自動退回原歡迎訊息，客人不會收到錯誤訊息。

## 已知限制

- AI 只接「個人聊天、規則解析不出上車地點」的訊息。客人訊息若被規則誤判成地點，會先走地點驗證/澄清流程，AI 不介入；群組、intake、dispatch、muted（人工接手）、黑名單都不走 AI。
- 「應徵司機」「常見問題」等圖文選單關鍵字仍依原設定忽略，由 LINE 內建回應處理，AI 不接。
- escalate 觸發的人工接手沿用既有機制：3 分鐘無真人回應會自動恢復機器人。真人需留意官方帳號訊息，及時接手。
- 五人以上 +100、指定休旅車 +100、七人座 +350 目前只寫在 AI 知識中說明，派單金額邏輯未改（現行流程無此加價計算），實際加價仍由真人/司機確認。
- 低消 100 已實作於公式：所有公式報價（含無下車地點的預估）最低 100 元；東港凌晨固定 150 不受影響。白天東港鎮內改走公式+低消，不再全天 150。
- 對話狀態（待確認叫車等）仍放記憶體，Railway 重新部署會遺失，此版未處理。
- messages 表會累積客人對話內容（含地址電話），僅後台 secret key 可存取；建議日後定期清理舊紀錄。
