# v5.11.6 地址 formatted 完整門牌接受

## 根因（原始回傳證據）
客人輸入「屏東縣新園鄉鹽埔村新生路2之11號」，Google 回傳
formatted_address「932台灣屏東縣新園鄉鹽埔村新生路2之2號2之11號」、
street_number component「2之2號」、route 新生路、新園鄉/屏東縣、ROOFTOP。
formatted 明確含客人完整門牌，但 street_number 之號（2）與客人（11）衝突，
被 corroboratedCompleteAddress 最後一道 street_number 比對擋下。

## 修復（src/locations.js）
- formatted 明確包含客人完整門牌（邊界檢查，非較大門牌子字串）、
  所有 formatted 門牌主號相同，且縣市/鄉鎮/路名佐證通過時接受，
  即使 street_number/subpremise component 之號不同。
- 防誤傷：formatted 只有別之號、含不同主號門牌、完整門牌只是
  子字串（如 12之11號）、路名不同、鄉鎮不同，仍拒絕。
- 未做鄉鎮疊加處理（使用者否決）。

## 測試
- 新增 test/v5116-formatted-exact-house.test.js（3 項，虛構同型地址）。
- npm test 全過（見交付回報數字）。

## 改動檔案
- src/locations.js、src/server.js（版號）、public/admin/index.html（版號）
- package.json、package-lock.json
- test/v5116-formatted-exact-house.test.js、舊測試版號斷言同步 5.11.6
- DELIVERY-v5.11.6.md
