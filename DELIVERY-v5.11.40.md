# OTZ v5.11.40 叫車頁預估車資金額顯示修復

- 根因：`.fare` 後段金色漸層用 `background` 簡寫，重置了前段 `background-clip:text`，但字色仍 `transparent`，金額變成空白金條看不見。
- 修復：金額改深色字（#211806，含 -webkit-text-fill-color）壓金色條，置中、圓角；字級 clamp 避免「車資待提供下車地點後試算」長字溢出。
- 版號同步 5.11.40（server/admin/package/舊測試斷言），新增 test/v51140-guest-fare-visible.test.js。
- 未部署，等 parent SSH push。
