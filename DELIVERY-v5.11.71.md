# v5.11.71 左營高鐵站身分閘門修復（未部署）

## 症狀
v5.11.70 部署後 2026-12-30 07:45 私訊「測試派單／左營高鐵站到東港碼頭」仍回「測試單尚未建立」；07:45「高雄左營高鐵站」同樣失敗。小港機場測試單正常派出（OTZ-000404/405）。

## 線上診斷證據
- health 確認線上 v5.11.70 三車隊 configured，排除未部署。
- review 紀錄：07:45 兩則測試派單皆回尚未建立；測試派單路徑原本不存 diagnostics meta，檢討看不到閘門計數（本版補上）。
- batch validate（REVIEW_KEY，6 筆）：左營高鐵站／高雄左營高鐵站 cached 失敗；新查「左營高鐵」「高鐵左營站」皆 not_found、reason=place name mismatch、cached=false；「高雄火車站」reason=place metadata, type or service area rejected；東港碼頭 found。
- 結論：v5.11.70 假設 primaryType=transportation_service 不成立，真實候選類型仍不在清單（或泛型 primaryType）。逐一補類型追不完，改身分閘門。

## 修復（src/locations.js）
- 別名有明確門牌時，名稱精確＋地區＋門牌三閘門全符合即身分證明（score 0.97），未知/未收 primaryType 豁免；明確錯誤類型（restaurant/store/parking/bus_station/bus_stop/car_rental 等）仍拒絕。適用高鐵左營站（高鐵路105/107號）、新左營（站前北路1號）、東隆宮、慈惠醫專。
- 地址完全沒寫門牌時，名稱＋地區＋類型全符合不因門牌缺席被擋（0.96）；地址明寫其他門牌仍區隔（站前北路1號對左營高鐵站仍拒）。
- 車站類型補齊：PLACE_TYPES 與車站別名加 transit_depot／transit_stop／light_rail_station／subway_station；typeIndex 扣分封頂 index 3，避免清單後段類型全符合仍低於門檻。
- 顯示名括號註記剝除（高鐵左營站（四樓））；非別名路徑泛型 primaryType（point_of_interest 等）改看 types 交集，與別名路徑一致（高雄火車站）。
- 版號同步 5.11.71。

## 診斷（src/server.js）
- batch validate 失敗結果附去識別化閘門計數（alias/candidate/area/name/type/street/qualified/best_score/side），不含地址名稱。
- 測試派單驗證失敗存 diagnostics meta，每日檢討可見。

## 反方向不變
站前北路1號（新左營）、高鐵左營站租車店、bus_station、parking、restaurant、car_rental、台北市地址仍拒絕；測試單只派測試群組不 @All、靜音 5 分鐘、價格未改。

## 測試
新增 test/v51171-hsr-zuoying-identity-gate.test.js 6 案（transit_depot/subway/transit_stop/light_rail/未知類型、107號左營站、括號顯示名、門牌缺席、測試派單兩端、高雄火車站兩型、反方向 7 拒）。npm test exit 0，1051 pass／0 fail（基準 1045＋新增 6）。

## 未活測
部署後私訊「測試派單／左營高鐵站到東港碼頭」確認測試群組收到且無 @All；一般流程「東港碼頭到左營高鐵站」確認正常報價。失敗快取 5 分鐘，部署重啟即清除。若仍失敗，batch validate 與 review meta 現在會給閘門計數，可直接定位。
