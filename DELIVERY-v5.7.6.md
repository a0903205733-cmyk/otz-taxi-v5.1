# OTZ v5.7.6 監控機器人（查錯／自動派單檢查／更新檢查）

未部署，等 parent push。npm test 635/635 全過。無 DB migration。

## 功能
1. 查錯：`GET /health` 擴充 checks（三車隊 webhook 設定、Google Maps key、
   Gemini AI key、Supabase 設定、JWT、ADMIN_TOKEN、派單群組、REVIEW_KEY）；
   `?deep=1` 實測 DB 連線（5 秒 timeout）＋派單狀態摘要。舊欄位相容。
2. 自動派單檢查：每 30 秒掃描（啟動 10 秒後首掃；`OTZ_MONITOR=off` 停用，
   `OTZ_MONITOR_INTERVAL_MS` 調間隔，下限 5 秒）。
   - pending 超過 2 分鐘無有效派單 → 自動重派（單人遞補）；超過 5 分鐘升級警示。
   - 派完無人接（exhausted）超過 2 分鐘 → 強制重試（新司機上線可接）；
     擴大 LINE 群組沿用既有 10 分鐘節流，不重複燒額度。
   - offer 逾 deadline 30 秒未遞補 / 被派司機離線 → 自動修復遞補；
     非 pending 訂單殘留 offer → 自動清理。
   - 無司機在線但有即時單超過 1 分鐘 → 警示。
   - 預約單 30 分鐘內到期未接警示、10 分鐘內升級、逾時 critical。
   - 待客人確認超過 10 分鐘警示；錢包負餘額、在線司機餘額不足警示。
   - 警示進後台即時處置（monitor_alert），同警示 5 分鐘節流；
     處置紀錄記憶體 100 筆＋audit_logs（monitor.*）。
3. 更新檢查：`GET /api/version?app_version=&app_version_code=` 回
   backend_version、driver_app 最新版（預設 0.6.5/code 12）、
   update_available、force_update；env 覆寫
   LATEST_DRIVER_APP_VERSION / LATEST_DRIVER_APP_VERSION_CODE /
   MIN_DRIVER_APP_VERSION_CODE（發新版 app 改 env 即可）。
4. 後台：新增「🤖 監控機器人」可收起區塊（健康檢查逐項、上次掃描摘要、
   最近自動處置紀錄、立即掃描按鈕）；API `GET /api/admin/monitor`、
   `POST /api/admin/monitor/run`（adminAuth）。

## 改動檔案
- 新增：src/monitor.js、test/v576-monitor.test.js、DELIVERY-v5.7.6.md
- 修改：src/server.js、public/admin/index.html、package.json、package-lock.json
- 測試版號同步：v560/v563-round910/v564/v565/v567/v568/v569/v570-meter/
  v571（區塊清單加 monitorPanel）/v572/v573/v574/v575
- 順帶：package.json test script 補上 v575（原本漏列）＋v576

## 限制
- app 端尚未接 /api/version 提示（後端端點已備，app 下一版接）。
- 監控處置紀錄記憶體部分重啟清空（audit_logs 保留）。
- 單 instance 假設（同既有派單引擎）。
