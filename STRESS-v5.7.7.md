# OTZ v5.7.7 大型壓力測試報告（本機 mock）

未部署。不碰正式 DB / Railway / Supabase / Google。
重跑：`node scripts/stress-v577.mjs`（約 90 秒，固定種子可重現）。

## 設定

- 10000 名虛擬司機全台灣同時上線（城市群加權分布）、每人儲值 +100（共 1,000,000）。
- 100000 張訂單分布全台（OTZ 51618 / SYD 23815 / NTR 24567，車資中位 330）。
- 兩模式：burst 同時爆發；spread 100 批 × 1000 單、每批間隔模擬 6 分鐘（總 10 小時）。
- 真實函數：rankDispatchCandidates / walletCanAcceptOrder / rebateForFare /
  makeDispatchOffer / markOfferTried / offerIsActive / evaluateMonitor，
  及 server.js 抽出的 applyWalletTransaction / recordDriverMiss /
  filterNearbyPickupOrders。抽樣驗證 rank 200 單、filter 5000 組，mismatch 0。
- 決策假設：接 50%（2–12 秒）、拒 30%（2–12 秒）、不理 20%（15 秒逾時）；
  行程 20–40 分鐘；客人等 30 分鐘取消；mock ETA 直線 ×1.15–1.65 繞路、35km/h，
  20 分鐘門檻、只驗最近 10 位（照生產）；餘額擋單依訂單車隊回金；
  連續 5 次未接自動下線；完成扣回金（套低消）。
- 候選清單保留最近 100 位（99200 單在 40km 內超過 100 位被截斷，
  截斷造成的 exhausted 與真 exhausted 分開計，見限制）。

## 結果

| 指標 | burst 同時爆發 | spread 分散 10 小時 |
|---|---|---|
| 接單 | 9910（9.91%） | 22933（22.93%） |
| 客人等 30 分鐘取消 | 90090 | 77067 |
| 派單 offer | 285660 | 47884 |
| 拒絕 / 逾時 | 35687 / 18578 | 13935 / 10798 |
| ensure 搜尋次數（含重試） | 826200 | 511101 |
| ETA API 檢查（含接單 bypass） | 296035 | 70908 |
| 同時 pending 峰值 | 100000 | 5539 |
| 同時有效 offer 峰值 | 99253 | 996 |
| 單一司機同時持有 offer 上限 | 995 | 12 |
| 連續 5 未接自動下線司機 | 9327 | 669 |
| 五連未接示警（應發/實發） | 2214 / 2214 | 711 / 711 |
| 回金總額 | 505760 | 949540 |
| 餘額 <=0 司機 | 242 | 8250 |
| settings 鎖操作需求 | 1195945 | 639584 |
| 錯誤（重派/雙派/ETA漏/錢包漏/帳目） | 0 | 0 |

