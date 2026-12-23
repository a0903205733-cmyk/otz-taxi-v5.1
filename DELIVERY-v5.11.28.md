# v5.11.28 叫車頁動效升級

使用者定案（2026-12-23）：用 React Bits／Aceternity UI／Motion Primitives 等動效風格升級叫車頁。

## 改動（純 CSS/JS，不引入 React、不載外部 CDN，功能不變）
- 漸層光暈背景：綠／藍雙色 aurora 光暈緩慢漂移（transform 動畫，手機流暢）。
- 標題：光暈字影＋下方流光漸層線；預估車資漸層流光字。
- 卡片：玻璃擬態（半透明漸層＋backdrop blur＋柔和陰影）、進場上浮淡入。
- chip／時間切換：選中漸層＋光暈＋彈跳 pop；按壓縮放；勾選備註亮框（:has）。
- 主按鈕：漸層＋流光掃過；「我想叫車／確認下單」紅色呼吸光暈。
- 按鈕漣漪 ripple、人數增減數字跳動（輕量 JS 事件委派＋MutationObserver）。
- 預估彈窗：背景模糊淡入＋卡片彈簧上浮進場；錯誤訊息輕震。
- 底部導覽：毛玻璃＋選中漸層指示線；訂單進度點脈衝光暈；輸入框聚焦綠光環。
- prefers-reduced-motion 時關閉動畫，照顧暈動敏感使用者。

## 驗證
- 新增 test/v51128-guest-motion-ui.test.js，npm test 全過（見交付回報）。
- 未部署，parent 用 SSH push。
