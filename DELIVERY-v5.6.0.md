# OTZ V5.6.0 全功能回歸修復

版號 5.6.0（package.json / package-lock.json / health / 啟動訊息）。
未部署，由 parent push。經營規則未自行變更。

## 客人端
- B1 報價卡 confirm/cancel 加歸屬檢查（customer_line_id 原始與車隊前綴
  格式皆可、fleet 須一致）與狀態檢查（僅 awaiting_customer），
  非本人/非允許狀態回「這筆訂單已處理」；cancel 與拒絕皆寫 audit。
- B2 文字取消意圖（取消叫車/我要取消/取消訂單/先不用了/不用車了等）：
  查客人最新 active 單取消、通知派單群、回單號；查不到轉真人並回
  已通知。待確認狀態視同回 2，尋車提示狀態視同回 2。
- B3 LINE location handler：座標走 validateCoordinates，比照 Maps
  連結設上車點問下車；靜音期間歸類 ride。
- B4/B9 AI 護欄：全形 NFKC、金額擴 NT$/$/中文數字/無單位車資語境，
  派車宣稱補在路上/快到了/訂好/派車中/尋車中/派得到；
  allowlist 僅本車隊參數（東港深夜金額僅 OTZ）。
- B5 黑名單下沉 createLineRideOrder 與 postback confirm。
- B6 ignored_keywords 移到 handleText 開頭；「試算車資」維持引導
  （預設清單移除、設定含它也例外；1/2 與取消意圖不被忽略）。

## 派單端
- D1 防偽造：字面 \n 先轉空白再切行、去除 {}、偽造 regex 補
  @All/百回+30/全形偵測；上下車/時間欄位同樣清理；客人文字不得
  偽造「百回+30」/「測試單」系統標記。
- D2 專用群組格式加預約時間行與人數行。
- D3 測試派單僅限派單/Intake 群組或 TEST_DISPATCH_USER_IDS 白名單
  （逗號分隔；未設定時私訊不可）；建單 ride_details 標「測試單」。
- D4 派單推送失敗不假裝成功：客人/Intake/postback/rebook 明確失敗
  提示，部分成功標示並記錄（audit 含 deliveries）。
- D5 接單解析只接受最後一行或含斜線行、不跨行拼湊；分鐘 1–60；
  序號 7 位以上；顏色補粉/米；全形數字/斜線可解析。
- D6 接單限派單群+Intake 群；結案限 pending（awaiting 不可接，
  DB UPDATE 條件同步）；Intake 接單格式無單號提示補單號不建單。
- D7 尋車提示預約單排到上車前 30 分鐘內啟動；回 2 取消通知派單群；
  Intake 單不排尋車提示。
- D8 5 分鐘防護下沉 createLineRideOrder + postback 確認共用
  （Intake 豁免，代叫可連續建單）；建單成功即記錄（推送失敗也算）。
- D9 擷取轉發白名單改 CAPTURE_USER_IDS（userId，逗號分隔）；
  未設定時維持暱稱比對避免突然停用，但 log 警告提醒設定。
- D10 getMainBotId 改 getFleetChannelConfig("otz").accessToken；
  bot info 失敗降級回空字串，客人流程不擋（Intake 暫停）。

## 後台/司機/系統
- A1 刪除根目錄舊 server.js（硬編碼預設 token 死碼）。
- A2 API 回應 strip password_hash（admin drivers list/toggle/vehicle、
  driver status、SSE payload 遞迴過濾）。
- A3 driverJwtAuth 與 SSE driver token 查 DB is_active，停用即失效。
- A4 司機自助註冊預設 is_active=false 待審核（status offline）；
  車牌已存在拒絕註冊（409）。
- A5 司機頁導航/接單按鈕改 data-attribute + 事件委派，修 XSS。
- A6 rebook 複製 fleet/ride_details 並發派單推播，失敗回
  dispatch_failed/partial_dispatch。
- A7 後台護欄：action 狀態白名單、fare/assign finalFare/payment
  金額 >0 整數、payment 冪等（已收款回既有收據）且限已完成訂單、
  settings 數值/型別驗證（全部通過才寫入）。
- A10 無座標訂單/司機 ETA 先判 null。
- 低優先：quoteFlex 傳 settings、postback 未知 action 回引導、
  待確認 TTL 過期提示、vehicle/driver toggle 404、
  audit 補 resume-all/dispatch-test/main-push-test/toggle。

## 新環境變數（選填）
- TEST_DISPATCH_USER_IDS：可私訊觸發測試派單的 LINE userId，逗號分隔。
- CAPTURE_USER_IDS：擷取轉發白名單 LINE userId，逗號分隔；
  設定後取代暱稱比對，未設定維持暱稱並 log 警告。

## 驗證
- npm test：343 測試全過（原 317 + v560 回歸 26）。
- node --check：src/*.js 全過。