帳目：兩模式 sum(balance = 1,000,000 − 回金總額，逐人餘額與獨立期望值一致，
負餘額 0 人。回金分車隊 burst OTZ 154560 / SYD 164550 / NTR 186650；
spread OTZ 403150 / SYD 266410 / NTR 279980。

即時重派延遲（模擬時間）：拒絕後同瞬間遞補（0ms 模擬延遲，實際 = 處理延遲）；
逾時舊制靠 5 秒掃描，平均多等 2483ms、p95 4751ms；v5.7.7 到期計時器
（另一子任務實作）消除掃描相位，剩處理延遲。100000 個計時器建立+清除
實測 71ms，計時器本身不是瓶頸，觸發後的處理才是。

## 瓶頸（實測微基準 + 容量模型）

1. **settings JSON blob + 全域鎖（主瓶頸）**：10000 司機錢包 blob 4.75MB、
   未接狀態 6.68MB、100000 offer blob 27.19MB，合計約 38.6MB。
   舊版每次鎖操作全表讀取+解析全部 blob 再整包寫回：burst 峰值約
   971ms/op ≈ 1.03 ops/s；spread（offer 約 5000 筆）約 232ms/op ≈ 4.3 ops/s。
   需求 burst 1195945 ops、spread 平均 17.8 ops/s——兩模式都遠超容量，
   佇列無界成長，實際表現為派單延遲數十分鐘起跳而非模擬的即時。
   本版改只讀指定 key 後：burst 約 1.24 ops/s、spread 約 14.5 ops/s
   （樂觀網路假設 15ms/query），spread 仍不足、burst 仍崩潰。
   根治需把錢包/派單/未接狀態拆成 DB 資料表逐列更新（需 migration，
   本版未做，屬架構決策）。
2. **每次 ensure 全掃司機**：listDrivers 10000 列 JSON 4.05MB、解析 30ms，
   rankDispatchCandidates 4.5–6.2ms/次。spread 511101 次搜尋 =
   Supabase 傳輸約 2TB/10 小時量級、單核解析約 4.3 小時。
   本版移除每搜尋重建錢包對照表（4.25ms）與 drivers.find（1.16ms）、
   月費只遍歷有紀錄者、ETA 前 10 位並行（舊版逐一 await 最壞 80 秒/次）。
3. **SSE 廣播**：sendDriverEvent 舊版每事件掃 10000 連線（0.23ms/次），
   本版索引直達。drivers 定位更新舊版廣播全員：10000 司機每 3 秒回報 =
   3333 事件/秒 × 10000 連線，本版只給當事司機+後台。
   order_taken 仍廣播全員（spread 22933 接單 × 10000 = 2.29 億次寫入/10 小時，
   若全員在線），未改語意，列後續。
4. **listOrders 500 上限盲區**：監控/司機列表/收入只看最新 500 筆；
   evaluateMonitor 本身 500 單 6.2ms、100000 單 331ms 且 findings 100001 筆
   逐一處置不可行。本版監控每掃描處置上限 50（critical/最舊優先）、
   派單掃描改查最舊 pending 500 筆（listPendingOrders）+最舊優先，
   消除舊單飢餓。監控仍受 500 上限，列後續。
5. **PostgREST 列數上限**：listDrivers/listCustomers 舊版無分頁，
   超過上限（Supabase 預設 1000）靜默截斷，派單池只剩前段司機。
   本版 range 分頁讀完。
6. **錢包 +100 的數學上限**：spread 回金吃掉 949540/1000000，
   平均每接單回金約 41 元，1000000 總額上限約 24000 單；
   8250 位司機餘額歸零後被擋單（wallet skip 4188 萬次掃描遭遇）。
   接單率低主因是儲值額度而非派單邏輯。burst 則是司機被同時 offer
   淹沒（單人上限 995 張）、接一單後其餘逾時計次，9327 人連續 5 次
   未接自動下線，池子崩潰、494240 餘額 stranded 在離線司機。
   後續可考慮：同一司機同時只持有一張有效 offer（產品決策，未做）。
7. **逐人儲值**：10000 人各 +100 舊版 10000 次鎖寫入。本版新增
   POST /api/admin/wallet/topup-bulk（adminAuth、confirm=true）一次寫入。
8. **同單 ensure 競態**：計時器/拒絕/掃描/監控/接單同時 ensure 同單，
   舊版可能重派給已拒絕者。本版同單序列化（ensureDispatchChains）。
9. 未修：司機定位 3333 次/秒 DB 寫入+後台全 payload 推播；
   GET /api/driver/orders 每輪詢觸發最多 20 次 ensure；
   接單不預扣/凍結回金，餘額檢查與完成扣款間可多接（完成後可扣成負數，
   本模擬因忙碌限制未出現負餘額）；claim 不設 busy（靠 App 設定）。

## 本版修正清單（build-v5.7.7，未部署）

- src/db.js：listDrivers/listCustomers 分頁；getSettingsByKeys 只讀指定 key；
  listPendingOrders 最舊 pending。
- src/server.js：withV570State/withDispatchOffers/withDriverMissState 只讀
  指定 key；findNext 並行 ETA+錢包物件直傳+月費只遍歷紀錄；
  sendDriverEvent 索引；drivers/vehicles ping 定向；掃描最舊優先；
  監控處置上限 50+警示表清理；ETA 快取硬上限 5000；
  同單 ensure 序列化；批次儲值端點。
- src/v570.js：rankDispatchCandidates 接受錢包物件。
- test/v577-stress-fixes.test.js（9 項）；scripts/stress-v577.mjs。
- 五連示警與逾時即時計時器為另一子任務同版實作，本壓測驗證其計數正確性
  （兩模式應發=實發、零重複）與延遲模型。

## 限制（自我檢討）

- 本機 mock：DB/網路延遲為假設值（15/40ms per query），未實測 Railway↔Supabase；
  Google ETA 為 mock 路網，未計配額/費用/失敗率。
- 決策機率、行程時間、客人 30 分鐘取消、城市分布、車資分布皆假設，
  接單率絕對值不可外推；瓶頸量級（blob/鎖/全掃/廣播）與假設較無關。
- 候選截斷最近 100 位：dense 區真實候選更多，exhausted 計數偏保守；
  司機位置靜止（行程後回原地），未模擬移動與定位過期。
- 重試上限每單 5 次（生產掃描/監控吞吐更低，實際重試更少、等待更久）；
  鎖操作為「需求量」，生產實際達成量受容量封頂，差額表現為延遲。
- 未模擬 LINE 群組派單、客人對話、後台操作、App 輪詢頻率。
