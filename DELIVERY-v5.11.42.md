# v5.11.42 LINE 叫車單 Flex 黑金生動版

- `src/messages.js` 新增 `dispatchFlex`（自有實作）：黑金 mega bubble、已開始派車標頭＋訂單號、乘車資訊日期/時間、上車藍點●/下車金菱形◆（未提供顯示尚未提供）、預估車資（有才顯示）、改預約/改上車/改下車/改備註 postback 按鈕。小費快派金額未定，不加。
- 接入：叫車頁下單 LINE 摘要 push 改 Flex 卡；LINE 確認叫車成功回 Flex＋文字。
- postback `edit_time/edit_pickup/edit_dropoff/edit_note`：驗訂單歸屬、轉真人接手、audit、回覆引導傳新值；非本人回已處理。
- 版號同步 5.11.42；新增 test/v51142-dispatch-flex.test.js。
- npm test 全過 exit 0。未部署，等 parent SSH push。
