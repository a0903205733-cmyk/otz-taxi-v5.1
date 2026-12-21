# DELIVERY v5.7.0 — 後端大改版（跳錶/抵達/路線圖/催客/聊天/儲值回金/後台事件/單人遞補派單）

未部署、未 push，由 parent 處理。無 DB migration：錢包/訂單附加狀態/派單狀態存
settings JSON（`driver_wallets_v570` / `order_extras_v570` / `dispatch_offers_v570`，
沿用 driver_miss_state 模式、寫入序列化）；聊天訊息（含照片）與行程軌跡存
`audit_logs.details`（action=`order.chat` / `order.track`，逐訂單查詢）。

## ⚠️ 上線前必做

1. **先幫每位司機儲值加值**：新錢包餘額預設 0，餘額 <=0 或不足扣預估回金者
   不可接單、不派單。未加值就上線 = 全員無法接 App 單（LINE 群組派單不受影響）。
   壓力測試顯示入金 100 只夠約 2–3 單回金（車資 100–1500 時），建議首充 500 起。
2. App 需對齊下方契約：`arrived`/`urge`/`cancel` action、聊天、錢包、
   SSE `order_removed`/`chat_message`/`wallet_updated` 事件、接單 403/409 錯誤碼。

## 單人遞補派單（硬規則）

- 同一訂單同一時間只派給一個司機：啟用＋線上待命＋有定位＋20 分鐘車程內
  （bbox→直線 40km 預篩→ETA 驗證，依直線距離最近優先）＋錢包餘額足夠者。
- 15 秒倒計時：拒絕或逾時 → 立即/掃描（5 秒）遞補下一位最近的；
  已拒絕/逾時/ETA 超距者不再派同一張（tried 記錄）。
- 全部派完無人接 → 訂單回尋車中（pending）、後台 `dispatch_exhausted` 事件、
  擴大通知 LINE 派單群組（同單 10 分鐘內不重複擴大通知）。
  新司機上線/加值/列表刷新會觸發補派（tried 保留，不重派已拒絕者）。
- 只有目前被派司機可接即時單（其他人 claim 回 409 `NOT_OFFERED`）；
  司機訂單列表只顯示派給自己的待接單；離線/載客/自動下線釋放派單遞補。
- 後台訂單卡顯示：派單第幾位、目前派給誰、倒計時秒數（即時跳動）、
  已派完尋車中狀態。`GET /api/admin/orders` 每筆附 `dispatch_offer`。
- 例外：預約單專區（30 分鐘後到期）維持全員可見提前接，不套單人遞補；
  後台人工派單可越過派單狀態（餘額不足需 `force:true`）；LINE 群組接單照舊。

## API 契約（App 對齊）

### 司機訂單 action `POST /api/driver/orders/:id/action`
Body `{action}`，皆限已接單本人；回傳訂單＋`arrived_at/boarded_at/urge_count/
waiting/wallet/chat_unread_count`。

| action | 說明 | 錯誤 |
|---|---|---|
| `start` | 行程開始（冪等） | — |
| `arrived` | 我到了：記抵達時間（冪等），用訂單車隊官方帳號推播客人「車輛已抵達＋車牌/顏色」，客人 id 剝除 `ntr:`/`syd:` 前綴、同單只成功推一次、失敗記錄可重按重試（上限 3 次）不擋流程。回 `arrived_notify_status: sent/failed/skipped_no_customer`、`notification_failed` | — |
| `urge` | 催客：最多 2 次、抵達後 5 分鐘緩衝內拒絕、兩次間隔 ≥2 分鐘；每次通知後台事件；第一次催客後等候費 2 元/分鐘起算 | 409 `NOT_ARRIVED`/`WAITING_BUFFER`（附 `retry_after_seconds`）/`URGE_TOO_SOON`/`URGE_LIMIT`/`ALREADY_BOARDED` |
| `boarded` | 客人上車：跳錶起算＋等候費結算（冪等） | — |
| `complete` | 完成：見下方跳錶結算；回 `meter/waiting/waiting_fee/rebate/wallet/track_saved` | 400 軌跡筆數超限 |
| `cancel` | 等候逾時取消：總等候 >15 分鐘且未上車才可；SYD/NTR 取消費 200、OTZ 0，**只記錄不自動收費**；回 `cancellation_fee` | 409 `WAITING_CANCEL_NOT_ALLOWED` |

### 跳錶結算（complete）
Body 可帶 `meter:{distance_km,duration_min}` 與 `track:[{lat,lng,at,accuracy?}]`
（或 `track:{points:[...]}`，上限 5000 筆上傳、保存抽稀至 2000 點）。
後端重算不信任 App 金額：有軌跡以軌跡累計距離（防漂移/跳點）為準
（`meter.distance_source:"track"`），有上車時間以伺服器分鐘為準
（`duration_source:"server"`）；費率 OTZ 60/20/2 低消100、SYD 90/20/2 低消150、
NTR 100/20/2 低消120，車型加價低消後加、進位十元；
`final_fare = 跳錶金額 + 等候費`。軌跡＋跳錶明細保存 3 天（每日清理刪除），
後台 `GET /api/admin/orders/:id/track` 看路線圖（canvas 簡圖，起訖標記）。

### 等候狀態物件 `waiting`
`{arrived_at, boarded_at, urge_count, urge_max:2, first_urge_at, waited_seconds,
waiting_minutes, waiting_fee, waiting_per_minute:2, free_until, can_urge,
can_cancel_waiting, cancel_available_at}`。等候費不足一分鐘以一分鐘計、上限 120 分鐘。

