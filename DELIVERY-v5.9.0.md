# OTZ v5.9.0 客人端 v1 手機網頁

依四方會議共識，從 build-v5.8.4 複製 build-v5.9.0。未部署，待 parent push。

## 完成內容

- 客人手機網頁 `/guest`：選 OTZ／SYD／NTR 車隊、上下車地點、即時／預約、人數、行李、車型（一般／休旅／七人座）、聯絡姓名電話、特殊需求與備註。
- 預估價：地點經既有驗證、路線經 Google Routes，套訂單車隊起跳／里程／時間／低消／東港深夜規則與車型人數加價；文案明示預估、低消、實際跳錶與後端結算為準。
- 確認下單：冪等鍵防連點／重送重複建單；同鍵不同內容回 409。訂單進既有派單：LINE 派單群組＋司機 App 單人遞補；預約單進預約專區。來源標記「客人網頁」。
- 查單：下單回 256-bit 隨機 access token，只認 token（Authorization header，不進 URL），不可用訂單流水號查。狀態：尋車中／司機已接單（車牌、顏色、抵達分鐘）／已抵達／行程進行中／完成應收／已取消，每 5 秒自動更新。
- 三端串聯：司機 App 接單、後台人工派單、LINE 群組接單都寫入客人可查車訊；LINE 群組抵達回報寫入查單狀態；司機 App 抵達／上車／完成沿用既有附加狀態與跳錶結算。
- 取消：尋車／已接單未抵達可線上取消，通知派單群組勿前往、釋放司機與派單；SYD／NTR 預約 20 分鐘內取消費 200 只記錄，不線上扣款。已抵達／行程中請聯絡客服。
- 聯絡客服：OTZ 預設官方 LINE；後台可填共用客服 https 連結（分車隊連結可存 settings contact_urls）。
- 後台：訂單卡顯示來源（客人網頁／LINE 客服／接單群組／後台系統）；系統設定新增客人網頁入口開關與客服連結；新單／取消進即時處置事件。
- 安全／限流：公開 API 分端點 IP 滑動窗限流（config 60/分、quote 20/10分、orders 10/10分、status 120/分、cancel 20/10分）；8 人以上轉真人客服；電話只存訂單 customer_phone，不進派單備註。

## 入口開關（重要）

部署後客人網頁**預設關閉**，避免未公告先進公開流量。開啟方式：後台「系統設定」勾選「開啟客人網頁入口」後儲存；或 Railway env `GUEST_WEB_ENABLED=1` 強制開啟。關閉時 `/guest` 顯示尚未開放與客服連結，quote／orders 回 503，已下單客人仍可查單／取消。

## 資料儲存（無 DB migration）

- `settings.guest_web_v590`：入口開關、客服連結。
- `settings.guest_orders_v590`：token／冪等紀錄（internal，不回後台設定頁），30 天清理、封頂 5000 筆。
- 訂單 `ride_details` 帶來源與冪等 hash 標記（派單訊息過濾冪等行）；附加狀態沿用 `order_extras_v570`。
- 不需使用者執行 SQL。

## 不做

- 不做即時車輛追蹤地圖。
- 不做線上扣款／線上付款；取消費只記錄。

## 測試

- 新增 `test/v590-guest-web.test.js` 11 項：入口開關、輸入驗證、冪等／token、限流、紀錄清理、來源與狀態映射（含 LINE 群組接單不誤報完成）、取消費、API／後台／客人頁接線。
- `npm test`：**801/801 全過**。
- 本機未做 HTTP smoke：build 目錄無 node_modules（與既有 build 相同，Railway 安裝相依後啟動）；已做 `node --check` 與全套測試。部署後請驗 `/health` 版本 5.9.0、`/guest/`、後台開啟入口後測試估價／下單／查單／取消。

## 改動檔案（push 用）

- 新增：`src/guest.js`、`public/guest/index.html`、`test/v590-guest-web.test.js`、`DELIVERY-v5.9.0.md`
- 修改：`src/server.js`、`public/admin/index.html`、`package.json`、`package-lock.json`
- 舊測試版號同步：v560、v563-round910、v564、v565、v567–v576、v577-stress-fixes、v578、v579、v582、v583、v584
