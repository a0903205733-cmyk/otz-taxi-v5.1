# v5.11.4 修復：門牌格式差異放寬＋失敗快取縮短（未部署）

狀態：**僅本地準備完成，未部署、未 push。** 等 parent push。
使用者定案：不做兩個鄉鎮疊加處理，本版未改鄉鎮邏輯。

## 背景

完整地址（含村里＋「之」號門牌）diagnostics
`reason=first address does not match road and house number`，
且失敗快取 1 小時，客人原樣重傳一直被擋。Google 地圖搜尋找得到，
是 API 回傳門牌格式與輸入不同（常只回主號）被驗證拒絕。

## 改動（只改兩處）

1. **門牌比對放寬**（`src/locations.js` 完整地址佐證 fallback）：
   路名＋縣市/鄉鎮佐證通過時，門牌主號相同、之號不衝突即接受
   （客人「2之11號」 vs Google 回「2號」/street_number=2、
   或拆成 street_number＋subpremise）。主號不同、或雙方都有之號
   但不同，仍拒絕，不接受完全不同地址。
2. **失敗快取縮短**（`src/api-cache.js`）：
   `LOCATION_FAILURE_TTL_MS` 1 小時 → 5 分鐘，客人修正/重傳
   很快能重試，不再被舊失敗擋住。

版號同步 5.11.4（package、server version、後台標題、測試斷言）。

## 測試

新增 `test/v5114-house-number-relax.test.js`（虛構同型地址）：
主號-only、無村名 formatted、exact 之號、拆 subpremise 接受；
主號不同、之號衝突、路名不同、鄉鎮不同仍拒絕；TTL=5 分鐘。
`npm test` **838/838 全過**（v5.11.3 為 835，新增 3 項）。
