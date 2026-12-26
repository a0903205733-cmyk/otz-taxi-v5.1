# v5.11.53 司機端不跳單修復（未部署）

證據：司機錢包 NT$500、定位正常、上線中（截圖 13:32 東港）；線上 health 13:52 v5.11.52、pending 0、online 1/6。錢包不是根因（500 可扣回金至車資約 5000）。

根因：派單兩道硬門檻任一失敗就整單不派司機端——
1. 訂單無 pickup 座標（群組收單 directIntake originLocation=null、測試單 null）→ rankDispatchCandidates 直接回空，永遠不跳。
2. Routes ETA API 失敗/逾時 → filterNearbyPickupOrders 回 null 並短快取，附近司機也不派。

修復：
- ensureDispatchOffer 派單前無座標以 pickup 文字 validateLocation 回填座標並寫回訂單。
- ETA API 失敗改直線距離保守估算（30km/h），估算 ≤20 分鐘照派，超距仍不派；失敗短快取保留。
- 版號同步 5.11.53，新增 test/v51153，更新 v566 舊斷言。

npm test 全過 exit 0。未部署，部署後活測：群組收單/叫車頁下一單司機端跳單。
注意：長途單車資高、預估回金 >500 仍會被錢包門檻擋（既有規則，未改）。
