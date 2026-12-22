# v5.11.15

- 修復 `/api/review/validate-addresses` 回 400：路由定義在全域 `express.json()` 之前，`req.body` 為 undefined。路由加專屬 `express.json({ limit: "1mb" })`。
- 版號同步 5.11.15。
- npm test 866/866 全過。
- 部署後跑 `hidden/run_address_validation.py` 完成 492 筆歷史地址全量真呼叫驗證。
