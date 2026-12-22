# v5.6.6 交付說明（後台改版＋原生司機 App＋訂單自動串聯）

未部署、未 push，待 parent 部署。版號 5.6.6，npm test 467/467 全過，node --check src 全部通過。

## 1. 後台介面（public/admin/index.html）
- 順序：登入列 → 重要數字摘要（待處理/尋車中、進行中、真人待處理、啟用司機，紅框警示、點跳區塊）→ 訂單 → 客人訊息/真人待處理（客戶管理）→ 司機狀態 → 已完成訂單/車輛/新增司機/設定/稽核收合（details）。
- 訂單依狀態排序：pending 置頂、accepted 次之，同狀態舊單在前；中文狀態 pill；已完成未收款首次自動展開。
- 客人真人專屬最前、暫停次之；搜尋不變。深色俐落、全繁中、大字、手機好按。
- 既有功能/API/id/函式全保留（測試斷言驗證）。

## 2. 原生司機 App（Flutter，非網頁/PWA）
- 專案：~/workspace/otz-line-bot/driver-app/（單一程式碼 Android+iOS，README 含打包指令與 iOS 步驟）。
- Android APK 實際產出：~/workspace/your_files/OTZ司機接單-debug.apk（約 37MB，debug 簽章可直接安裝，package com.otz.otz_driver，minSdk 24/targetSdk 34，apksigner 驗證過）。正式上架簽章金鑰由使用者保管，不進程式碼。
- 功能（參考 CEO-司機流程，未抄程式/圖示/商標）：首頁大上線/下線開關、登入、新單即時通知（原生通知+聲音+震動）、一鍵接單（車牌/顏色預設、抵達分鐘或準時）/拒絕、15 秒倒數、導航跳轉（上車→下車）、我的訂單（客人電話、開始行程、完成回報）、收入統計（今日/7天/本月/累計，近 500 筆、僅 app 接單完成者）。
- iOS：本環境無法產安裝檔，需 Mac/Xcode＋Apple 開發者帳號，TestFlight/App Store 發布；步驟見 driver-app/README.md。

## 3. 訂單自動串聯與派單規則
- 訂單建立/派單經 SSE 即時推線上司機，欄位最小化（無客人電話/LINE id）；接單競態先接先得，LINE 群組與 app 同步（任一邊接走另一邊移除/不可再接；app 接單後群組收標記訊息，消耗 LINE 推播額度）。
- 上線每 3 秒定位回報（Android 前景服務常駐通知、iOS 背景定位），下線停；定位不過期下線，有最後位置就判斷；後台司機卡顯示座標地圖連結、最後更新秒數、連續未接次數、自動下線紀錄。
- 後端 Google Maps 車程（含路況）判斷：上車點 20 分鐘內才顯示/推播（列表 API 與 SSE 都過濾）；無上車座標不派 app（LINE 群組接）；直線 40km 預篩、ETA 快取 5 分鐘省 API。LINE 群組派單不受影響。
- 防呆：派單 15 秒未接且訂單仍待接計一次、拒絕立即計一次；被他人/群組接走、客人取消不計。連續 5 次自動下線（停定位與派單、app 顯示原因、可手動重新上線歸零）；接單成功歸零。
  - 注意：使用者原話「連續超過五次」，實作為連續 5 次觸發；若要第 6 次才觸發需調整門檻常數。

## 司機安裝與權限
- Android：傳 APK 給司機安裝（允許不明來源）→ 登入 → 定位「一律允許」、通知允許、電池「不受限制」。
- iOS：待 TestFlight/App Store 上架後安裝；定位「永遠」、通知允許。
- 上線持續定位耗電，建議車上充電。

## 限制
- 新單通知靠 SSE＋本機通知：app 被強制停止/完全關閉時收不到；完整背景推播需 FCM/APNs＋後端推播服務，尚未接。
- 後端 v5.6.6 部署前，app 新 API（拒絕/收入/未接計數/20 分鐘過濾）不生效。
- 未實機驗證（無實體裝置）。

## 改動檔案清單（push 用）
- 修改：package.json、package-lock.json、public/admin/index.html、src/server.js、test/v560-fixes.test.js、test/v563-round56.test.js、test/v563-round910.test.js、test/v564-bot-quiet.test.js、test/v565-customer-identity.test.js（版號斷言同步）
- 新增：test/v566-admin-ui.test.js、test/v566-driver-app.test.js、DELIVERY-v5.6.6.md、DELIVERY-v5.6.6-driver.md
- App 專案（不 push 到後端 repo）：~/workspace/otz-line-bot/driver-app/；APK：~/workspace/your_files/OTZ司機接單-debug.apk
