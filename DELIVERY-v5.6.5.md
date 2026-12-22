# v5.6.5 交付說明（未部署，待 parent push）

## 問題
後台客戶管理看不出誰是誰（只有手動編輯的姓名/電話），無法辨識特定客人來設真人專屬/暫停機器人。

## 修法
1. 新增 `src/customer-identity.js`：LINE 顯示名稱以客人所屬車隊（OTZ/SYD/NTR）的 access token 呼叫 `GET https://api.line.me/v2/bot/profile/{userId}` 取得（`ntr:`/`syd:` 前綴先剝除）。customers 表無 display_name 欄位，快取存記憶體 + settings `customer_display_names`（成功 24 小時、失敗負快取 10 分鐘、上限 1000 筆修剪）；日後若 customers 加 display_name 欄位會優先用該欄位不打 API。並發上限 5、單筆逾時 2 秒、整體 deadline 3 秒、單次前景最多抓 50 位（依最近訊息排序優先），超過/未抓完回「名稱載入中…」並背景補抓；抓取失敗（含無 token、非好友）顯示「名稱取得失敗」不擋列表。
2. 客戶卡顯示：LINE 顯示名稱（與備註姓名不同時另列）、車隊品牌（OTZ/SYD/NTR 車隊）、LINE ID 末 4 碼、電話/類型、真人專屬狀態、機器人暫停（含到期時間）、最近訊息內容+時間、最近訂單編號/上下車地點+時間（取最近 500 筆訂單內該客人最新一筆，依車隊+原始 ID 對應）。依最近訊息時間排序最新在上，無訊息者依更新/建立時間排後；加搜尋框可搜顯示名稱/最近訊息關鍵字（前端過濾，後端 `GET /api/admin/customers?q=` 亦支援）。
3. 個資最小化：`GET /api/admin/customers` 不回完整 `line_user_id`，只回 `line_user_id_masked`（…末4碼）；`PUT /api/admin/customers/:id` 回應同樣遮罩；後台訂單列表/改車資/再次叫車回應的 `customer_line_id` 改為遮罩版；settings 回應不再回內部名單/顯示名稱快取（內含完整 ID）。真人專屬/暫停 API 仍以 customer id 操作，不受影響。
4. 版號 5.6.5（package.json/package-lock、root/health/listen 字串、相關版號斷言測試同步）。

## 使用者操作
後台登入 → 客戶管理 → 用顯示名稱/最近訊息/搜尋框找到客人 → 按「暫停機器人2小時」或「設為真人專屬」。名稱顯示「名稱載入中…」時重新整理一次即可（背景補抓完成後命中快取）；「名稱取得失敗」多為客人未加好友/已封鎖或該車隊 token 未設定，仍可用最近訊息與訂單辨識。

## 測試
新增 test/v565-customer-identity.test.js 11 項（快取第二次不打 API、settings 種子、三車隊 token/前綴剝除、失敗不擋列表+負快取、逾時/deadline/並發/背景補抓、排序、搜尋、ID 遮罩、最近訂單、UI/接線）；npm test 443/443 全過；node --check src 全部通過。無 DB migration（settings key customer_display_names 自動建立）。
