# DELIVERY v5.7.2 — 車隊選擇（司機歸屬／每車隊回金／派單隔離／後台篩選）

未部署、未 push，由 parent 處理。**無必要 DB migration**：
司機歸屬存 settings JSON `driver_fleets_v572`
（`{"<driverId>":"otz"|"syd"|"ntr"}`，權威來源）；每車隊回金存
settings `fleet_rebate`。選用 `database/upgrade_v5_7_2.sql` 可把歸屬
鏡像成 `drivers.fleet` 欄位（程式欄位未建時自動退回，不擋註冊/改車隊；
讀取優先序：settings 對照表 > drivers.fleet > 預設 `otz`）。

## ⚠️ 上線前必知

1. **既有司機全部預設 OTZ**：SYD/NTR 司機需先在後台司機列表改車隊，
   否則收不到 SYD/NTR 訂單（App 派單/預約/接單已隔離）。
2. **回金變貴**：SYD 每單 +40、NTR 每單 +50（見下），餘額門檻同步提高，
   上線前確認司機儲值餘額足夠（例 SYD 應收 970 需餘額 ≥130 才可接）。
3. LINE 派單群組維持三車隊**共用池例外**：群組接單不綁司機帳號、
   不做車隊隔離、不扣儲值回金（無 assigned_driver_id）。

## 定案數值（預設，後台可改回金）

| 車隊 | 司機派單費率 | 客人低消 | 回金（應收套低消後） | 應收 970 扣 |
|---|---|---|---|---|
| OTZ | 既有（一般 60/20/2、專用群組 50/20/2） | 100 | 百位數×10+0 | 90 |
| SYD | 50/20/2 | 150 | 百位數×10+40 | 130 |
| NTR | 50/20/2 | 120 | 百位數×10+50 | 140 |

- 回金設定形狀：`fleet_rebate = {"otz":{"multiplier":10,"fixed_add":0},
  "syd":{"multiplier":10,"fixed_add":40},"ntr":{"multiplier":10,"fixed_add":50}}`
- 司機端完成應收套低消：跳錶已含低消；無跳錶時 final_fare 以低消為下限
  （等候費另加）。後台完成扣回金同樣以 `max(應收, 低消)` 計算，
  `extras.rebate` 記錄 `amount/fare/effective_fare/min_fare/fleet/multiplier/fixed_add`。
- 預估回金（派單/預約/接單餘額檢查）同規則：預估應收先套低消再算。

## 派單隔離

- App 單人遞補派單（20 分鐘/15 秒/餘額規則不變）、預約專區、App 接單、
  SSE 推播資格、司機訂單列表：只限同車隊；跨車隊 claim 回
  403 `FLEET_MISMATCH`（附 `order_fleet/driver_fleet`）。
- 後台人工派單跨車隊回 409 `FLEET_MISMATCH`，明示 `force:true` 才可
  強制（audit 記 `fleet_override`，回應附 `fleet_override`）。
- 已接單（accepted）不受改車隊影響，仍可完成；改車隊會釋放其目前
  跨車隊待接派單並補派，立即生效不需重新登入。

## API 契約（App 對接）

### 註冊 `POST /api/driver/register`
Body 新增選填 `fleet: "otz"|"syd"|"ntr"`（未給預設 `otz`，不合法
400 `INVALID_FLEET`）。回應新增 `fleet, fleet_brand`。自助註冊仍待審核。

### 登入 `POST /api/driver/login`
回應 `driver` 新增 `fleet, fleet_brand, rebate_multiplier,
rebate_fixed_add, min_fare`。JWT payload 新增 `fleet`（僅顯示提示，
授權以伺服器對照表即時判定）。

### Profile `GET /api/driver/me`
新增 `fleet, fleet_brand, rebate_multiplier, rebate_fixed_add, min_fare,
fleet_rebate`（三車隊完整規則）、`can_view_fleets: [自己車隊]`、
`available_fleets: [{id,code,brand,is_own}]`（切換 UI 用）。

