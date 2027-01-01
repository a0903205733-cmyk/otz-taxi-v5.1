# v5.11.77 交付說明（2027-01-01 每日檢討，未部署）

複製 build-v5.11.76 為 build-v5.11.77 後修復，舊目錄未改。
使用者不在場（排程執行），依規則不部署、不 push，等使用者同意。
版號同步：package.json、package-lock.json、src/server.js 版本欄位、
public/admin/index.html 標題與舊測試版號斷言皆改 5.11.77。

## 發現並修復（純 bug 4 項）

1. 「沒事 好 謝謝😊」在等下車點狀態被當下車地點驗證失敗並轉真人
   → isShortAckText 新增沒事/沒關係/不要緊＋好/謝謝複合致謝
   （整句錨定、句尾 emoji 剝除）歸 ack；handleMapsPickupDestination
   開頭 ack/progress 單則靜默保留 pending（「好/好的」肯定回覆
   例外照常進叫車確認），不計驗證失敗、不轉真人。
2. 「稍等我一下喔/等我一下喔/掃等我一下喔」漏網走 AI＋轉真人
   → classifyNonLocationPhrase 整句錨定＋尾詞/emoji 歸 progress
   單則靜默（掃為稍的語音誤字）；既有「稍等」dispatch 不變。
3. 已有 pending 單一上車點（Maps 連結）時明確新路線被忽略新
   上車點、「從X到這裡」把這裡當下車點
   → parser 新增 resolvePendingPickupRoute 純函式：明確雙邊路線
   以新路線為準不沿用舊 pending；一邊為這裡/那裡等指示詞時
   pending 地點補該邊（下車邊或上車邊）、另一邊用明寫地點。
   server 以 validateRideLocations 雙邊驗證（指示詞邊沿用 pending
   已驗證結果，不重打 Google），驗證失敗依實際失敗邊回覆；
   路由層指示詞下車邊不再清掉 pending。疑問詞下車點、佔位地點
   （我家）、非地點短語、敘事句不算新路線，維持原 pending 流程。
4. 「從義大世界往油廠國小」只抓成單一上車點
   → parseRideRequest 認從X往Y 與安全的 X往Y（兩邊短地點名、
   無敘事/方向詞防呆）拆上下車；問價尾詞與 isFareQuoteInlineRequest、
   isGroupRideRequest 同步認「往」分隔。

## 反方向檢查（真地點/真路線不誤殺）

- 通知路/有間餐廳/鎮海宮不歸 ack/progress；東港到左營高鐵、
  東港到潮州多少錢照常叫車訊號。
- 「沒事，東港到左營高鐵」不整句吞掉，解析為東港→左營高鐵
  （沒事只在帶分隔符且後接路線時剝除）。
- 往前走/一直往前走/客人往左營去了/車子往左營開/方向往左/
  請往前走不誤拆路線。
- pending 一般補下車點、肯定回覆「要叫車」、問價流程既有測試全過。

## 驗證

- 基準：複製未改版 npm test 全過（1087 項，與 v5.11.76 交付一致）。
- 修完：npm test exit 0，1097 項全過（基準 1087＋新增 10，
  test/v51177-daily-review.test.js，已加入 package.json test 鏈）。
- 不動價格、加價、派單、轉真人條件與靜音 5 分鐘；
  未加回連續短語自動暫停。
- 未驗證：線上活測（未部署）；新路線雙邊驗證未打真 Google
  （純函式＋server 接線測試，未燒額度）；AI 實際回覆未打真 API。
