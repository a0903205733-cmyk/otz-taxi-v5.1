# OTZ v5.11.0 客人 LINE 登入註冊

未部署（等 parent push）。無 DB migration。

## 功能
- 客人網頁新增「用 LINE 登入／註冊」按鈕；env 未設定時按鈕隱藏，維持手機+密碼註冊/登入與免註冊下單。
- LINE Login OAuth：`GET/POST /api/guest/auth/line/start` → LINE 授權頁 → `GET /api/guest/auth/line/callback` 建/登入帳號綁 LINE userId。
- 已用手機帳號登入時點「綁定 LINE 登入」會綁到同一帳號，歷史訂單與常用地址共用；之後 LINE 直接登入進同一帳號。LINE 已綁其他帳號時顯示中文錯誤，不合併、不覆蓋。
- 全新 LINE 使用者自動建帳號（無手機，下單時仍填聯絡電話；手機帳號登入下單自動帶電話不變）。
- 安全：state 只存 SHA-256、10 分鐘、callback 一次性消費防 CSRF/重放；nonce 綁定；id_token 經 LINE verify endpoint 後端驗證，本地再查 iss/aud/exp/nonce/sub；session token 以 URL fragment 回頁面（不進伺服器 log），頁面讀完清除；帳號/session 沿用 settings internal（`guest_accounts_v5100`，新增 `line_index`/`oauth_states`），公開帳號資料不回 LINE userId。

## 使用者設定步驟（LINE Developers）
1. 到 LINE Developers Console（developers.line.biz），用你的 LINE 帳號登入，選既有 Provider（或建一個）。
2. 建立新 Channel，類型選「LINE Login」（注意：不是 Messaging API channel；官方帳號的 channel 不能直接當 LINE Login 用）。
3. Channel 設定：App type 勾 Web app；LINE Login 分頁填 Callback URL：
   `https://otz-line-bot-production.up.railway.app/api/guest/auth/line/callback`
   （網域若變，callback 必須完全一致，含 https 與路徑。）
4. Scope 至少 profile、openid（預設即有）。
5. 複製 Channel ID 與 Channel secret，到 Railway 專案 Variables 新增（不要貼聊天室）：
   - `LINE_LOGIN_CHANNEL_ID` = Channel ID
   - `LINE_LOGIN_CHANNEL_SECRET` = Channel secret
   - （選填）`LINE_LOGIN_CALLBACK_URL` = 上面的 callback URL；不填則由請求網域自動推導，正式環境建議填死避免代理網域不一致。
6. Railway 重新部署後，客人網頁會自動出現「用 LINE 登入／註冊」按鈕；用手機實測：LINE 登入 → 回客人頁顯示已登入 → 下單/歷史/常用地址；再測手機帳號登入後綁定 LINE。
7. 若要讓所有 LINE 使用者都能登入，Channel 狀態需從 Developing 改為 Published（LINE Login 分頁/基本設定）；未發布時只有 channel 管理員/測試者能登入。

## 驗證
- `npm test` 全過（見回報）。
- 未設定 env 時：config `line_login_enabled:false`、按鈕隱藏、start 回 503 中文錯誤，手機密碼流程不受影響。
- 真實 LINE 授權流程需使用者完成上面設定後真機驗證（本機無 channel 憑證，僅 mock/單元測試）。