### 切換查看車隊 `GET /api/driver/orders?fleet=` / `GET /api/driver/reservations?fleet=`
`fleet` 僅顯示用：後端永遠只回自己車隊訂單；切到別車隊待接/預約
清單為空（已接的自己訂單仍在 orders 顯示）；不合法值 400
`INVALID_FLEET`。訂單物件既有 `fleet/fleet_brand/meter/dispatch`
（費率依訂單車隊）不變。

### 錢包 `GET /api/driver/wallet`
新增 `fleet, fleet_brand, rebate_multiplier, rebate_fixed_add, min_fare,
fleet_rebate`；`rebate_rule` 文案依自己車隊動態產生（含 970 範例）。
明細 `transactions[]` 回金筆新增 `fleet, rebate_multiplier, rebate_fixed_add`。

### 完成訂單回應
`rebate`（金額）不變，新增 `rebate_detail: {fleet, multiplier,
fixed_add, effective_fare, min_fare}`（司機完成與後台完成皆有）。

### 後台 API
- `GET /api/admin/orders?fleet=otz|syd|ntr|all`（未給=全部；不合法 400）：
  每筆新增 `fleet, fleet_brand, assigned_driver_fleet`。
- `GET /api/admin/drivers?fleet=...`：每位新增 `fleet, fleet_brand`。
- `GET /api/admin/fleet-stats?fleet=...`：`{fleet_filter, selected,
  fleets:{otz,syd,ntr}, totals, fleet_rebate, rebate_scope, rebate_note}`；
  每車隊含 `drivers{total,active,available}`、
  `orders{total,pending,accepted,completed,cancelled,awaiting_customer}`、
  `rebate_total, rebate_count, completed_fare_total,
  rebate_multiplier, rebate_fixed_add`。
  回金總額依 order_extras 實際扣款彙總（近 500 筆訂單、完成逾 3 天
  清理後不計，`rebate_note` 揭露）。
- `POST /api/admin/drivers`：body 新增選填 `fleet`（預設 otz）。
- `PUT /api/admin/drivers/:id/fleet` body `{fleet}`（必填）：改歸屬，
  回司機物件含 `fleet/fleet_brand`；找不到 404、不合法 400。
- `GET /api/admin/settings`：永遠附完整 `fleet_rebate`（含預設）。
- `PUT /api/admin/settings`：可帶 `fleet_rebate` 部分更新合併，
  如 `{"fleet_rebate":{"syd":{"fixed_add":60}}}`；multiplier 整數
  0–1000、fixed_add 整數 0–100000，驗證失敗 400 不寫入。
- `GET /api/admin/drivers/:id/wallet`：新增 `fleet, fleet_brand,
  rebate_multiplier, rebate_fixed_add, min_fare`。
- 刪除全部司機時 `driver_fleets_v572` 一併清空。

## 後台 UI

- 重要數字下方車隊篩選（全部/OTZ/SYD/NTR）：同步篩選訂單、已完成、
  司機列表、重要數字（待接/進行中/啟用司機）與回金統計。
- 新增「各車隊回金統計」區塊：各車隊回金總額/筆數/規則/訂單/司機數，
  篩選時只顯示該車隊，全部時另加總計卡。
- 新增司機表單車隊下拉；司機列表顯示車隊下拉可直接改。
- 系統設定新增三車隊回金乘數與固定加額欄位。
- 後台派單選單只列該訂單車隊的啟用司機。

## 測試

`test/v572-fleet-select.test.js`（23 項）：註冊選車隊解析、既有司機
預設 otz、對照表優先序、回金預設定案與 970 範例（90/130/140）、
低消後回金、派單費率 50/20/2、派單車隊隔離、餘額依車隊回金、
篩選與各車隊回金統計、API/UI 契約。舊版號斷言同步 5.7.2；
v570 S58 錢包過濾正則配合新簽名（乘數/加額/低消）更新。
