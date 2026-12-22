# v5.5.0 三車隊多租戶部署說明（OTZ / NTR / SYD）

同一程式、同一派單群組、司機池共用；三個官方 LINE 各自入口、品牌與報價參數。
OTZ 既有設定不需更動即可先部署，NTR/SYD 設定好金鑰後才會啟用（未設定回 503，不影響 OTZ）。

## 1. Railway 新增環境變數（值由使用者自行貼上，不要貼在聊天室）

| 變數 | 說明 |
|---|---|
| `LINE_CHANNEL_SECRET_NTR` | NTR Messaging API channel secret |
| `LINE_CHANNEL_ACCESS_TOKEN_NTR` | NTR channel access token（long-lived） |
| `LINE_CHANNEL_SECRET_SYD` | SYD Messaging API channel secret |
| `LINE_CHANNEL_ACCESS_TOKEN_SYD` | SYD channel access token（long-lived） |

OTZ 沿用既有 `LINE_CHANNEL_SECRET` / `LINE_CHANNEL_ACCESS_TOKEN`
（也支援新命名 `LINE_CHANNEL_SECRET_OTZ` / `LINE_CHANNEL_ACCESS_TOKEN_OTZ`，二選一即可）。

設定後查 `GET /health`，`fleets.ntr.configured` / `fleets.syd.configured` 應為 `true`
（只顯示有無設定，不顯示金鑰值）。後台 `GET /api/admin/line/dispatch-status` 也會回傳三車隊狀態。

## 2. LINE 後台 webhook URL

在 NTR、SYD 各自的 LINE Official Account Manager / LINE Developers 後台，
Messaging API 設定填入（網域以 Railway 公開網域為準）：

- NTR：`https://otz-line-bot-production.up.railway.app/webhook/ntr`
- SYD：`https://otz-line-bot-production.up.railway.app/webhook/syd`
- OTZ：維持既有 `https://otz-line-bot-production.up.railway.app/webhook`
  （也支援 `/webhook/otz`，不用改）

並開啟「Use webhook」。LINE 內建 AI 聊天機器人（beta）三邊都保持關閉，避免重複回覆；
回應模式維持「手動聊天＋自動回應訊息」。

## 3. 資料庫 migration（Supabase SQL Editor 執行一次）

執行 `database/upgrade_v5_5_fleet.sql`：orders / messages 新增 `fleet` 欄位（舊資料預設 otz）與索引。
未執行前程式會自動退回相容寫法（來源記在 ride_details / messages.meta），不會擋訂單；
執行後自動寫入欄位。建議部署後盡快執行，方便後台依車隊篩選。

## 4. 每車隊報價參數（使用者提供 NTR/SYD 規則後設定）

未設定前 NTR/SYD 沿用 OTZ 現行規則（起跳60/每公里20/每分鐘2/低消100/
七人座+350/休旅+100/五人以上+100/東港深夜00–06單趟150）。

設定方式擇一（settings 表優先於環境變數）：

**A. settings 表**（後台設定或 SQL）：key = `fleet_fares`，value 為 JSON，例如：

```json
{
  "ntr": { "base_fare": 70, "per_km": 22, "per_minute": 2, "min_fare": 120,
           "seven_seater_surcharge": 400, "suv_surcharge": 100,
           "extra_passengers_surcharge": 100,
           "donggang_night_fare": 150, "donggang_night_fare_enabled": true },
  "syd": { "base_fare": 60, "per_km": 20, "per_minute": 2, "min_fare": 100,
           "donggang_night_fare_enabled": false }
}
```

也可分開用 key `fare_ntr` / `fare_syd` / `fare_otz`（value 為該車隊參數 JSON）。

**B. Railway 環境變數**：`FARE_NTR_BASE_FARE`、`FARE_NTR_PER_KM`、`FARE_NTR_PER_MINUTE`、
`FARE_NTR_MIN_FARE`、`FARE_NTR_SEVEN_SEATER_SURCHARGE`、`FARE_NTR_SUV_SURCHARGE`、
`FARE_NTR_EXTRA_PASSENGERS_SURCHARGE`、`FARE_NTR_DONGGANG_NIGHT_FARE`、
`FARE_NTR_DONGGANG_NIGHT_FARE_ENABLED`（SYD 同理換前綴）。

可設定參數：`base_fare`、`per_km`、`per_minute`、`min_fare`、`night_surcharge`、
`default_toll`、`seven_seater_surcharge`、`suv_surcharge`、
`extra_passengers_surcharge`、`donggang_night_fare`、`donggang_night_fare_enabled`。

## 5. 行為說明

- 客人從哪個官方 LINE 進來，就用該車隊品牌與報價回覆；訂單標記來源車隊，
  派單群組訊息第一段標示「來源車隊:NTR/SYD/OTZ」，計費參數行依該車隊設定。
- 同一個客人加三個車隊，pending 狀態、真人接手、黑名單、AI 對話上下文互不干擾。
- 司機接單/抵達/完成通知用客人所屬車隊的官方帳號推播。
- 每日檢討接口回傳 `fleet` 欄位，去識別化方式不變。
