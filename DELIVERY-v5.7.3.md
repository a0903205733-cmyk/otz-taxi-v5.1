# DELIVERY v5.7.3 — 司機池全車隊共用（跨車隊不擋單）

由 `build-v5.7.2` 複製為 `build-v5.7.3` 修改，**未部署、未 push**，
舊版未動。**無 DB migration**：司機歸屬仍存 settings
`driver_fleets_v572`、每車隊回金仍存 `fleet_rebate`（同 v5.7.2）。

## 規則（本版定案）

- **司機池三車隊共用**：任何車隊訂單可派給任何上線司機，
  跨車隊接單不再擋（`FLEET_MISMATCH` 已全數移除）。
- **單人遞補派單不變**：一張單同時只派最近一人、拒絕/15 秒逾時
  遞補下一位、已拒/逾時不重派；20 分鐘車程、餘額不足不派不變。
- **費率/低消/回金依訂單所屬車隊計算**（不看司機歸屬）：

  | 訂單車隊 | 司機派單費率 | 低消 | 回金（應收套低消後） | 應收 970 扣 |
  |---|---|---|---|---|
  | SYD | 50/20/2 | 150 | 百位數×10+40 | 130 |
  | NTR | 50/20/2 | 120 | 百位數×10+50 | 140 |
  | OTZ | 60/20/2 | 100 | 百位數×10 | 90 |

  （OTZ 專用群組 group_rate 50/20/2、客人跳錶起跳 SYD 90/NTR 100
  維持既有，未改。）
- **司機歸屬車隊保留顯示/統計用**（註冊選車隊、後台改車隊、
  後台篩選/各車隊統計不變），不限制接單；改歸屬不再釋放目前派單。
- **預約專區全車隊可接**。

## 移除的隔離點

1. 單人遞補候選排序（`src/v570.js rankDispatchCandidates`）：
   不再以司機歸屬過濾，跨車隊最近者照派；餘額門檻依訂單車隊。
2. 預約專區 `GET /api/driver/reservations`：全車隊可見/可接。
3. 司機訂單列表 `GET /api/driver/orders`：待接單全車隊
   （實際只顯示目前單人遞補派給我的，已接自己訂單永遠顯示）。
4. SSE 推播資格（`driverCanReceiveOrder`）：跨車隊照推播。
5. App 接單 `POST /api/driver/orders/:id/claim`：跨車隊不回 403；
   回應新增 `cross_fleet, shared_pool:true`。
6. 後台人工派單 `POST /api/admin/orders/:id/assign`：跨車隊不回
   409、不需 `force`（餘額不足 force 規則不變）；回應/audit 新增
   `cross_fleet`，`fleet_override` 固定 `false`（相容舊欄位）。
7. 後台 UI 派單選單：列全部啟用司機（原只列同車隊）。

## API 契約變化

- `GET /api/driver/orders?fleet=` / `GET /api/driver/reservations?fleet=`：
  `?fleet=` 改為**純顯示篩選**——未給/`all` 回全部三車隊，
  指定 `otz|syd|ntr` 只看該車隊，不合法 400 `INVALID_FLEET`。
  注意：舊 App 若帶 `?fleet=<自己車隊>` 只會看到該車隊訂單
  （顯示篩選），不帶或帶 `all` 才看全部；接單資格不受影響。
- 列表/預約餘額過濾改為**逐單依訂單車隊**規則
  （原 v5.7.2 用司機歸屬車隊規則，共用池下會誤判，已修正）。
- 登入/`GET /api/driver/me`/`GET /api/driver/wallet` 新增
  `shared_pool:true`、`rebate_scope:"order_fleet"`；
  `/me` 的 `can_view_fleets` 改為 `["otz","syd","ntr"]` 並新增
  `can_take_fleets:["otz","syd","ntr"]`（登入亦有 `can_take_fleets`）。
  既有 `fleet/fleet_brand/rebate_multiplier/rebate_fixed_add/min_fare`
  保留，為歸屬車隊顯示值；實際結算依訂單車隊，完整規則見
  `fleet_rebate`。錢包 `rebate_rule` 文案已改為依訂單車隊說明。
- 訂單物件 `fleet/fleet_brand/dispatch/meter` 既有即依訂單車隊，
  不變。完成扣回金（司機/後台）既有即依訂單車隊，不變。
- 版號 5.7.3：`package.json`、`package-lock.json`、後台
  title/header、server `/`、`/health` version、啟動 log。

## 上線前必知

- 既有司機預設 OTZ 不再是問題：未改歸屬的 SYD/NTR 司機也收得到
  全部訂單；歸屬只影響顯示/統計，仍建議後台補正確歸屬。
- 餘額門檻依訂單車隊：接 SYD/NTR 單需餘額足扣該車隊回金
  （例應收 970：SYD ≥130、NTR ≥140），不足者自動跳過不派。

## 測試

`npm test`：**618 pass / 0 fail**。

- `test/v572-fleet-select.test.js`：原跨車隊擋單測試改為共用池
  允許（SYD 單依距離派 OTZ/NTR/SYD、OTZ 舊單跨車隊照派、
  餘額依訂單車隊、server 無 `FLEET_MISMATCH`）。
- 新增 `test/v573-shared-pool.test.js`（9 項）：版號、三車隊訂單
  派最近上線司機、無歸屬司機接 SYD/NTR、單人遞補 15 秒/已拒
  不重派、離線/停用/無定位/餘額不足仍不派、餘額門檻依訂單車隊
  （90/130/140）、費率/低消/回金定案值、歸屬保留但不限制、
  server/後台 UI 靜態契約。
- 其餘舊測試僅同步版號斷言 5.7.2 → 5.7.3。
