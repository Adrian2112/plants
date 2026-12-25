import { fetchJsonCached } from "./cache_service.js"
import { getActivePlaceIds } from "./place_service.js"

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

// Establishment means (native / endemic / introduced) for the active
// location, matched against iNat's place checklists on the taxon.
export async function getTaxonEstablishment(taxonId) {
  try {
    const data = await apiFetch(`${BASE}/taxa/${taxonId}?locale=en`)
    const taxon = data.results?.[0]
    if (!taxon) return null
    const placeIds = await getActivePlaceIds()
    if (!placeIds.length) return null
    const listed = taxon.listed_taxa || []
    for (const placeId of placeIds) {
      const hit = listed.find(x => x && x.establishment_means && x.place && Number(x.place.id) === Number(placeId))
      if (hit) {
        return {
          means: String(hit.establishment_means).toLowerCase(),
          place: hit.place.display_name || hit.place.name || "",
        }
      }
    }
    return null
  } catch {
    return null
  }
}

export async function getHistogram(taxonId, termId, termValueId, { lat, lng, radius } = {}) {
  let url = `${BASE}/observations/histogram?taxon_id=${taxonId}&date_field=observed&interval=month_of_year`
  if (termId) url += `&term_id=${termId}`
  if (termValueId) url += `&term_value_id=${termValueId}`
  if (lat != null && lng != null) url += `&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 200}`
  const data = await apiFetch(url)
  return data.results.month_of_year
}

const ANNOTATION_LABELS = {
  "1|2": "Adult", "1|3": "Teneral", "1|4": "Pupa", "1|5": "Nymph",
  "1|6": "Larva", "1|7": "Egg", "1|8": "Juvenile", "1|16": "Subadult",
  "9|10": "Male", "9|11": "Female",
  "12|13": "Flowering", "12|14": "Fruiting", "12|15": "Budding",
  "36|37": "Leaf Buds", "36|38": "Green Leaves", "36|39": "Colored Leaves", "36|40": "No Leaves",
}

function observationAnnotationLabels(obs) {
  const labels = []
  for (const a of (obs.annotations || [])) {
    let attr = a.controlled_attribute_id ?? a.term_id
    let val = a.controlled_value_id ?? a.term_value_id
    if ((attr == null || val == null) && typeof a.concatenated_attr_val === "string") {
      const [x, y] = a.concatenated_attr_val.split("|")
      attr = attr ?? x
      val = val ?? y
    }
    const label = ANNOTATION_LABELS[`${attr}|${val}`]
    if (label && !labels.includes(label)) labels.push(label)
  }
  return labels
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
    const annotations = observationAnnotationLabels(obs)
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
        annotations,
      })
    }
  }
  return { photos, totalResults: data.total_results, obsCount: data.results.length, page }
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

// Other species commonly misidentified as this species, from iNaturalist
// actual identification disagreements, scoped to the area when available.
export async function getSimilarSpecies(taxon, { lat, lng, radius, limit = 4 } = {}) {
  const params = new URLSearchParams({ taxon_id: taxon.id, per_page: String(Math.max(limit * 3, 12)) })
  if (lat != null && lng != null) {
    params.set("lat", r2(lat))
    params.set("lng", r2(lng))
    // Misidentification counts need a regional sample; a tight local
    // radius yields only singletons.
    params.set("radius", Math.max(radius ?? 50, 500))
  }
  const data = await apiFetch(`${BASE}/identifications/similar_species?${params.toString()}`)
  const results = (data.results || []).filter(r => r.taxon && r.taxon.id !== taxon.id && r.count > 0)
  return results.slice(0, limit)
}

export async function getNearbySpeciesForMonth({ lat, lng, radius, month, locale = "en", perPage = 500, taxonId } = {}) {
  if (lat == null || lng == null) return []
  let url = `${BASE}/observations/species_counts?per_page=${perPage}&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}&month=${month}`
  if (taxonId != null) url += `&taxon_id=${taxonId}`
  const data = await apiFetch(url)
  const results = data.results || []
  results.totalResults = data.total_results ?? results.length
  return results
}

// Species observed nearby during a month with a phenology annotation
// (e.g. Flowering = term 12/13, Fruiting = 12/14, Green Leaves = 36/38).
export async function getPhenologySpecies({ lat, lng, radius, month, termId, termValueId, locale = "en", perPage = 500, taxonId } = {}) {
  if (lat == null || lng == null) return []
  let url = `${BASE}/observations/species_counts?per_page=${perPage}&locale=${locale}&lat=${r2(lat)}&lng=${r2(lng)}&radius=${radius ?? 50}&month=${month}`
  if (termId != null) url += `&term_id=${termId}&term_value_id=${termValueId}`
  if (taxonId != null) url += `&taxon_id=${taxonId}`
  const data = await apiFetch(url)
  const results = data.results || []
  results.totalResults = data.total_results ?? results.length
  return results
}

const RECENT_TTL = 5 * 60 * 1000 // "recent" uploads shouldn't sit in cache for 24h

// Individual observations within map bounds (for close-up map pins).
export async function getObservationsInBounds({ taxonId, swlat, swlng, nelat, nelng, perPage = 100, locale = "en", qualityGrade = "research" } = {}) {
  const r3 = (n) => Math.round(n * 1000) / 1000
  let url = `${BASE}/observations?taxon_id=${taxonId}&swlat=${r3(swlat)}&swlng=${r3(swlng)}&nelat=${r3(nelat)}&nelng=${r3(nelng)}&per_page=${perPage}&photos=true`
  if (qualityGrade) url += `&quality_grade=${qualityGrade}`
  url += `&order_by=observed_on&order=desc&locale=${locale}`
  const data = await apiFetch(url)
  return { observations: data.results || [], total: data.total_results ?? 0 }
}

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
