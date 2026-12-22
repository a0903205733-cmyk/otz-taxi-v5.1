# v5.11.14 歷史地址批次驗證接口
- 新增 POST /api/review/validate-addresses（REVIEW_KEY 保護，fail closed），上限 600 筆、循序 120ms 間隔，逐筆走 LINE 嚴格 validateLocation（Google Geocoding/Places）。
- 只回索引、status（found/not_found/invalid）、kind、reason、cached，不回客人地址原文。
- 用途：歷史地址全量真呼叫統計。部署後跑 ~/workspace/otz-line-bot/hidden/run_address_validation.py。
- 未部署，等 parent push。
