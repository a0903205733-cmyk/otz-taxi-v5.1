# v5.11.22 叫車頁訂單暫停派進派單群組

- 客人頁下單：建單、LINE 摘要 push、後台可見照常；預設不派進派單群組。
- LINE 聊天叫車訂單照常派群組，不受影響。
- 後台系統設定新增開關「叫車頁訂單派進派單群組」，勾選即恢復（存 settings.guest_web_v590.dispatch_to_group，預設 false）。
- 暫停期間下單回應 dispatch_paused:true、dispatch_notice_failed:false；摘要狀態改「訂單已收到，客服確認後會再通知您」。
- 未派群組的叫車頁訂單取消時不通知群組（extras.guest.group_dispatched 旗標；舊訂單無旗標維持通知）。
- 司機 App 單人遞補派單不變（只暫停群組）。
