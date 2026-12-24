# v5.11.43 LINE 定位讀取

- 客人傳 LINE 位置訊息（location type）：座標走 validateCoordinates 反查地址（reverse geocode，快取），服務範圍外拒絕並引導傳地址/Maps 連結。
- 反查地址為上車點主標籤（去郵遞區號/台灣前綴、簡轉繁）；LINE title 為地標名時併列「地標（地址）」，泛稱（我的位置等）只顯示反查地址。
- 存入 pendingMapsPickups（source: line-location，含原始座標），回「收到上車地點：X。請問要叫車嗎？如提供下車地點，我可以幫您試算車資。」後續肯定回覆/補下車點走既有叫車流程。
- 真人接手/靜音期間定位訊息只紀錄不插話（既有 gate）。
- 新增 test/v51143-line-location.test.js；版號同步 5.11.43。未部署。
