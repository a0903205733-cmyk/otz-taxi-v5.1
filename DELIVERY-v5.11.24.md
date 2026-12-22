# v5.11.24 派單群組收單偵測修復

根因：
- `@All` 是 mention type `all`，舊 extractIntakeText 只認機器人 user mention，直接靜默。
- 「屏東 花漾年華小吃部 @OTZ車隊」只有上車點、地名+店名型，規則信心低送 AI 補位，地圖驗證不過只通知後台，群組靜默無回應。

修復：
- `src/group-intake.js`：@All（metadata 或文字前綴）、@OTZ/SYD/NTR車隊文字標記都觸發收單；bot id 查詢失敗不整批靜默（群組白名單仍把關）。
- 地名+店名型上車點（縣市/鄉鎮+店/小吃/餐廳等字尾）只有上車點也高信心直接派單，下車可選。
- `src/server.js`：AI 地圖驗證不過但規則抓到地名+店名上車點照規則派；有標記判定失敗群組回「已通知後台人工處理」不靜默，追問短語仍靜默。

測試：新增 `test/v51124-intake-place-mention.test.js` 3 項，npm test 全過（893+2）。
未部署，等 parent push。
