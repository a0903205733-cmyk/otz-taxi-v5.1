# v5.11.51 叫車頁派群組強制暫停

未部署，等 parent SSH push。

## 根因方向
v5.11.49 起預設 false、只有 settings 明確存 `dispatch_to_group:true`
才派群。使用者後台沒勾仍派進去，最可能 settings 裡留著舊版
（預設開啟時期後台儲存寫入的）`true`，或後台畫面與儲存值不一致。
未讀線上 settings 原值驗證，不宣稱已證實。

## 修復（三層強制關閉，不管 settings 存什麼）
- `src/guest.js` `parseGuestConfig`：`dispatch_to_group` 一律 `false`，
  舊 `true`（含 JSON 字串存法）也不派。
- `src/guest.js` `normalizeGuestConfigInput`：後台儲存一律寫 `false`，
  下次存設定即清除舊 `true`。
- `src/server.js` 叫車頁建單：`guestDispatchToGroup = false` 寫死，
  不讀 config；`group_dispatched:false`、`dispatch_paused:true`、
  摘要狀態「客服確認後會再通知您」。
- `public/admin/index.html`：勾選框 disabled＋「已強制暫停」，
  render 不勾、儲存送 `dispatch_to_group:false`。
- 不受影響：叫車頁建單、LINE 摘要 push、後台、司機 App 單人遞補、
  LINE 聊天叫車派群組。重開派群需改程式（使用者再定案）。

## 測試
- 新增 `test/v51151-guest-dispatch-force-off.test.js`（4 案，已加入
  npm test）：各種存值/JSON 字串舊 true 全 false、儲存強制 false、
  server 寫死 false、後台 disabled。
- 更新 `test/v51122-guest-dispatch-pause.test.js` 舊 true 期望與後台
  斷言；版號同步 5.11.51（src/public/package.json/package-lock.json/
  舊測試版號斷言含 V5.11.51）。
- `npm test` 全過 exit 0。

## 部署後活測
叫車頁下一單：派單群組不應出現、回應 `dispatch_paused:true`；
LINE 聊天叫車仍派群組。
