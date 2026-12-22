# OTZ v5.11.8 門牌之號不同接受

案例：客人完整地址「…三多四路106之13號」，Google 回 formatted
「…三多四路106之16號」、street_number 106之16號，被之號不同擋下轉真人。

## 改動（src/locations.js）
- 完整地址佐證 fallback：路名＋鄉鎮市區＋門牌主號相同時，之號不同
  也接受；用 Google 座標估價，訂單/顯示保留客人原始地址文字
  （formattedAddress 改回客人原文，不用別之號覆蓋）。
- 主號不同、路名不同、鄉鎮不同仍拒；formatted 含不同主號門牌仍拒。
- 客人沒給之號時 Google 多出之號仍拒（樓層/戶別不可推測）。
- 客人頁 relaxed 地址同規則（主號相同、之號不同接受、保留原文）。
- 未做鄉鎮疊加處理（使用者否決）。

## 測試
- 新增 test/v5118-sub-number-diff.test.js（3 項，虛構地址）：
  之號不同接受＋保留原文＋Google 座標；主號/路名/鄉鎮不同拒絕。
- 更新 v5114/v5116 舊預期（之號衝突改接受）。
- npm test 848/848 全過。

## 改動檔案（push 用）
src/locations.js、src/server.js（版號）、public/admin/index.html（版號）、
package.json、package-lock.json、test/v5114-house-number-relax.test.js、
test/v5116-formatted-exact-house.test.js、test/v5118-sub-number-diff.test.js、
舊測試版號同步 5.11.8、DELIVERY-v5.11.8.md
