# v5.11.41 每日檢討修正（2026-12-24，未部署，等使用者同意）

依 2026-12-23 去識別化對話紀錄（78 則）檢討發現三個純 bug 修正，
不動價格、加價、轉真人條件與服務範圍：

1. **完整地址＋店名兩行驗證失敗**：客人傳「完整地址\n店名」時舊版把
   兩行黏成一串驗證，失敗還轉真人。`extractSingleAddressPickup` 改為
   恰一行是完整地址、另一行是短店名/地標（無下車/路線字眼）時只取
   地址行；`extractSinglePickupCandidate` 同步（表單進行中亦適用）。
   兩行都是地址、或含下車/到…仍不擷取，不猜路線。
2. **系統故障抱怨被當上車地點**：「叫車系統無法處理喔」舊版解析成
   上車地點「系統無法處理喔」報錯。`classifyNonLocationPhrase` 新增
   整句錨定的系統/網頁/連結/表單故障與無法叫車/下單抱怨，歸
   complaint 轉真人；回覆文案區分系統抱怨（「叫車系統讓您不方便，
   已轉真人客服協助」）。真地點（通知路/系統路等）回歸不誤殺。
3. **顯示標籤混簡體字**：Google 回簡體 formatted 時「收到上車地點：
   屏东县新园乡盐埔村…」直接秀給客人。`locations.js` 匯出
   `toTraditionalLabel`，server 三處標籤（單一地址/Maps 連結/LINE 定位）
   顯示前轉繁體，只做字元對照不改地址內容。

測試：新增 `test/v51141-daily-review.test.js` 6 則；`npm test`
912+2+5+6 全過；`node --check` 三檔通過。

部署：排程執行使用者不在場，未 push。同意後依 SSH deploy key 同步
a0903205733-cmyk/otz-taxi-v5.1 main，Railway 部署後查 /health 版本。
