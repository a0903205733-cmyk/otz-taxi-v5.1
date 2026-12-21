# OTZ v5.8.3 — 移除連續跡象自動暫停 2 小時

使用者定案（2026-12-22）：standby 靜音（v5.8.2）已足夠，
「這樣就不用改靜音兩小時了」——取消連續非地點短語自動暫停。

## 移除
- `noteNonLocationPhrase` / `resetNonLocationPhraseStreak` /
  `nonLocationPhraseStreaks` 連續計數與自動暫停 2 小時
  （含 `customer.bot_pause_auto` audit、清表單狀態）。
- 非地點短語（上車通知/有嗎/好的/人數行李資訊/引用短訊息）
  維持單則靜默攔截：不解析地點、不回 FAQ、不累計；
  下一則正常叫車訊息照常處理，不會被鎖 2 小時沒回應。
- 舊版殘留 `bot_paused_customers` 中 reason=`auto-human-takeover`
  的紀錄不生效（`botPausedUntil`/`botPausedReason` 跳過、
  `toggleBotPausedList` 寫入時清除），部署後客人立即恢復。
- 後台客人卡移除「（自動偵測真人接手）」標籤。

## 保留
- standby 模式最前靜音 + 手動聊天旗標即時同步（v5.8.2）。
- 轉真人靜音名單、司機已接單完全靜音、真人專屬名單。
- 後台手動「暫停機器人2小時」/「恢復機器人」與 bot-pause API。

## 測試
- 更新 `test/v578-human-takeover.test.js`：舊 auto 殘留不生效、
  手動暫停仍有效、自動機制不存在。
- 新增 `test/v583-no-auto-pause.test.js`（5 項）。
- 舊測試版號同步 5.8.3。無 DB migration。
