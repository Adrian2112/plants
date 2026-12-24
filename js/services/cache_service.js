const DEFAULT_TTL = 24 * 60 * 60 * 1000
// Shared with sw.js (API_CACHE) so the app cache and the service-worker
// cache hold the same entries and never fight over quota.
const CACHE_NAME = "plantscope-api-v1"
const MAX_ENTRIES = 200

const memory = new Map() // url -> { data, ts }
const inflight = new Map() // url -> Promise (dedupe concurrent fetches)

function cacheStorageAvailable() {
  try { return typeof caches !== "undefined" } catch { return false }
}

/**
 * Fetch JSON with a persistent cache: memory -> Cache Storage -> network.
 * Works with or without a controlling service worker.
 * Falls back to a stale cached copy if the network fails.
 */
export async function fetchJsonCached(url, ttl = DEFAULT_TTL) {
  const now = Date.now()

  const mem = memory.get(url)
  if (mem && now - mem.ts < ttl) return mem.data
  if (inflight.has(url)) return inflight.get(url)

  const promise = (async () => {
    let stale = null

    if (cacheStorageAvailable()) {
      try {
        const cache = await caches.open(CACHE_NAME)
        const hit = await cache.match(url, { ignoreVary: true })
        if (hit) {
          const ts = parseInt(hit.headers.get("x-cached-at") || "0")
          const data = await hit.clone().json()
          if (ts && Date.now() - ts < ttl) {
            memory.set(url, { data, ts })
            return data
          }
          stale = { data, ts }
        }
      } catch { /* fall through to network */ }
    }

    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`API error ${res.status}`)
      const clone = res.clone()
      const data = await res.json()
      const ts = Date.now()
      memory.set(url, { data, ts })
      if (cacheStorageAvailable()) {
        try {
          const body = await clone.arrayBuffer()
          const headers = new Headers()
          for (const [k, v] of clone.headers) {
            if (k !== "content-encoding" && k !== "content-length") headers.set(k, v)
          }
          headers.set("x-cached-at", String(ts))
          const stamp = new Response(body, { status: clone.status, statusText: clone.statusText, headers })
          const cache = await caches.open(CACHE_NAME)
          await cache.put(url, stamp)
          trimCache(cache).catch(() => {})
        } catch { /* caching is best-effort */ }
      }
      return data
    } catch (e) {
      if (stale) return stale.data
      throw e
    }
  })()

  inflight.set(url, promise)
  try {
    return await promise
  } finally {
    inflight.delete(url)
  }
}

async function trimCache(cache) {
  const keys = await cache.keys()
  if (keys.length > MAX_ENTRIES) {
    await cache.delete(keys[0])
  }
}

/** Delete every entry in the shared API cache (used by "Refresh cache"). */
export async function clearApiCache() {
  memory.clear()
  if (!cacheStorageAvailable()) return
  try { await caches.delete(CACHE_NAME) } catch {}
}

// --- Legacy session helpers (kept for compatibility) ---

export function getCached(key) {
  try {
    const raw = sessionStorage.getItem(`ps_cache_${key}`)
    if (!raw) return null
    const { data, expires } = JSON.parse(raw)
    if (Date.now() > expires) {
      sessionStorage.removeItem(`ps_cache_${key}`)
      return null
    }
    return data
  } catch {
    return null
  }
}

export function setCache(key, data, ttl = DEFAULT_TTL) {
  try {
    sessionStorage.setItem(`ps_cache_${key}`, JSON.stringify({
      data,
      expires: Date.now() + ttl,
    }))
  } catch {
    clearExpired()
  }
}

function clearExpired() {
  const now = Date.now()
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const key = sessionStorage.key(i)
    if (!key?.startsWith("ps_cache_")) continue
    try {
      const { expires } = JSON.parse(sessionStorage.getItem(key))
      if (now > expires) sessionStorage.removeItem(key)
    } catch {
      sessionStorage.removeItem(key)
    }
  }
}
