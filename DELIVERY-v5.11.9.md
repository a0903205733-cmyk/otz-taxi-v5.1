# OTZ v5.11.9 地址候選清單挑選（不再只拿 Google 第一筆）

案例：客人「…三多四路106之13號」，Google 地圖 App 搜尋列出
106之16號（第一筆）與 106之13號（第二筆）讓人挑；機器人呼叫
Geocoding API 只拿第一筆判定，正確筆排第二也被擋/誤用別之號。

## 改動（src/locations.js）
- Geocoding 同一次回應的全部 results 逐筆比對，不增加 API 呼叫
  次數（快取規則不變：成功 30 天、失敗 5 分鐘）。
- 嚴格比對（matchesAddress＋服務範圍）掃全部候選：門牌完全符合
  者唯一即選它，排第幾筆都行；完全符合多筆不同 place_id 仍
  歧義拒絕（客人頁 relaxed 除外）。
- 完整地址 fallback 同步改候選挑選：全部候選逐筆佐證
  （路名/鄉鎮/主號），門牌完全符合（formatted 含完整門牌、
  street_number 精確、或主號＋subpremise 拆分精確）優先；
  無完全符合才退回主號相同、之號不同放寬（v5.11.8 規則，
  多筆取 Google 排名最前，訂單保留客人原始地址）。
- 客人頁 relaxed 地址計分：門牌完全符合（+6）高於主號相同
  （+3），正確筆排後面也贏。
- Places Text Search 本已多候選排名挑選，補上選中筆 diagnostics。
- diagnostics 新增：provider_result_count（回應筆數）、
  provider_candidate_count（佐證/合格候選數）、
  provider_exact_candidate_count、provider_selected_index
  （選中第幾筆，失敗為 null）、provider_selected_match
  （exact / main_number）；失敗另附 provider_candidate_addresses
  （前 5 筆 formatted），檢討直接看得到候選清單。
- 未做鄉鎮疊加處理（使用者否決）。

## 測試
- 新增 test/v5119-address-candidates.test.js（8 項，虛構地址）：
  之號不同第一筆＋完全符合第二筆選第二筆且只呼叫一次 API；
  partial 候選 exact 第二筆勝出；主號錯誤第一筆＋exact 第二筆；
  無 exact 退回主號放寬保留原文；兩筆 exact 不同 place_id 歧義
  拒絕；客人頁 relaxed exact 優先；失敗 diagnostics 候選清單。
- 更新舊預期：locations.test.js「不可跳選第二筆」改為挑 exact
  第二筆；v5113 移除 firstMismatchingSecondExact 拒絕案例。
- npm test 856/856 全過。

## 改動檔案（push 用）
src/locations.js、src/server.js（版號）、public/admin/index.html
（版號）、package.json、package-lock.json、test/locations.test.js、
test/v5113-address-validation-loop.test.js、
test/v5119-address-candidates.test.js、舊測試版號同步 5.11.9、
DELIVERY-v5.11.9.md
