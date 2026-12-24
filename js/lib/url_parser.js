export function parseInput(input) {
  if (!input || !input.trim()) return null

  const trimmed = input.trim()

  if (/^\d+$/.test(trimmed)) {
    return { type: "taxon_id", value: trimmed }
  }

  const taxonMatch = trimmed.match(/inaturalist\.org\/taxa\/(\d+)/)
  if (taxonMatch) return { type: "taxon_id", value: taxonMatch[1] }

  const obsMatch = trimmed.match(/inaturalist\.org\/observations\/(\d+)/)
  if (obsMatch) return { type: "observation_id", value: obsMatch[1] }

  if (trimmed.includes("inaturalist.org")) {
    return { type: "error", message: "Couldn't parse that iNaturalist URL. Try a taxon or observation link." }
  }

  const merlinMatch = trimmed.match(/(?:merlinbirds\.org|ebird\.org)\/species\/([^?#/]+)/)
  if (merlinMatch) return { type: "merlin_species", value: merlinMatch[1] }

  const wikiMatch = trimmed.match(/\/\/([a-z][a-z-]*?)(?:\.m)?\.wikipedia\.org\/wiki\/([^?#]+)/) ||
    trimmed.match(/wikipedia\.org\/wiki\/([^?#]+)/)
  if (wikiMatch) {
    const hasLang = wikiMatch.length > 2
    const rawTitle = decodeURIComponent(hasLang ? wikiMatch[2] : wikiMatch[1]).replace(/_/g, " ")
    const title = rawTitle.replace(/\s*\([^)]*\)\s*$/, "").trim()
    if (title) return { type: "wikipedia", value: title, lang: hasLang ? wikiMatch[1].split(".")[0] : "en" }
  }

  return { type: "search", value: trimmed }
}

export function getUrlParams() {
  const params = new URLSearchParams(window.location.search)
  const url = params.get("url")
  const taxonId = params.get("taxon_id")

  if (taxonId) return { type: "taxon_id", value: taxonId }
  if (url) return parseInput(url)
  return null
}
