# v5.11.3 修復：完整地址驗證迴圈＋抱怨短語誤判地點（未部署）

狀態：**僅本地準備完成，未部署、未 push、未改線上任何東西。**
使用者不在場，須經核准才可部署。本文件不含客人真實地址；
測試一律使用虛構同型地址（縣市＋鄉鎮＋測試村＋路名＋之號門牌）。

## 背景案例（去識別化）

2026-12-22 18:40–18:46 Asia/Taipei：客人填完整表單，下車為含村名與
「之」門牌的完整地址，機器人連續 4 次回「目前無法確認下車地點」；
客人回「我已經提供完整的了」也被當上車地點解析。

## 根因（本地重現確認）

1. **解析與正規化本身正常**：表單解析、村里、`之`號門牌正規化
   （`8之3號` → `8-3號`）都正確；Google 回 exact＋ROOFTOP 時可通過。
   擋下的是 `src/locations.js` 嚴格比對 `matchesAddress` 的形式門檻：
   `partial_match`、非 `ROOFTOP`（`RANGE_INTERPOLATED` /
   `GEOMETRIC_CENTER`，鄉下地址常見）、泛型 types
   （`establishment`/`point_of_interest`）、或「之」號被拆成
   `street_number`＋`subpremise`，任一即拒絕。既有去村重查
   （withoutVillage retry）走同一嚴格門檻，同樣過不了；
   且重查成功時 query 會遺失村名。失敗結果還會被快取 1 小時，
   客人原樣重傳只會拿到同一個失敗。
2. **表單路徑無失敗計數**：問價路徑 `replyFareQuoteGuidance` 有
   連續失敗計數（第 3 次 AI/轉真人），但表單/路線路徑
   `replyUnverifiedRideGuidance`、單一上車
   `handleSingleAddressPickup`、補下車 `handleMapsPickupDestination`
   都沒有計數，驗證不過就無限回「無法確認地點」擋客人。
3. **抱怨短語被當地點**：「我已經提供完整的了」不在
   `classifyNonLocationPhrase` 非地點短語清單，
   `extractSinglePickupCandidate` 在表單進行中把它當單一上車地點，
   `extractLocationCandidate` 也把它當 place 送驗證。

## 改動（最小修復）

### `src/locations.js`
- 新增完整地址佐證 fallback（`completeAddressFallback`）：客人給
  縣市/鄉鎮（可含村里）＋路名＋門牌（含之號）時，只放寬形式差異
  （partial_match、RANGE_INTERPOLATED/GEOMETRIC_CENTER、泛型 types、
  之號拆 street_number＋subpremise、formatted 省略村里）。
  接受條件全部必須成立：supplied 縣市/鄉鎮、路名、門牌由
  components 精確佐證，formatted 地址本身含 supplied 縣市/鄉鎮與
  門牌，在服務範圍內，第一筆即佐證且無第二筆不同佐證候選
  （不跳選、不接受歧義）。
- 仍拒絕：路名/門牌/鄉鎮任一不符、APPROXIMATE、無門牌 component、
  推測組件（inferred 等）、未解釋的樓層 subpremise、不完整地址
  （無鄉鎮）partial、ZERO_RESULTS。這些交 server 計數轉真人。
- 去村重查成功時保留客人原文（含村里）為 query，派單不遺失村名。
- `extractLocationCandidate` 增加抱怨詞彙拒絕（已經提供/提供完整/
  上面有寫/已經給/不是寫/還要提供等）。

### `src/parser.js`
- `classifyNonLocationPhrase` 新增 `complaint` 類別（整句錨定）：
  我已經提供完整的了／我已經給了／上面有寫／不是寫了嗎／完整的了／
  還要提供什麼／一直叫我提供／為什麼不行等。
- `extractSinglePickupCandidate` 與 `hasExplicitRideSignal`：
  complaint 即使在表單進行中也不當地點/叫車訊號。

### `src/server.js`
- 新增獨立地點驗證失敗計數器 `locationValidationFailureCounts`
  （與問價引導計數分開，避免還沒給地點的引導/純問價累積誤轉真人；
  只計真的提供了地點/地址的驗證失敗）。
