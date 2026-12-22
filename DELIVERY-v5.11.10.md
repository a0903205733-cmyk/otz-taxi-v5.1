# v5.11.10 地址驗證：完全符合優先，沒有選第一個

使用者規則（2026-12-23）：「驗證規則改 完全符合優先 沒有選第一個」

## 改動（src/locations.js）

- 地址候選先掃全部：門牌完全符合者優先選它（排第二也選；多筆 exact 取排名最前者，不再歧義拒絕）。
- 沒有完全符合時選第一個候選：之號、主號不同都不再擋下；座標用 Google 第一筆估價，訂單/顯示保留客人原始地址。
- 安全底線保留：第一筆路名或鄉鎮市區與客人地址明顯不符（完全無關）仍拒絕；縣市衝突、路段（段/巷/弄）不符、推測組件、樓層推測仍拒絕；formatted 路名與 route component 衝突仍拒絕。
- 沒給鄉鎮市區的地址維持舊嚴格規則（唯一完全符合才接受、多筆 exact 歧義拒絕），避免同路名別鄉鎮誤選。
- 客人頁 relaxed 模式同規則（exact 優先、無 exact 第一筆）。
- diagnostics `provider_selected_match` 改為 `exact` / `first`（原 `main_number` 廢止），並記錄 `provider_selected_index`、`provider_exact_candidate_count`。
- 未做鄉鎮疊加處理（使用者先前否決）。

## 測試

- 新增 `test/v51110-exact-or-first.test.js`：exact 第二筆勝出、無 exact 選第一筆保留原文、路名/鄉鎮無關仍拒絕。
- 更新舊預期：門牌不同、多筆 exact、無門牌 route 第一筆改接受；路名/鄉鎮/縣市/推測/樓層拒絕保留。
- `npm test` 全過（見交付訊息數字）。
