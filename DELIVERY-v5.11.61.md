# OTZ v5.11.61 — 重開叫車頁訂單派進群組

使用者 2026-12-26 定案重開（17:30 散場加發前）。未部署，等 parent SSH push。

## 改動
- `src/guest.js`：移除強制暫停三層中的設定層。`parseGuestConfig` 預設
  `dispatch_to_group: true`；強制暫停期間後台儲存留下的舊 `false`
  （無 `dispatch_to_group_admin_set` 標記）不算手動關閉，部署後立即
  重開、不用再進後台勾。`normalizeGuestConfigInput` 恢復尊重後台
  開關（未帶值預設開），儲存時寫入 `dispatch_to_group_admin_set: true`
  標記，之後後台手動關閉才真的關。
- `src/server.js`：建單 `guestDispatchToGroup = config.dispatch_to_group === true`
  （原寫死 false）。派群組、extras `group_dispatched`、取消通知判斷、
  客人摘要「派車中」狀態自動跟著恢復；司機 App 遞補不變。
- `public/admin/index.html`：「叫車頁訂單派進派單群組」勾選框恢復
  可勾（移除 disabled 與「已強制暫停」字樣），載入依設定顯示
  （舊 false 顯示勾選＝已重開），儲存寫勾選值。
- 版號同步 5.11.61（src/public/package.json/package-lock.json/測試斷言）。
- 測試：更新 v51122/v51151（暫停→重開語意）、v51152、v590 deepEqual，
  新增 `test/v51161-guest-dispatch-reopen.test.js` 並加入 npm test。

## 驗證
- `npm test` exit 0 全過。
- 未部署、未活測：部署後下一張叫車頁訂單應派進派單群組；
  後台勾選框應顯示勾選且可取消勾選關閉。
