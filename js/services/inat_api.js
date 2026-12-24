import { fetchJsonCached } from "./cache_service.js"

const BASE = "https://api.inaturalist.org/v1"

// Drop the old localStorage blob cache (it overflowed the ~5MB quota with
// full 500-species responses and silently stopped persisting).
try { localStorage.removeItem("plantscope_apicache") } catch {}

async function apiFetch(url) {
  return fetchJsonCached(url)
}

// Round coordinates so tiny GPS jitter doesn't change the cache key
// between launches (which would force a refetch).
const r2 = (n) => Math.round(n * 100) / 100

export async function searchTaxa(query, locale = "en") {
  let url = `${BASE}/taxa/autocomplete?q=${encodeURIComponent(query)}&per_page=8&locale=${locale}`
  const data = await apiFetch(url)
  return data.results
}

export async function getTaxon(id, locale = "en") {
  const data = await apiFetch(`${BASE}/taxa/${id}?locale=${locale}`)
  return data.results[0]
}

export async function getLocalizedName(taxonId, locale) {
  const taxon = await getTaxon(taxonId, locale)
  return taxon?.preferred_common_name || null
}

export async function getHistogram(taxonId, termId, termValueId, { lat, lng, radius } = {}) {
  let url = `${BASE}/observations/histogram?taxon_id=${taxonId}&date_field=observed&interval=month_of_year`
  if (termId) url += `&term_id=${termId}`
  if (termValueId) url += `&term_value_id=${termValueId}`
  if (lat != null && lng != null) url += `&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 200}`
  const data = await apiFetch(url)
  return data.results.month_of_year
}

export async function getObservationPhotos(taxonId, { termId, termValueId, page = 1, perPage = 30, lat, lng, radius, userLogin, qualityGrade = "research" } = {}) {
  let url = `${BASE}/observations?taxon_id=${taxonId}&photos=true&per_page=${perPage}&page=${page}&order_by=votes`
  if (qualityGrade) url += `&quality_grade=${qualityGrade}`
  if (termId) url += `&term_id=${termId}`
  if (termValueId) url += `&term_value_id=${termValueId}`
  if (lat != null && lng != null) url += `&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 200}`
  if (userLogin) url += `&user_login=${encodeURIComponent(userLogin)}`
  const data = await apiFetch(url)
  const photos = []
  for (const obs of data.results) {
    for (const p of obs.photos || []) {
      photos.push({
        id: p.id,
        obsId: obs.id,
        small: p.url?.replace("square", "small"),
        medium: p.url?.replace("square", "medium"),
        large: p.url?.replace("square", "large"),
        attribution: p.attribution,
        observer: obs.user?.login,
        date: obs.observed_on,
        place: obs.place_guess || null,
      })
    }
  }
  return { photos, totalResults: data.total_results, page }
}

/**
 * Pick up to `limit` photos from a ranked (votes-ordered) flat photo list,
 * at most one per observation, preferring photos from different users.
 */
export function pickDiversePhotos(photos, limit = 2) {
  const chosen = []
  const seenObs = new Set()
  const seenUsers = new Set()
  for (const p of photos) {
    if (chosen.length >= limit) break
    if (p.obsId != null && seenObs.has(p.obsId)) continue
    if (p.observer && seenUsers.has(p.observer)) continue
    chosen.push(p)
    if (p.obsId != null) seenObs.add(p.obsId)
    if (p.observer) seenUsers.add(p.observer)
  }
  if (chosen.length < limit) {
    for (const p of photos) {
      if (chosen.length >= limit) break
      if (chosen.includes(p)) continue
      if (p.obsId != null && seenObs.has(p.obsId)) continue
      chosen.push(p)
      if (p.obsId != null) seenObs.add(p.obsId)
    }
  }
  return chosen
}

export async function getUserSpecies(username, { lat, lng, radius, locale = "en" } = {}) {
  let url = `${BASE}/observations/species_counts?user_login=${encodeURIComponent(username)}&per_page=500&locale=${locale}`
  if (lat != null && lng != null) url += `&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 200}`
  const data = await apiFetch(url)
  const sorted = data.results.sort((a, b) => {
    const nameA = a.taxon.preferred_common_name || a.taxon.name
    const nameB = b.taxon.preferred_common_name || b.taxon.name
    return nameA.localeCompare(nameB)
  })
  sorted.totalResults = data.total_results // true count beyond the 500 cap
  return sorted
}

/**
 * ALL species a user has ever observed (no location filter), paginated
 * past the 500-per-page cap. Used for "Seen" badges: a species counts
 * as seen wherever it was uploaded, not only inside the current area.
 */
export async function getUserSpeciesGlobal(username, { locale = "en", maxPages = 10 } = {}) {
  const all = []
  let total = Infinity
  for (let page = 1; page <= maxPages && all.length < total; page++) {
    const data = await apiFetch(`${BASE}/observations/species_counts?user_login=${encodeURIComponent(username)}&per_page=500&page=${page}&locale=${locale}`)
    total = data.total_results ?? 0
    all.push(...(data.results || []))
    if (!data.results?.length) break
  }
  all.totalResults = total
  return all
}

