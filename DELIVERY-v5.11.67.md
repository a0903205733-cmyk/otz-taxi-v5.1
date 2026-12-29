# v5.11.67 測試單不 @全部人（未部署）

- 使用者 2026-12-30 指定：測試單別 @全部人（@All）。
- 根因：派單 mention-all 只排除專用群組，測試單群組仍走 textV2 `{all}` substitution，測試單會標記全部人。
- 新增中央判斷 `dispatchMentionAllForGroup(groupId, options)`，`pushDispatchLineMessages` 與 `pushDispatchLineMessage` 兩層都套用：
  - 測試單群組一律不 @All（派單、取消、App 接走等進測試群組的通知都含）。
  - `options.isTest`（測試派單指令、後台 dispatch-test 開頭「測試單」）不 @All，即使誤派正式群組。
  - 測試單訂單（`isTestDispatchOrder`）的後續通知不 @All。
  - 文字開頭若已有 `@All` 一併剝除；指定司機 user mention 保留。
- 反方向不變：一般訂單派正式群組維持 @All，專用群組維持不 @All，測試單仍只派測試單群組。
- 版號同步 5.11.67（src/public/package.json/package-lock.json/舊測試版號斷言）。
- 新增 test/v51167-test-order-no-mention-all.test.js 4 案並加入 npm test；ride-validation 測試單斷言改純文字、無 substitution。npm test exit 0（1033 pass）。
- 未部署、未活測：部署後私訊「測試派單 …」確認測試群組訊息無 @All、一般單正式群組仍有 @All。