### 司機訂單列表/預約/摘要欄位
`GET /api/driver/orders`、`GET /api/driver/reservations`、SSE `order_available`
每筆含 `meter{base_fare,per_km,per_minute,min_fare,surcharge}`、`wallet{balance,
low_balance,can_accept}`、`arrived_at/boarded_at/urge_count/waiting/
chat_unread_count`，派單中另含 `offered_at/miss_deadline_at/dispatch_attempt`。
餘額不足者待接單/預約單不顯示（自己的進行中訂單照常）。

### 接單 `POST /api/driver/orders/:id/claim`
- 403 `WALLET_INSUFFICIENT`：餘額 <=0 或不足扣預估回金（附 `wallet/estimated_rebate`）
- 409 `NOT_OFFERED`：即時單目前未派給您
- 既有 409：已被接走/超 20 分鐘車程/已有進行中單等

### 錢包
- `GET /api/driver/wallet` → `{driver_id,balance,low_balance,can_accept,
  rebate_rule,transactions[50]}`；`low_balance` = 餘額 <100，App 應通知司機加值。
- 回金：完成訂單依 `final_fare` 百位數×10 扣（100–199 扣10、200–299 扣20、
  <100 扣0），同單只扣一次；實際車資高於預估時餘額可扣成負數，之後不可接單。
- `POST /api/admin/drivers/:id/wallet/topup` `{amount,note}` 人工加值
  （負數=調整須備註，audit 記錄，SSE `wallet_updated` 推司機）；
  `GET /api/admin/drivers/:id/wallet` 後台看餘額與明細；
  `GET /api/admin/drivers` 附 `wallet_balance/wallet_low_balance/wallet_can_accept`。
- 線上金流未接：加值只能後台人工（現金/匯款後入帳）。

### 聊天（每訂單一串）
- `GET/POST /api/driver/orders/:id/chat`（限指派司機，accepted/completed 可聊）
- `GET/POST /api/admin/orders/:id/chat`
- POST body `{text?, image_base64?, image_mime?}` 或 `{text?, image_data_url?}`；
  文字 ≤1000 字、照片解碼後 ≤1MB、只允許 jpeg/png/webp 且驗 magic bytes。
- GET `?limit=` 預設 50、上限 100，回 `{order_id,order_no,messages:[{id,sender:
  driver|admin,driver_id,text,image:{mime,size,data_base64}|null,created_at}],
  unread_count:0}`（讀取即清該側未讀）。
- 即時：後台收 SSE `admin_event`(chat_message)、司機收 SSE `chat_message`
  （照片只給 mime/size，App 再 GET 取圖）；皆可輪詢 GET。限流 30 則/分鐘。

### 後台即時事件
SSE `admin_event` 事件物件 `{type,at,order_id,order_no,driver_id,driver_name,
title,message,...}`；type：`chat_message/urge/low_balance/arrived/
arrived_notify_failed/order_completed/waiting_cancelled/wallet_topup/
dispatch_exhausted`。輪詢備援 `GET /api/admin/events?since=ISO&limit=`
（記憶體緩衝 200 筆，重啟清空，audit_logs 仍有紀錄）。
後台 UI 事件區可直接回覆聊天、查看訂單、低餘額立即加值。

## 限制

- 線上金流未接（儲值人工加值）；取消費只記錄不自動收費（真人處理）。
- LINE 群組接單無司機帳號對應：不扣回金、不套單人遞補（群組照舊搶單結案）。
- 催客不推播客人（省 LINE 額度）：通知後台＋等候費起算；抵達推播吃 1 則額度。
- 聊天照片存 audit_logs base64（無物件儲存）；軌跡 3 天刪除、聊天不自動刪。
- 派單 ETA 驗證上限最近 10 位候選；無上車座標訂單不派 App（LINE 群組照派）。
- 單 instance 假設：settings 鎖與事件緩衝為程序內機制（Railway 單副本現況）。

## 測試與自我檢查

- `npm test`：583 pass / 0 fail（含新增 `test/v570-backend.test.js` 情境
  S01–S88：跳錶 S01–S08、抵達 S09–S16、催客等候 S17–S28、路線圖 S29–S35、
  聊天照片 S36–S45、儲值回金 S46–S60、後台事件 S61–S66、API 契約 S67–S72、
  單人遞補派單 S73–S88；參數化但每情境真實斷言）。
  基線原 9 fail（版號字串未更新、summary 引用 meter 未防護）已修復。
- `node --check`：src/*.js + scripts/*.mjs 全過。
- 壓力測試 `node scripts/stress-v570.mjs`（本機 mock，不進部署、不碰正式 DB）：
  1000 司機（全台座標、各入金 100）× 10000 單。派單過濾 2.1s
  （bbox 預篩優化前 26.8s，約 11 倍）、吞吐約 4842 單/秒；真實
  filterNearbyPickupOrders 抽樣 10000 組不一致 0；單人遞補模擬派單 4427 次
  （接 2273/拒 1045/逾時 1109）、餘額跳過 31080 次、派完無人接 7727 單
  （主因入金 100 很快耗盡＋隨機座標偏遠）、不變量錯誤 0
  （同時只派一人/遞補順序/不重派）、回金總額 94570 帳目錯誤 0、錯誤率 0。
  瓶頸：全配對距離計算（已 bbox 優化）；正式路徑每單只對候選做 ETA，
  Maps API 額度為實際上限。發現：入金 100 不足支撐多單，建議首充 500+。
- 流程檢查清單：跳錶重算✓ 抵達推播防重複✓ 路線圖保存/3天刪除✓
  催客次數/緩衝/等候費✓ 聊天照片限制✓ 回金/擋接單/低餘額✓ 後台事件✓
  單人遞補/不重派/派完擴大✓ 既有流程不退化（583 全過）✓
