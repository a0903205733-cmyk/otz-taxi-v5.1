# v5.11.39 地址繁簡比對修復

- 問題：Google 偶爾回簡體元件/formatted（如屏东县/新园乡/盐埔村/圣心路），客人繁體輸入（屏東縣新園鄉鹽埔村聖心路106巷2號）比對全失敗，客人頁顯示「無法確認」。
- 修復：`src/locations.js` 共用 `normalize()` 加常見繁簡字對照（地址/地名/店名常用字，避開干/发/斗等一對多歧義字），兩邊都轉繁體再比；顯示仍用原文。客人頁（relaxed）與 LINE（strict）共用同一正規化，一併修好。
- 另修直接讀原文處：`isDistrict` 簡體尾字（区/乡镇）判定、`inServiceArea` 與反查離島排除（绿岛/兰屿）改走 normalize。
- 錯鄉鎮/錯路名的簡體結果仍拒絕，不放寬安全底線。
- 版號同步 5.11.39（server/admin/package/package-lock/舊測試版號斷言）。
- 新增 `test/v51139-simplified-address.test.js`（5 項：版號、strict 通過、relaxed 通過、錯鄉鎮拒、錯路拒），已加入 npm test。
- 未部署，等 parent SSH push。
