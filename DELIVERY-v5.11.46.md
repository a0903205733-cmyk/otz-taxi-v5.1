# v5.11.46 目前位置上車顯示反查地址（未部署）

根因：客人頁用目前位置時，上車明細填「目前位置」，縣市下拉殘值（屏東縣）
被後端拼成「屏東縣目前位置」；computeGuestQuote 只排除恰好等於「目前位置」，
於是把假地址當標籤傳給 validateCoordinates，蓋掉 reverse geocode 反查地址，
派單上車顯示「屏東縣目前位置」，需求行還重複「目前位置」。

修復（三層）：
- 前端 collectInput：目前位置時不送 pickup_county/district 殘值。
- 後端 guest composeGuestLocation：明細為泛稱（目前位置等）或「縣市＋目前位置」
  一律正規化為「目前位置」，不拼縣市。
- server computeGuestQuote：標籤以「目前位置」結尾一律不當標籤。
- locations validateCoordinates：泛稱標籤不蓋反查地址；反查顯示去郵遞區號/
  「台灣」前綴並簡轉繁；真地標名（如東港碼頭）仍保留。
- 派單 compactDispatchDetails：上車方式目前位置不再進需求行。

測試：新增 test/v51146-current-location-label.test.js（3 案，mock fetch，
未真呼叫 Google）；v544 舊斷言更新為清理後顯示。npm test 全過 exit 0。
未部署，等 parent SSH push；部署後需活測目前位置叫車派單上車為反查地址。
