# 司機月費開通狀態（後端＋後台，本機未部署）

使用者定案：**無金額**，後台依帳號控制開通狀態；一次一個月，
依開通時間起算，未續繳自動鎖定。

## 規則

- **開通**：自開通當下時間起算一個月到期（台北牆鐘時間；
  1/31 開通 → 2/28 到期，閏年 2/29）。
- **續繳未到期**：自原到期時間順延一個月（不吃掉剩餘天數）。
- **續繳已到期／未開通後重新開通**：自當下時間起算一個月。
- **未開通**（後台設為未開通）或**到期未續繳**：自動鎖定——
  禁止登入、已登入者下次 API 驗證被踢出、強制下線、釋放
  派單、不派單（單人遞補候選/推播/後台人工派單皆擋）。
- **未設定**（從未設定過的司機）：不鎖定。功能上線後由後台
  逐一開通才開始計算，避免一上線全員被鎖；後台「未設定」
  清單提醒處理。新註冊司機同樣是未設定。
- **手動到期日**：後台可指定日期（該日 23:59 台北到期）；
  **清除設定**：回未設定（不鎖定）。

## 預設值（settings `monthly_fee_config`，後台可改）

| 欄位 | 預設 | 說明 |
|---|---|---|
| `enabled` | `true` | 總開關；關閉＝全員解除鎖定，紀錄保留 |
| `period_months` | `1` | 一次一個月（後台 UI 不開放改，API 可改 1–12） |
| `grace_days` | `0` | 到期寬限天數；0＝到期立即鎖定 |
| `remind_days_before` | `7` | 提前幾天列入即將到期提醒 |

儲存：settings JSON（免 DB migration）——紀錄
`driver_monthly_fees`（以司機 id 為鍵）、設定
`monthly_fee_config`。寫入走 settings 鎖序列化；讀取 30 秒
快取，後台寫入同程序立即生效。settings 讀取失敗且無快取時
退回預設（未設定不鎖，fail-open，避免 DB 異常全員鎖死）。

## 後台 API（皆需 `x-admin-token`）

- `GET /api/admin/monthly-fee?fleet=otz|syd|ntr|all`
  設定＋統計＋`locked_drivers`／`expiring_drivers`／
  `unset_drivers`／全部 `drivers`（含暱稱/帳號/車隊/狀態/
  到期時間/剩餘天數）。
- `GET /api/admin/monthly-fee/lookup?username=帳號`
  認帳號查暱稱/車隊/車牌/月費狀態。
- `POST /api/admin/monthly-fee/set-by-account`
  `{username, confirm_username, expected_driver_id, action,
  paid_until_date?, note?}`；action =
  `activate`／`deactivate`／`set_due`／`clear`。
  確認欄位不一致拒絕，防改錯人。
- `POST /api/admin/drivers/:id/monthly-fee` 清單快速開通/鎖定。
- `PUT /api/admin/monthly-fee/config`
  `{enabled?, period_months?, grace_days?, remind_days_before?}`。

後台頁「🗓️ 月費管理」區塊：認帳號控制、設定、已鎖定/逾期、
即將到期、未設定、全部狀態清單與快速開通/鎖定按鈕；司機
狀態卡顯示月費狀態。監控掃描（30 秒）檢查到期：即將到期/
已逾期進即時處置事件（`monthly_fee_expiring`／
`monthly_fee_expired`，同司機同到期時間 24 小時節流），
鎖定中仍在線者強制下線。狀態變更另有 `monthly_fee_updated`
事件與 audit log（`monthly_fee.*`）。

## 司機 App 契約（app 端需配合改版）

- 登入被鎖：`POST /api/driver/login` 回 **403**
  `{code:"MONTHLY_FEE_UNPAID", error:"月費未開通，請聯絡車隊開通後再登入", monthly_fee:{...}}`。
  密碼正確後才檢查（不枚舉帳號）。
- 已登入被鎖：任一司機 API（`driverJwtAuth`）回同上 403。
  App 收到 `code=MONTHLY_FEE_UNPAID` 應清除 token、顯示
  「月費未開通，請聯絡車隊」畫面並停止定位/接單。
- 登入成功與 `GET /api/driver/me` 附 `monthly_fee`：
  `{status, locked, paid_until, days_left, activated_at, ...}`；
  `status=expiring_soon|grace` 時 App 顯示到期提醒。
  status 值：`unset`（未設定）／`active`（已開通）／
  `expiring_soon`（即將到期）／`grace`（寬限期）／
  `expired`（逾期鎖定）／`inactive`（未開通鎖定）／
  `disabled`（功能停用）。
- SSE 事件：`monthly_fee_locked`（被鎖定，立即顯示聯絡車隊
  並登出）、`monthly_fee_updated`（狀態變更，附最新
  `monthly_fee`）。後端鎖定不等 App 配合也已擋登入/驗證/
  派單；App 未改版時司機看到的是一般錯誤訊息（error 欄位
  已是中文說明），改版後依 code 顯示專屬畫面。

## 上線注意（部署時）

1. 部署後先到後台月費管理逐一開通現有司機（未設定不鎖，
   不會有人被誤鎖；開通後一個月到期開始計算）。
2. 之後每月續繳在後台按「續繳順延一個月」即可；忘記續繳的
   司機會在到期後自動鎖定並出現在已鎖定清單＋即時處置。
3. 緊急狀況可關閉月費設定總開關全員解鎖。
