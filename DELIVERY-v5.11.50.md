# OTZ v5.11.50 司機自助註冊直接啟用

- 使用者定案「註冊後直接啟用」：司機自助註冊 `createDriver` 由 `is_active: false`（停用待審核）改為 `is_active: true`，註冊後即可登入；`status` 仍為 `offline`，上線接單由司機自行切換。
- 註冊成功訊息改為「註冊完成，已啟用，請直接登入」。
- 注意：此版只影響新註冊帳號；先前已申請、目前停用待審核的既有帳號不會自動啟用，仍需後台勾「顯示停用」按「啟用」。
- 版號同步 5.11.50（src/public/package.json/package-lock.json/舊測試版號斷言）。
- 新增 `test/v51150-driver-self-register-active.test.js` 並加入 npm test；更新舊測試 S090 與 v560 註冊斷言。
- 未部署（等 parent SSH push）。
