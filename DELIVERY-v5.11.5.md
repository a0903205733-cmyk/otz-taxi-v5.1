# v5.11.5 地址 fallback 形式放寬＋provider 回傳 diagnostics

## 背景
v5.11.4 部署後 2026-12-23 02:18 同型完整地址仍無法確認，
diagnostics 只有 reason/cached，看不到 Google 原始回傳，無法判斷
fallback 哪個形式門檻擋下（cached:true 是同訊息二次驗證命中
5 分鐘失敗快取，非舊快取）。

## 改動（src/locations.js）
完整地址佐證 fallback 放寬形式門檻，路名/鄉鎮/門牌主號佐證不變：
- location_type 接受 APPROXIMATE（鄉下門牌常見）
- types 只擋純行政區結果
- formatted 省略縣市/鄉鎮可由 components 佐證；明寫別縣市/鄉鎮仍拒
- formatted 帶樓層尾綴接受
- 無 street_number component 但 formatted 含相容門牌接受
- 無 route component 但 formatted 含路名接受
- subpremise「之11」格式接受
- 未做鄉鎮疊加處理（使用者否決）

失敗 diagnostics 新增 provider 摘要（僅地址本身）：
provider_result_count、provider_formatted_address、provider_types、
provider_partial_match、provider_location_type、provider_components
（country/postal/縣市/鄉鎮/村里/route/street_number/subpremise）。

## 測試
npm test 841/841 全過（新增 test/v5115-address-provider-diagnostics.test.js 3 項）。
部署後請以原地址實測；若仍失敗，diagnostics 將顯示 Google 回傳。
