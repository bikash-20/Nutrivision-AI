/**
 * Hybrid Live Price Scraper Client with Strict Timeout, Batch Support & Fallback.
 *
 * Calls the backend `/api/market/price` or `/api/market/prices/batch` endpoints
 * (backed by Redis cache + per-domain circuit breaker + multi-stage scraper).
 * If blocked, offline, or timed out, falls back cleanly to local `resolveMarketPrice`.
 */

import { resolveMarketPrice } from './marketPrices';
import { getSession } from './auth';
import { getApiBase } from './config';

export interface LivePriceResult {
  item_name_en: string;
  item_name_bn?: string | null;
  price_bdt: number;
  unit: string;
  normalized_price_per_kg?: number | null;
  is_live_price: boolean;
  source: string;
  cached?: boolean;
}

const SCRAPER_TIMEOUT_MS = 6000;
const BATCH_TIMEOUT_MS = 12000;

// In-memory cache to keep UI snappy and prevent duplicate hits
const priceCache = new Map<string, LivePriceResult>();

function makeLocalFallback(query: string): LivePriceResult {
  const fallback = resolveMarketPrice(query, 1000);
  return {
    item_name_en: query,
    item_name_bn: fallback.name_bn,
    price_bdt: fallback.unitPrice,
    unit: fallback.unitLabel,
    is_live_price: false,
    source: 'TCB/DAM Benchmark (bd_market_prices.json)',
  };
}

/**
 * Fetch real-time grocery price for a Bangladeshi item with strict timeout & fallback.
 */
export async function fetchLivePrice(
  itemNameEn: string,
  itemNameBn?: string,
): Promise<LivePriceResult> {
  const query = (itemNameEn || itemNameBn || '').trim();
  if (!query) {
    return {
      item_name_en: 'Unknown',
      price_bdt: 0,
      unit: '1 kg',
      is_live_price: false,
      source: 'Invalid Query',
    };
  }

  const cacheKey = query.toLowerCase();
  if (priceCache.has(cacheKey)) {
    return priceCache.get(cacheKey)!;
  }

  const fallbackResult = makeLocalFallback(query);

  if (getSession()?.localOnly || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    priceCache.set(cacheKey, fallbackResult);
    return fallbackResult;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SCRAPER_TIMEOUT_MS);

  try {
    const cleanQuery = query.replace(/\(.*?\)/g, '').trim() || query;
    const params = new URLSearchParams({ q: cleanQuery });
    if (itemNameBn) params.append('name_bn', itemNameBn);
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/market/price?${params.toString()}`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = (await res.json()) as LivePriceResult;
      if (data && typeof data.price_bdt === 'number' && data.price_bdt > 0) {
        priceCache.set(cacheKey, data);
        return data;
      }
    }
  } catch {
    // Graceful fallback — never stall the UI
  } finally {
    clearTimeout(timeoutId);
  }

  return fallbackResult;
}

/**
 * Resolve multiple grocery prices in a single batched backend call.
 * Eliminates N+1 HTTP request storms on the Grocery screen.
 */
export async function fetchBatchLivePrices(
  items: Array<{ name: string; name_bn?: string }>,
): Promise<Record<string, LivePriceResult>> {
  const output: Record<string, LivePriceResult> = {};
  const toFetch: Array<{ originalKey: string; q: string; name_bn?: string }> = [];
  const seenKeys = new Set<string>();

  for (const it of items) {
    const raw = (it.name || it.name_bn || '').trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (priceCache.has(key)) {
      output[key] = priceCache.get(key)!;
      continue;
    }
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const cleanQuery = raw.replace(/\(.*?\)/g, '').trim() || raw;
    toFetch.push({ originalKey: key, q: cleanQuery, name_bn: it.name_bn });
  }

  if (toFetch.length === 0) return output;

  if (getSession()?.localOnly || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    for (const item of toFetch) {
      const fb = makeLocalFallback(item.q);
      priceCache.set(item.originalKey, fb);
      output[item.originalKey] = fb;
    }
    return output;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);

  try {
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/market/prices/batch`, {
      method: 'POST',
      signal: controller.signal,
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        items: toFetch.map((i) => ({ q: i.q, name_bn: i.name_bn })),
      }),
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = (await res.json()) as { results?: Record<string, LivePriceResult> };
      if (data && data.results && typeof data.results === 'object') {
        const resultsMap = data.results;
        for (const item of toFetch) {
          const hit = resultsMap[item.q.toLowerCase()] ?? resultsMap[item.originalKey];
          if (hit && typeof hit.price_bdt === 'number' && hit.price_bdt > 0) {
            priceCache.set(item.originalKey, hit);
            output[item.originalKey] = hit;
          } else {
            output[item.originalKey] = makeLocalFallback(item.q);
          }
        }
        return output;
      }
    }
  } catch {
    // Graceful fallback to individual endpoint below
  } finally {
    clearTimeout(timeoutId);
  }

  // Fallback to individual fetchLivePrice calls (compatible with single-item mocks or older servers)
  await Promise.all(
    toFetch.map(async (item) => {
      output[item.originalKey] = await fetchLivePrice(item.q, item.name_bn);
    }),
  );
  return output;
}
