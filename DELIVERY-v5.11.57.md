# v5.11.57 後台刪除司機帳號＋移除車輛管理

- 後台司機卡新增「🗑️ 刪除帳號」按鈕，輸入確認文字「刪除司機帳號」才執行。
- 新增 `DELETE /api/admin/drivers/:id`（adminAuth）：訂單保留、解除指派；錢包／連續未接／車隊歸屬／月費紀錄一併清除；寫 audit log `driver.delete`。既有「刪除全部司機帳號」不變。
- 車輛管理區塊移除：面板、新增/啟停車輛表單與函式、後台 refresh 的 vehicles 查詢、新增司機的「未指派車輛」下拉一併移除。後端 vehicles API 與司機車牌/車型欄位保留（不影響既有資料與派單）。
- 版號同步 5.11.57；新增 `test/v51157-delete-driver-no-vehicles.test.js`（4 案，已加入 npm test），更新舊後台測試的車輛面板斷言。
- `npm test` 全過 exit 0。未部署；部署後需活測刪除測試司機帳號、後台無車輛管理區塊。
