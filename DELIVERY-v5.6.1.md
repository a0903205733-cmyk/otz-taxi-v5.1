# OTZ V5.6.1 付款訊息誤判 / 真人專屬名單

版號 5.6.1（package.json / package-lock.json / health / 啟動訊息）。

## 修復

- 付款/轉帳/匯款/已付款/後五碼/確認收款訊息絕不進叫車解析：
  一般狀態轉真人並回「收到，我已通知真人客服確認收款，請稍等喔」；
  真人手動聊天/靜音期間不搶答，靜音等真人（不發催促提醒）。
  只問付款方式（可以轉帳嗎/收街口嗎）仍走 FAQ。
- 無明確叫車訊號（閒聊/致謝/敘事句）不進地點驗證、不回
  「無法確認上車地點」；一般問題走 FAQ/AI，其餘交 AI 簡短回或靜音。
- 真人手動聊天進行中（customers.is_manual_chat 且更新 2 小時內，
  或 manual_chat_updated_at 60 分鐘內）走主題式靜音：
  只有明確叫車意圖與 FAQ 由機器人處理，其餘等真人。
- 永久真人專屬名單：settings key `human_only_customers`
  （["otz:Uxxx","ntr:Uxxx"] 車隊+LINE userId）；名單內客人
  機器人完全不回復，只紀錄 incoming 訊息。

## 使用者操作：把客人設為真人專屬

1. 開管理後台，登入後到「客戶管理」。
2. 找到該客人卡片（顯示姓名/電話/車隊），按「設為真人專屬」，確認。
3. 之後該客人訊息機器人不回復，由真人處理；要恢復按「取消真人專屬」。
4. 客人若不在列表：請客人先傳一則訊息給官方帳號（或在後台重新整理），
   出現在客戶管理後再切換。API：PUT /api/admin/customers/:id/human-only
   body {"human_only": true/false}（需 x-admin-token）。
