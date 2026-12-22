# v5.11.1 緊急修復：三車隊私訊機器人永久靜音

## 根因（2026-12-22 17:16 NTR 截圖事件）
- v5.8.2（今日 03:14 部署）新增 standby gate：`mode:"active"` 正常訊息會
  `syncManualChatFlag(event,false)`，寫入 `is_manual_chat=false` +
  `manual_chat_updated_at=now`。
- 但 `isManualChatActive` 舊判定：`is_manual_chat=false` 時仍以
  「manual_chat_updated_at 在 60 分鐘內」判定手動聊天中。
- 結果：每則正常客人訊息先把自己標成「剛更新」，再被完全靜音閘門擋下，
  且每則刷新時間戳，永遠不恢復。三車隊私訊全滅，只剩 OA 後台
  關鍵字自動回應（截圖亂碼暱稱/舊表單）與派單群組推播。
- 證據：review 今日 NTR in 7 / SYD in 4 / out 0；OTZ 下午私訊
  （跑腿詢問等）亦無 bot out；最後私訊 bot out 為 12-21 晚間，
  今日 out 全是派單群組推播。health v5.11.0 三車隊 configured 正常，
  非 webhook/token 問題。上午檢討看到的「靜音」其實已是此 bug，
  被誤判為真人接手靜音正確。
- 舊測試 v561 甚至把 `false + 近期時間戳 = true` 寫成預期，掩蓋 bug。

## 修復
- `isManualChatActive`：`is_manual_chat=false` 一律非手動聊天；
  true 且 2 小時內（或無時間戳）才靜音，過期釋放不變。
- `mode:"active"` 同步清除改 await，確保靜音閘門讀到清除後旗標。
- standby 真人接手靜音、轉真人、司機已接單靜音、後台手動暫停全保留。
- 既有客人旗標皆為 false，部署後立即恢復，不需清 DB。
- 測試 826/826 全過（新增 v5111 回歸 3 項，修正 v561 舊預期）。

## 部署後驗證
1. health version 5.11.1。
2. NTR/SYD/OTZ 各傳「我想叫車」應回統一表單；「東港鎮海宮到左營高鐵」
   應回報價卡。
3. OA 後台手動聊天開啟時傳訊息仍應靜音（standby），結束後恢復。
4. NTR 舊關鍵字自動回應仍需使用者在 OA Manager 關閉，否則會與
   機器人回覆重複（截圖舊表單即此）。
