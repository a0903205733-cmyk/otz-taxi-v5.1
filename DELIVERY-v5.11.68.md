# v5.11.68 轉真人靜音 60 分鐘改 5 分鐘（未部署）

- 使用者 2026-12-30 指定：「這個60分鐘改成五分鐘 其他不動」。
- 唯一功能變更：`src/server.js` 的 `HUMAN_HANDOFF_AUTO_RESUME_MS`
  由 `60 * 60 * 1000` 改為 `5 * 60 * 1000`（轉真人／說出轉接真人
  保險招的靜音時長）。
- 其他不動：
  - 滑動延長保留：靜音期間客人每傳一則訊息，`refreshHumanHandoffSilence`
    重新起算 5 分鐘（到期 = 現在+5 分鐘）。
  - 同一靜音期總上限仍 2 小時（`HUMAN_HANDOFF_MAX_SILENCE_MS` 未改）。
  - 手動聊天旗標有效期仍 2 小時（`MANUAL_CHAT_ACTIVE_MS` 未改）。
  - 明確叫車關鍵字解除、恢復關鍵字、到期只解除不主動發訊、
    standby/AI 全路徑靜音、保險招觸發條件皆未改。
  - 價格、派單、測試單群組／不 @全部人等皆未改。
- 相關註解同步改為 5 分鐘；版號同步 5.11.68
  （src/public/package.json/package-lock.json/舊測試版號斷言）。
- 測試：更新 test/v51145-manual-chat-silence.test.js 的 60 分鐘斷言為
  5 分鐘（起始靜音約 5 分鐘、滑動重新起算、2 小時上限不變）；
  新增 test/v51168-handoff-silence-5min.test.js 3 案並加入 npm test。
  `npm test` exit 0，1036 pass / 0 fail（基準 1033＋新增 3）。
- 未部署、未活測：部署後活測轉真人後 5 分鐘內不插話、客人續傳
  訊息重新起算、靜置滿 5 分鐘後下一則訊息機器人正常回覆；
  另確認正常叫車不受影響。注意：部署前已在靜音中的客人，
  settings 內既有到期時間不變（仍照舊到期），新時長只套用
  部署後新觸發／續傳延期的靜音。
