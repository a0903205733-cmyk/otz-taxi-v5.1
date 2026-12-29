# v5.11.66 測試派單授權帳號（未部署）

- 根因：私訊「測試派單」僅限派單/Intake 群組或 env `TEST_DISPATCH_USER_IDS` 白名單，本人帳號不在白名單。
- 新增 settings `test_dispatch_users` 授權名單，後台「客人」卡新增「授權測試派單／取消測試派單授權」開關（API `PUT /api/admin/customers/:id/test-dispatch`，adminAuth、audit log）。
- `isDispatchTestAllowed` 同時認 env 白名單與後台名單；派單前重讀 settings，授權即時生效。
- 未授權回覆附指引：到後台客人找到自己按「授權測試派單」。
- 不寫死、不顯示完整 userId（後台維持遮罩）。測試單群組維持 v5.11.65 現況，未新增。
- 部署後本人需在後台客人卡點一次授權，之後私訊「測試派單 東港碼頭到東港東隆宮」即可。
- npm test exit 0，新增 test/v51166-test-dispatch-auth.test.js 2 案。
