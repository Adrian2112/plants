import { getActiveCoords, getLocationName } from "./location_service.js"
import { fetchJsonCached } from "./cache_service.js"

const PLACE_TTL = 7 * 24 * 60 * 60 * 1000

function parseLocation(loc) {
  if (!loc) return null
  const [lat, lng] = String(loc).split(",").map(Number)
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

const reverseCache = new Map()

async function reverseGeocodeParts(coords) {
  const key = `${coords.lat}|${coords.lng}`
  if (reverseCache.has(key)) return reverseCache.get(key)
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${coords.lat}&lon=${coords.lng}`
    const data = await fetchJsonCached(url, PLACE_TTL)
    const a = data.address || {}
    const parts = [
      a.city || a.town || a.village || a.municipality || a.county,
      a.state,
      a.country,
    ].filter(Boolean)
    reverseCache.set(key, parts)
    return parts
  } catch {
    reverseCache.set(key, [])
    return []
  }
}

/**
 * Resolve the active location to iNat place ids, most specific first:
 * [city/state, ..., country, continent]
 */
export async function getActivePlaceIds() {
  const coords = getActiveCoords()
  const storedName = getLocationName()
  let parts = storedName ? String(storedName).split(",").map(s => s.trim()).filter(Boolean) : []
  if (!parts.length && coords) parts = await reverseGeocodeParts(coords)
  if (!parts.length) return []

  for (const part of parts) {
    try {
      const url = `https://api.inaturalist.org/v1/places/autocomplete?q=${encodeURIComponent(part)}&per_page=10`
      const data = await fetchJsonCached(url, PLACE_TTL)
      const candidates = (data.results || []).filter(p =>
        p.id &&
        p.admin_level != null &&
        Array.isArray(p.ancestor_place_ids) &&
        p.ancestor_place_ids.length
      )
      if (!candidates.length) continue

      let best = candidates[0]
      if (coords) {
        let bestDist = Infinity
        for (const p of candidates) {
          const c = parseLocation(p.location)
          if (!c) continue
          const d = haversineKm(coords.lat, coords.lng, c.lat, c.lng)
          if (d < bestDist) { bestDist = d; best = p }
        }
      }
      const ids = [...(best.ancestor_place_ids || []), best.id]
      return ids.filter((v, i, arr) => v != null && arr.indexOf(v) === i).reverse()
    } catch { /* try next location part */ }
  }
  return []
}
