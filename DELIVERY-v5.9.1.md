# OTZ v5.9.1 客人頁不選車隊＋地點放寬＋中文錯誤

從 build-v5.9.0 複製 build-v5.9.1。未部署，待 parent push。
`npm test` 807/807 全過。無 DB migration。

## 車隊不給客人選
- 客人頁移除車隊下拉選單，預設 OTZ，標題顯示「OTZ車隊叫車」。
- 各車隊專屬連結：`/guest/?fleet=syd`、`/guest/?fleet=ntr`，
  頁面只顯示該車隊品牌、不給切換；無效參數回 OTZ。
  下單/查單清網址時保留 fleet 參數。
- 後端 API：未帶 fleet 預設 otz；帶入值仍驗證，
  亂填回中文「叫車連結不正確，請聯絡客服取得正確連結」。

## 地點驗證放寬（僅客人頁）
- 新增 relaxed 模式（`validateLocation/validateRideLocations` options），
  客人估價/下單使用；LINE 客服維持嚴格驗證。快取分開不互污染。
- 地標：去縣市/鄉鎮前綴與站/碼頭等尾字後，包含關係或字元相似度
  門檻降至 0.6，泛型類型（point_of_interest 等）可接受，
  「屏東東港鎮海宮」類縣市簡稱＋地標認得別名；唯一性間距仍把關。
- 地址：partial_match/推測組件/非 ROOFTOP 不再直接擋，
  路名＋門牌（有填時）吻合、縣市/鄉鎮不衝突、在服務範圍內
  即接受最佳候選；估價用座標、派單顯示客人原文。

## 錯誤訊息全中文
- 客人頁不再回英文內部原因（place name mismatch 等只進 diagnostics/log）。
- 地點失敗指出哪一邊：例「下車地點「…」無法確認。請補上縣市與
  鄉鎮市區，地址請填完整路名與門牌；店家或地標請填鄉鎮市區加
  完整名稱，再重新估價。」多候選時提示找到多個相近地點。

## 改動檔案
- 核心：`public/guest/index.html`、`src/guest.js`、`src/locations.js`、
  `src/server.js`、`public/admin/index.html`（版號）、
  `package.json`、`package-lock.json`
- 新增：`test/v591-guest-fleet-location.test.js`（6 項）、本檔
- 舊測試版號同步 5.9.1；v590 車隊錯誤文案期望更新

部署後驗 `/health` 5.9.1、`/guest/` 無車隊選單、
`/guest/?fleet=syd` 顯示 SYD 品牌、估價地點錯誤為中文並指出上下車。
