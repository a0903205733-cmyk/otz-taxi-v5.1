# v5.11.17 LINE 叫車頁連結

- 客人傳「我要叫車」等叫車意圖：回覆客人叫車頁連結（依車隊），
  連結帶 HMAC 簽名 token（綁 fleet + line_user_id，2 小時過期，
  金鑰用該車隊 channel secret 或 BOOKING_LINK_SECRET）。
- 客人頁下單帶回 token：驗簽通過且車隊相符，訂單綁 customer_line_id，
  建單派單後 push 一則訂單摘要回客人 LINE（編號/時間/上下車/
  預估車資/派車中狀態）。Push 吃 LINE 額度，每單一則。
- 無 token / 過期 / 車隊不符：原流程，不 push。
- 司機接單/抵達既有通知不變。Reply 連結不吃 push 額度。
- npm test 876/876。
