# OTZ v5.9.2 派單訊息修正（未部署）

使用者定案：為什麼會有第二則加派單，只要維持一般派單格式，把客人資訊全部刪除。

## 修改
1. 移除第二則擴大派單訊息：App 司機皆未接／連續 5 位未接不再發
   「⚠️ 擴大派單」到派單群組，只維持一般派單格式一則。
   無人接仍示警後台即時處置並繼續 App 單人遞補，後台文案同步
   不再宣稱擴大群組。取消通知訊息保留（勿前往）。
2. 派單群組訊息刪除客人資訊：來源、聯絡姓名、聯絡電話、姓名、
   電話、手機、LINE ID 等整行不顯示（一般群組＋專用群組＋
   接單群組百回格式皆同；司機 App 訂單摘要共用同一清理）。
   只留車隊、訂單、派單參數、上下車、時間、人數、行李、
   特殊需求、備註、車型、回金。
3. 特殊需求／備註內含姓名、電話遮罩（姓名：***、09**-***-***，
   含 +886 與市話格式）。後台與訂單原始資料仍保留客人資訊，
   不影響客服聯絡。

4. 客人頁刪除聯絡姓名欄位（前端不顯示、後端不要求/不儲存/不顯示，
   舊前端帶 name 也忽略）；聯絡電話保留。

## 測試
- 新增 test/v592-dispatch-no-expand-no-customer.test.js 5 項
  （兩種群組格式、擴大派單不再發、百回格式遮罩、版號、客人頁無姓名欄）。
- 舊測試同步：v570 S86、v577 S036/S037 改為不發擴大派單斷言；
  版號 5.9.2 同步。
- npm test 812/812 全過。無 DB migration。

## 改動檔案（push 用）
- src/server.js、src/group-intake.js、src/monitor.js、src/guest.js、public/guest/index.html
- public/admin/index.html（版號）、package.json、package-lock.json
- 新增 test/v592-dispatch-no-expand-no-customer.test.js、DELIVERY-v5.9.2.md
- 舊測試版號/斷言同步：v560、v563-round910、v564、v565、v567–v576、
  v570-backend、v577-100-scenarios、v577-stress-fixes、v578、v579、
  v582、v583、v584、v590
