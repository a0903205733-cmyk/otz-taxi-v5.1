# v5.11.52 司機端不跳單修復（未部署）

## 查證
- 叫車頁派群暫停（v5.11.51）只停 LINE 群組，`ensureDispatchOffer(order)` 司機 App 派單仍有呼叫，未連帶停。
- 線上 health 實查 2026-12-26 13:45：v5.11.51、待接 2 單、在線司機 1/6、dispatch_state 異常。單有進來、司機有在線，但沒派出去。
- 派單門檻：is_active＋status=available＋有定位＋錢包餘額足以扣回金（餘額 0 直接跳過）＋上車座標＋ETA ≤20 分鐘＋月費未鎖。

## 根因（程式面）
1. 定位更新不觸發補派：司機剛登入無定位時訂單 exhausted，之後定位進來要等 60 秒節流才重派，App 看起來不跳單。
2. ETA 超距/暫時失敗被標 tried 永久封鎖同一張單，司機移動靠近也不重派。
3. 派完無人只顯示無人接，看不出卡在錢包/定位/ETA。

## 修復
- 定位更新（available）觸發 sweepDispatchOffers 補派。
- exhausted 重試節流 60 秒→15 秒；ETA tried 每輪清除可重派，拒絕/逾時 tried 保留。
- exhausted_reason 診斷寫入 offer 並顯示在後台事件：no_online_driver / no_driver_location / wallet_or_distance_filtered / eta_over_20min。

## 未改（需使用者定案）
- 錢包餘額 0 不派單是回金規則，新註冊司機需後台儲值才會跳單；本版不改金額規則。
- ETA 20 分鐘門檻不變。

## 測試
npm test 全過 exit 0，新增 test/v51152-driver-dispatch-retry.test.js 4 案。
部署後活測：司機上線＋定位＋錢包有餘額，叫車頁下一單 App 應跳單；若不跳，後台事件看 exhausted_reason。
