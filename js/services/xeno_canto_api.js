import { getXenoCantoApiKey } from "./settings_service.js"
import { fetchJsonCached } from "./cache_service.js"

const BASE = "https://xeno-canto.org/api/3"
const TTL = 24 * 60 * 60 * 1000

async function apiFetch(url) {
  return fetchJsonCached(url, TTL)
}

const QUALITY_RANK = { A: 0, B: 1, C: 2, D: 3, E: 4 }

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function recordingCoords(rec) {
  const lat = parseFloat(rec.lat ?? rec.latitude)
  const lng = parseFloat(rec.lng ?? rec.lon ?? rec.longitude)
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

function proximityTier(rec) {
  if (rec.distanceKm == null) return 3
  if (rec.distanceKm < 500)  return 0
  if (rec.distanceKm < 2000) return 1
  return 2
}

function queryUrl(query, apiKey) {
  return `${BASE}/recordings?query=${encodeURIComponent(query)}&page=1&per_page=100&key=${apiKey}`
}

// API v3's `file` is a /download URL with Content-Disposition: attachment,
// which browsers can refuse to play cross-origin. Xeno-canto also serves a
// direct MP3 at /sounds/uploaded/<uploader>/<file-name>.mp3; derive it from
// the spectrogram URL (which contains the uploader folder) and file-name.
function recordingPlayUrl(rec) {
  const fileName = String(rec["file-name"] || "").trim()
  const sono = rec.sono || {}
  const sonoUrl = sono.small || sono.med || sono.large || sono.full || ""
  const match = String(sonoUrl).match(/\/spectrograms\/([^/]+)\//)
  if (fileName && match) {
    const base = fileName.replace(/\.[^.]+$/, "")
    if (base) {
      return `https://xeno-canto.org/sounds/uploaded/${match[1]}/${encodeURIComponent(base + ".mp3")}`
    }
  }
  return rec.file || ""
}

export async function getSounds(sciName, coords = null) {
  const apiKey = getXenoCantoApiKey()
  if (!apiKey) throw new Error("Xeno-canto API key not set in Settings.")
  const baseParts = [`sp:"${sciName}"`, `q:">D"`]

  // Always fetch the global top 100; when we have a location also query
  // a ~1° (~111 km) bounding box so genuinely nearby recordings are
  // included even for species with thousands of global recordings.
  const queries = [baseParts.join(" ")]
  if (coords) {
    const lat = parseFloat(coords.lat)
    const lng = parseFloat(coords.lng)
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const d = 1
      const latMin = Math.max(-90, lat - d).toFixed(4)
      const latMax = Math.min(90, lat + d).toFixed(4)
      const lonMin = Math.max(-180, lng - d).toFixed(4)
      const lonMax = Math.min(180, lng + d).toFixed(4)
      queries.push([...baseParts, `box:${latMin},${lonMin},${latMax},${lonMax}`].join(" "))
    }
  }

  const responses = await Promise.all(queries.map(async (q, i) => {
    try {
      return await apiFetch(queryUrl(q, apiKey))
    } catch (e) {
      if (i === 0) throw e
      return { recordings: [] }
    }
  }))

  const byId = new Map()
  for (const data of responses) {
    for (const rec of (data.recordings || [])) {
      const key = rec.id ?? rec.file ?? `${rec.rec}|${rec.date}|${rec.loc}`
      if (!byId.has(key)) byId.set(key, rec)
    }
  }

  const userLat = coords ? parseFloat(coords.lat) : null
  const userLng = coords ? parseFloat(coords.lng) : null
  const recordings = [...byId.values()].map(rec => {
    const c = recordingCoords(rec)
    const distanceKm = (c && Number.isFinite(userLat) && Number.isFinite(userLng))
      ? haversineKm(userLat, userLng, c.lat, c.lng)
      : null
    return { ...rec, distanceKm, playUrl: recordingPlayUrl(rec) }
  })

  return { recordings }
}

// Bird vocal activity in a ~3° box around a location for one month.
// Returns species aggregated by Xeno-canto recording type.
export async function getBirdVocalizationsNearby({ lat, lng, month, radiusDeg = 1.5 } = {}) {
  const apiKey = getXenoCantoApiKey()
  if (!apiKey) throw new Error("Xeno-canto API key not set in Settings.")
  if (lat == null || lng == null) return { song: [], call: [] }
  const d = radiusDeg
  const latMin = Math.max(-90, lat - d).toFixed(4)
  const latMax = Math.min(90, lat + d).toFixed(4)
  const lonMin = Math.max(-180, lng - d).toFixed(4)
  const lonMax = Math.min(180, lng + d).toFixed(4)
  const query = `box:${latMin},${lonMin},${latMax},${lonMax} month:${month} grp:birds`
  const data = await apiFetch(queryUrl(query, apiKey))
  const song = new Map()
  const call = new Map()
  const add = (map, rec, sci) => {
    const key = sci.toLowerCase()
    let entry = map.get(key)
    if (!entry) {
      entry = { sciName: sci, commonName: rec.en || sci, count: 0, latest: "" }
      map.set(key, entry)
    }
    entry.count++
    if (rec.date && rec.date > entry.latest) entry.latest = rec.date
  }
  for (const rec of (data.recordings || [])) {
    const sci = `${rec.gen || ""} ${rec.sp || ""}`.trim()
    if (!sci) continue
    const typeText = String(rec.type || "").toLowerCase()
    if (/\bsong\b/.test(typeText)) add(song, rec, sci)
    if (/\bcall\b/.test(typeText)) add(call, rec, sci)
  }
  const toList = (map) => [...map.values()].sort((a, b) => b.count - a.count)
  return { song: toList(song), call: toList(call) }
}

export function sortRecordings(recordings, mode = "best") {
  const quality = (r) => QUALITY_RANK[r.q] ?? 9
  const dist = (r) => r.distanceKm ?? Infinity
  const time = (r) => {
    const t = Date.parse(r.date)
    return Number.isFinite(t) ? t : -Infinity
  }
  const list = [...recordings]
  if (mode === "distance") {
    list.sort((a, b) => (dist(a) - dist(b)) || (quality(a) - quality(b)))
  } else if (mode === "quality") {
    list.sort((a, b) => (quality(a) - quality(b)) || (dist(a) - dist(b)))
  } else if (mode === "recent") {
    list.sort((a, b) => (time(b) - time(a)) || (quality(a) - quality(b)) || (dist(a) - dist(b)))
  } else {
    // Best match: quality rank + rough proximity tier
    list.sort((a, b) => {
      const sA = quality(a) + proximityTier(a)
      const sB = quality(b) + proximityTier(b)
      return (sA - sB) || (dist(a) - dist(b)) || (quality(a) - quality(b))
    })
  }
  return list
}