- 連續驗證失敗第 2 次起轉真人（`startHumanHandoff`，
  reason `location-validation-unresolved`；問價路徑
  `fare-quote-unresolved`），回覆告知已轉真人、不用再重傳；
  套用於表單/路線、單一上車、補下車、問價驗證失敗四條路徑。
  問價路徑驗證失敗未達 2 次時保留既有 AI 客服層行為。
- 計數重置：驗證成功、新表單流程開始（`rememberPendingRideFormReply`）、
  轉真人後、抱怨轉真人時。計數 key 沿用每日 key（跨日自然重置），
  記憶體內計數，服務重啟歸零（與既有 pending 狀態一致）。
- 抱怨短語在 `handleText` 直接轉真人（reason `location-complaint`），
  清除等補地點的 pending form，回覆「不用再重傳地址了」；
  靜音期間 `classifyMutedText` 歸 `human`，不搶答。
- 版號 5.11.3（package/lock/server health/admin 標題與版號斷言）。

### 測試
- 新增 `test/v5113-address-validation-loop.test.js`（9 項）並加入
  `npm test` 清單：虛構村里＋之號地址在 partial/插值/GEOMETRIC_CENTER/
  泛型 types/省略村里/拆 subpremise 下通過；錯門牌/錯路/錯鄉鎮/
  APPROXIMATE 無門牌/推測組件/歧義/第一筆不符跳選/ZERO/不完整地址
  仍拒絕；去村重查保留原文；抱怨短語永不當地點；表單與問價
  第 2 次失敗轉真人；抱怨句 handleText 轉真人。
- 更新既有政策斷言：partial/插值但全佐證的完整地址改接受
  （locations、ride-validation、v591 嚴格路徑）；門牌不佐證仍擋；
  問價第 2 次驗證失敗轉真人（AI 啟用時亦然）；版號斷言 5.11.3。

## 測試結果

- 修復前基準（build-v5.11.2 複製當下）：`npm test` 828 通過。
- 修復後：`npm test` **835 通過、0 失敗**（含 v593 admin groups）。
- 本地重現腳本確認三個根因與修復前後行為；Google 回應以 mock
  模擬，未打真實 Google API（無金鑰使用、未驗證線上真實回應形狀，
  部署後須以下方方式驗證）。

## 部署後驗證方式（經核准部署後才執行）

1. 健康檢查：`GET /` 顯示 `V5.11.3`、health/version 為 `5.11.3`。
2. 三車隊各傳「我想叫車」應回統一表單（確認未受靜音名單影響）。
3. 用測試帳號傳完整表單：上車東港鎮任一路門牌、下車含村里與
   之號門牌的完整地址（用測試地址，勿用客人地址重測）：
   應通過驗證進報價/待確認，或至少不再連續回「無法確認下車地點」。
4. 故意傳無法驗證的完整地址表單兩次：第 1 次引導補地點，
   第 2 次應回「已轉真人客服…不用再重傳」且後台/靜音名單出現
   handoff（既有機制 3 分鐘自動恢復機器人模式）。
5. 在表單進行中傳「我已經提供完整的了」：應直接轉真人，
   不得回「無法確認上車地點『我已經提供完整的了』」。
6. 回歸抽查：東港到左營高鐵問價、單一上車地標補下車、
   客人頁估價（relaxed 路徑）各一次，確認無退化。
7. 每日檢討觀察 diagnostics：`location_validation_escalated` /
   `location_complaint_escalated` 次數與 `side` 分布；
   若完整地址仍常失敗，看 `reason` 是否為 ZERO_RESULTS/APPROXIMATE
   （該型態本版刻意不放寬，靠轉真人兜底）。

## 風險與未涵蓋

- Google 對該型地址若回 ZERO_RESULTS 或 APPROXIMATE 無門牌，
  本版不放寬接受（避免錯座標估價/派單），改由第 2 次轉真人兜底，
  客人最多被擋 1 次。
- 轉真人沿用既有 handoff 靜音（3 分鐘自動恢復）；真人未及時接手時
  客人 3 分鐘後可再傳表單，計數已重置，不會永久卡死。
- 驗證失敗計數為記憶體＋每日 key：同日相隔很久的兩次無關失敗
  可能累積到第 2 次轉真人；成功驗證/新表單都會重置，影響有限。
