# v5.11.70 左營高鐵站辨識修復（未部署）

## 症狀
2026-12-30 私訊「測試派單／左營高鐵站到東港碼頭」回「測試單尚未建立：請在『測試派單』後提供可辨識的上車地點」。同日「高雄火車站到東港碼頭」也失敗，「小港機場到東港碼頭」成功。

## 根因（線上診斷證據）
「測試單／左營高鐵到東港碼頭」一般流程診斷：alias=true、candidate_count=9、area_match_count=8、name_match_count=5、type_match_count=3、qualified_count=0。別名有命中、名稱與地區都有符合候選，但沒有候選同時通過名稱／地區／類型／門牌四閘門。

Google Places 台灣車站 primaryType 常回 `transportation_service`（新左營別名先前已收此類型），但高鐵左營站別名 types 只有 train_station／transit_station，非別名路徑 PLACE_TYPES 也漏收。名稱、地區、門牌全符合仍被類型閘門擋下。本地以 transportation_service 模擬 Google 回應重現失敗（name_match=1、area_match=1、type_match=0、qualified=0）；高雄火車站重現為 type metadata rejected。

## 修復（src/locations.js）
- PLACE_TYPES 加入 transportation_service（非別名車站如高雄火車站）。
- 高鐵左營站別名 types 加入 transportation_service；resultNames 加「左營站」；門牌接受高鐵路105號／107號（同站區，107 為捷運站址），台鐵新左營站前北路1號仍靠門牌區隔拒絕。
- 屏東車站別名（枋寮／林邊／屏東／潮州／南州／西勢／佳冬）types 同步加入 transportation_service。
- 別名支援 streetAddresses 多門牌選項；診斷加 street_match_count，下次失敗可直接看出卡在哪一閘門。
- 版號同步 5.11.70（src/public/package.json/package-lock.json/舊測試版號斷言含跳脫版）。

## 反方向不變
站前北路1號（新左營）、高鐵左營站租車店、bus_station、parking、台北市地址仍拒絕；一般訂單派正式群組 @All、測試單只派測試群組不 @All、靜音 5 分鐘、價格皆未改。

## 測試
新增 test/v51170-hsr-zuoying-transportation-service.test.js 5 案（transportation_service 左營高鐵站、測試派單路線兩端驗證、107號＋左營站顯示名、高雄火車站、反方向拒絕）。npm test exit 0，1045 pass／0 fail（基準 1040＋新增 5）。

## 未活測
部署後私訊「測試派單／左營高鐵站到東港碼頭」確認測試群組收到且無 @All；一般流程「東港碼頭到左營高鐵站」確認正常報價／確認。注意失敗快取 5 分鐘，部署重啟即清除。
