# v5.11.49 暫停叫車頁訂單派進群組（未部署）

使用者 2026-12-26 定案：暫停叫車頁訂單派進群組。

- `src/guest.js`：`parseGuestConfig` 與 `normalizeGuestConfigInput` 的 `dispatch_to_group` 預設改 false，只有後台開關明確存 `true` 才派群組。
- `public/admin/index.html`：後台「叫車頁訂單派進派單群組」勾選狀態改為 `guest.dispatch_to_group===true` 才勾，後台仍可勾選開啟並儲存。
- 叫車頁建單、LINE 摘要 push、後台可見照常；LINE 聊天叫車派群組不受影響（`src/server.js` 既有 `config.dispatch_to_group === true` 閘門不變）。
- 版號同步 5.11.49（src/public/package.json/package-lock.json/測試斷言）。
- 更新 `test/v51122-guest-dispatch-pause.test.js` 預設期望。

注意：若線上 settings 已明確存 `dispatch_to_group:true`，預設變更不會覆蓋，需在後台取消勾選儲存才會暫停；未存值時部署後即暫停。

驗證：npm test（見交付回報）。
