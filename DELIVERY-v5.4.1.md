# OTZ v5.4.1 交付說明：唯讀對話檢討接口

## 這版改了什麼

在 v5.4（AI 客服層）之上新增一個唯讀接口，讓安妮亞能自己查對話紀錄做每日檢討，
不用再手動匯出。既有功能（叫車、報價、派單、AI 回覆、人工接手）完全沒動。

- `GET /api/review/messages`：回傳 messages 表的對話紀錄（去識別化）。
- 版本字串更新為 5.4.1（根路徑與 `/health`）。

### 接口規格

- 驗證：header `x-review-key` 必須等於環境變數 `REVIEW_KEY`（timing-safe 比較）。
- `REVIEW_KEY` 未設定時回 **503**（fail closed，接口等於不存在）。
- 金鑰錯誤或沒帶回 **401**；`since` 格式錯誤回 **400**。
- 參數：`?since=<ISO 時間>`（預設最近 24 小時）、`?limit=<n>`（預設 500，上限 2000）。
- 回傳：`{ ok: true, count, messages: [...] }`，依時間升冪。
- 每筆欄位：`id, created_at, source_type, conversation_key, direction,
  sender_type, message_type, content, order_id`。
- **去識別化**：不回傳 `line_user_id` 與 `source_id` 原始值。
  `conversation_key` 是 source_id 的 SHA-256 前 8 碼，只能區分不同對話，無法反推是誰。

## 部署步驟（順序照做）

1. **Railway 新增變數**：Variables → 新增 `REVIEW_KEY`，值自己想一組長密碼
   （建議 32 字以上隨機字串）。這組密碼只填在 Railway 和安妮亞的安全輸入卡，
   不要貼進聊天室、不要寫進 GitHub。
2. **上傳覆蓋程式**：把本 zip 內的 `src/server.js`、`src/db.js`、
   `test/review.test.js`、`package.json` 上傳 GitHub 覆蓋同名檔案，
   Railway 會自動部署。
3. **驗證**：
   - 開服務根網址，應顯示 `OTZ V5.4.1 is running`。
   - 帶金鑰查詢（把 `<你的網址>` 和 `<REVIEW_KEY>` 換成實際值，
     不要把真金鑰寫進任何檔案或聊天室）：

     ```bash
     curl -H "x-review-key: <REVIEW_KEY>" \
       "https://<你的網址>/api/review/messages?limit=5"
     ```

     應回 `{"ok":true,"count":...,"messages":[...]}`，
     且內容不含任何 LINE user ID。
   - 不帶金鑰再查一次，應回 401。

## 停用方式

把 Railway 的 `REVIEW_KEY` 變數刪掉，接口立刻回 503 等於關閉，
不影響機器人其他功能。

## 測試

`npm test`：169 項全過（原 165 項 + 新增 review 接口 4 項：
未設定金鑰 503、錯金鑰 401、正確金鑰 200 且去識別化、since 格式錯誤 400）。
