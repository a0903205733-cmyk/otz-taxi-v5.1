// Google Maps API 結果的 in-memory 快取，省 Places/Directions 額度。
// 只存在記憶體：不寫 DB、不寫 log 內容（key 含客人查詢字串，絕不輸出）。
// Railway 重啟清空可接受，冷啟動後重新累積。

export const LOCATION_CACHE_MAX = 2000;
export const ROUTE_CACHE_MAX = 2000;
export const LOCATION_SUCCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 地標座標不變
export const LOCATION_FAILURE_TTL_MS = 5 * 60 * 1000; // v5.11.4：失敗只擋 5 分鐘，客人修正/重傳能很快重試
export const ROUTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// 營運開關：Railway 設 OTZ_API_CACHE=off 可即時停用快取（例如懷疑快取到
// 錯誤地點時），不用改程式重新部署。測試預設關閉，避免同查詢換 mock 互相干擾。
export function apiCacheEnabled() {
  return process.env.OTZ_API_CACHE !== "off";
}

// LRU + TTL：Map 插入順序即使用順序，命中時移到尾端，超過上限淘汰最舊。
export class LruTtlCache {
  constructor({ max = 2000, now = () => Date.now() } = {}) {
    this.max = max;
    this.now = now;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.entries.size > this.max) {
      this.entries.delete(this.entries.keys().next().value);
    }
  }

  clear() {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }

  get size() {
    return this.entries.size;
  }
}

// 查詢字串正規化：NFKC 統一全半形、去空白、臺→台、小寫，
// 讓「東港 鎮海宮」「東港鎮海宮」「東港鎮海宮 」命中同一筆。
export function normalizeCacheKey(value) {
  return String(value || "").normalize("NFKC").replace(/臺/gu, "台")
    .replace(/\s+/gu, "").toLowerCase();
}