export async function getUserObservationDates(username, { lat, lng, radius } = {}) {
  let url = `${BASE}/observations?user_login=${encodeURIComponent(username)}&per_page=500&order_by=observed_on&order=desc&quality_grade=research`
  if (lat != null && lng != null) url += `&lat=${lat}&lng=${lng}&radius=${radius ?? 200}`
  const data = await apiFetch(url)
  const dates = {}
  for (const obs of data.results) {
    const id = obs.taxon?.id
    if (id && obs.observed_on && !dates[id]) dates[id] = obs.observed_on
  }
  return dates
}

export async function getNearbySpecies({ lat, lng, radius, locale = "en" } = {}) {
  if (lat == null || lng == null) return []
  let url = `${BASE}/observations/species_counts?per_page=500&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}`
  const data = await apiFetch(url)
  const sorted = data.results.sort((a, b) => {
    const nameA = a.taxon.preferred_common_name || a.taxon.name
    const nameB = b.taxon.preferred_common_name || b.taxon.name
    return nameA.localeCompare(nameB)
  })
  sorted.totalResults = data.total_results // true count beyond the 500 cap
  return sorted
}

// Rare/notable birds nearby: iNat Aves species_counts sorted by fewest
// observations in the area. Cached for 24h like other Field Guide data.
export async function getRareNearbyBirds({ lat, lng, radius, locale = "en", perPage = 30 } = {}) {
  if (lat == null || lng == null) return []
  const url = `${BASE}/observations/species_counts?per_page=${perPage}&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}&taxon_id=3&order_by=count&order=asc`
  const data = await apiFetch(url)
  return data.results || []
}

async function speciesInGroup(groupId, { lat, lng, radius, locale = "en" } = {}) {
  const params = new URLSearchParams({ taxon_id: groupId, per_page: "20", locale })
  if (lat != null && lng != null) {
    params.set("lat", r2(lat))
    params.set("lng", r2(lng))
    params.set("radius", radius ?? 50)
  }
  const data = await apiFetch(`${BASE}/observations/species_counts?${params.toString()}`)
  return data.results || []
}

// Similar species for a full taxon view: top species in the same genus
// (nearby when location is available), falling back to the same family.
export async function getSimilarSpecies(taxon, { lat, lng, radius, locale = "en", limit = 4 } = {}) {
  const ancestors = taxon.ancestors || []
  const genusId = taxon.rank === "genus" ? taxon.id : ancestors.find(a => a.rank === "genus")?.id
  const familyId = taxon.rank === "family" ? taxon.id : ancestors.find(a => a.rank === "family")?.id

  const seen = new Set([taxon.id])
  const out = []
  const add = (results) => {
    for (const r of results) {
      if (!r.taxon || seen.has(r.taxon.id)) continue
      seen.add(r.taxon.id)
      out.push(r)
      if (out.length >= limit) return
    }
  }

  if (genusId) {
    try { add(await speciesInGroup(genusId, { lat, lng, radius, locale })) } catch { /* ignore */ }
  }
  if (out.length < 2 && familyId) {
    try { add(await speciesInGroup(familyId, { lat, lng, radius, locale })) } catch { /* ignore */ }
  }
  return out.slice(0, limit)
}

export async function getNearbySpeciesForMonth({ lat, lng, radius, month, locale = "en", perPage = 500 } = {}) {
  if (lat == null || lng == null) return []
  let url = `${BASE}/observations/species_counts?per_page=${perPage}&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}&month=${month}`
  const data = await apiFetch(url)
  const results = data.results || []
  results.totalResults = data.total_results ?? results.length
  return results
}

// Species observed nearby during a month with a phenology annotation
// (e.g. Flowering = term 12/13, Fruiting = 12/14, Green Leaves = 36/38).
export async function getPhenologySpecies({ lat, lng, radius, month, termId, termValueId, locale = "en", perPage = 500 } = {}) {
  if (lat == null || lng == null) return []
  let url = `${BASE}/observations/species_counts?per_page=${perPage}&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}&month=${month}`
  if (termId != null) url += `&term_id=${termId}&term_value_id=${termValueId}`
  const data = await apiFetch(url)
  const results = data.results || []
  results.totalResults = data.total_results ?? results.length
  return results
}

const RECENT_TTL = 5 * 60 * 1000 // "recent" uploads shouldn't sit in cache for 24h

export async function getRecentObservations({ userLogin, perPage = 100 } = {}) {
  if (!userLogin) return []
  const url = `${BASE}/observations?user_login=${encodeURIComponent(userLogin)}&per_page=${perPage}&order_by=observed_on&order=desc&photos=true`
  const data = await fetchJsonCached(url, RECENT_TTL)
  return data.results || []
}

export async function getObservation(id) {
  const data = await apiFetch(`${BASE}/observations/${id}`)
  const result = data.results[0]
  if (!result || !result.taxon) {
    throw new Error("This observation doesn't have a species identification yet.")
  }
  return result.taxon
}
