import { Controller } from "@hotwired/stimulus"
import { parseInput, getUrlParams } from "../lib/url_parser.js"
import { searchTaxa, getTaxon, getObservation } from "../services/inat_api.js"
import { getEbirdSciName } from "../services/ebird_api.js"
import { getPrimaryLanguage, getSecondaryLanguage } from "../services/settings_service.js"

// Fallback for Wikipedia titles iNat search can't match: pull the
// binomial out of the article summary lead, e.g.
// "The great-tailed grackle (Quiscalus mexicanus) is ..."
async function wikipediaSciName(title, lang = "en") {
  try {
    const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`)
    if (!res.ok) return null
    const data = await res.json()
    const m = (data.extract || "").match(/\(([A-Z][a-z]{2,}\s[a-z][a-z-]+)\)/)
    return m ? m[1] : null
  } catch {
    return null
  }
}

export default class extends Controller {
  static targets = ["input", "results", "error", "pasteWrap"]

  connect() {
    this.debounceTimer = null
    this.checkUrlParams(false)
    this.setupStandaloneClipboard()
    this.onVisibilityChange = () => {
      if (document.visibilityState === "visible") this.refreshPasteButton()
    }
    document.addEventListener("visibilitychange", this.onVisibilityChange)
    window.addEventListener("popstate", () => this.checkUrlParams(false))
  }

  disconnect() {
    document.removeEventListener("visibilitychange", this.onVisibilityChange)
  }

  // iOS `webapp://` launches the Home Screen app but drops the query
  // string, so a Shortcut can instead copy the link to the clipboard
  // and open the app; offer a one-tap button to read it.
  isStandalone() {
    return window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true
  }

  setupStandaloneClipboard() {
    this.refreshPasteButton()
  }

  setPasteVisible(visible) {
    // Safari privacy blocks reading the clipboard without a gesture,
    // so the small paste button stays visible in the standalone app
    // and reads the clipboard when tapped.
    this.pasteWrapTargets.forEach(el => { el.hidden = !visible })
  }

  refreshPasteButton() {
    this.setPasteVisible(this.isStandalone() && !getUrlParams())
  }

  extractClipboardLink(text) {
    if (!text) return null
    let raw = String(text).replace(/[\u200b-\u200d\ufeff]/g, "").trim()
    raw = raw.replace(/^PLANTSCOPE:\s*/i, "").trim()
    raw = raw.replace(/^["'<]+|["'>]+$/g, "").trim()
    if (!raw) return null

    // Collect candidates: any http(s) URL in the text, or the whole text
    // (handling percent-encoded URLs and scheme-less domains).
    const candidates = []
    const urlMatches = raw.match(/https?:\/\/[^\s"'<>]+/gi)
    if (urlMatches) candidates.push(...urlMatches)
    else {
      let maybe = raw
      if (!maybe.includes("://")) {
        try {
          const decoded = decodeURIComponent(maybe)
          if (decoded.includes("://")) maybe = decoded
        } catch { /* ignore */ }
      }
      if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(maybe)) maybe = "https://" + maybe
      candidates.push(maybe)
    }

    for (const candidate of candidates) {
      const parsed = parseInput(candidate)
      if (parsed && parsed.type !== "search" && parsed.type !== "error") return candidate
    }
    return null
  }

  async readClipboardText() {
    try {
      const text = await navigator.clipboard.readText()
      if (text && text.trim()) return text
    } catch { /* fall through */ }
    // Rich/URL clipboard items: try the async clipboard read() path.
    try {
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read()
        for (const item of items) {
          for (const type of ["text/plain", "text/uri-list", "text/html"]) {
            if (item.types.includes(type)) {
              const blob = await item.getType(type)
              const text = (await blob.text()).trim()
              if (text) return text
            }
          }
        }
      }
    } catch { /* ignore */ }
    return ""
  }

  async pasteFromClipboard() {
    const text = await this.readClipboardText().catch(() => "")
    if (!text) {
      this.showError("Clipboard is empty. In Shortcuts, add a Text action (Shortcut Input) before Copy to Clipboard.")
      return
    }
    const link = this.extractClipboardLink(text)
    if (!link) {
      this.showError(`Clipboard doesn't contain a supported link: ${text.slice(0, 80)}`)
      return
    }
    const url = new URL(window.location.href)
    url.search = ""
    url.hash = ""
    url.searchParams.set("url", link)
    window.location.href = url.toString()
  }

  get navigateTo() {
    return this.element.dataset.searchNavigateTo || null
  }

  get requiresTaxon() {
    return this.element.dataset.searchRequiresTaxon != null
  }

  // Returns the focused input if it's one of ours, otherwise the visible one
  get activeInput() {
    const focused = this.inputTargets.find(el => el === document.activeElement)
    if (focused) return focused
    return this.inputTargets.find(el => el.offsetParent !== null) ?? this.inputTargets[0]
  }

  // Returns the results dropdown paired with the given input (nearest sibling), or the visible one
  activeResultsFor(input) {
    const idx = this.inputTargets.indexOf(input)
    if (idx !== -1 && this.resultsTargets[idx]) return this.resultsTargets[idx]
    return this.resultsTargets.find(el => el.offsetParent !== null) ?? this.resultsTargets[0]
  }

  get activeResults() {
    return this.activeResultsFor(this.activeInput)
  }

  async checkUrlParams(addToHistory = false) {
    const parsed = getUrlParams()
    console.log("[search] checkUrlParams", { parsed, navigateTo: this.navigateTo, requiresTaxon: this.requiresTaxon, search: window.location.search })
    if (!parsed) {
      if (this.requiresTaxon) {
        console.log("[search] no taxon in URL on taxon page → redirecting home")
        window.location.href = "index.html"
      }
      return
    }
    if (parsed.type === "error") {
      this.showError(parsed.message)
      return
    }
    if (this.navigateTo) {
      try {
        const taxonId = await this.toTaxonId(parsed)
        const originalUrl = new URLSearchParams(window.location.search).get("url")
        const dest = new URL(this.navigateTo, window.location)
        dest.searchParams.set("taxon_id", taxonId)
        if (originalUrl) dest.searchParams.set("url", originalUrl)
        window.location.href = dest.toString()
      } catch (e) {
        this.showError(e.message)
      }
      return
    }
    if (parsed.type === "merlin_species") {
      await this.resolveMerlin(parsed.value)
    } else if (parsed.type === "wikipedia") {
      await this.resolveWikipedia(parsed)
    } else {
      await this.resolve(parsed, addToHistory)
    }
  }

  onInput(event) {
    clearTimeout(this.debounceTimer)
    const input = event.currentTarget
    const value = input.value.trim()
    if (!value) {
      this.clearResults()
      return
    }
    this.debounceTimer = setTimeout(() => this.handleInput(value, input), 300)
  }

  async handleInput(value, input = this.activeInput) {
    const parsed = parseInput(value)
    if (!parsed) return

    if (parsed.type === "error") {
      this.showError(parsed.message)
      return
    }

    if (parsed.type === "search") {
      await this.showAutocomplete(parsed.value, input)
    } else if (parsed.type === "merlin_species") {
      await this.resolveMerlin(parsed.value)
    } else if (parsed.type === "wikipedia") {
      await this.resolveWikipedia(parsed)
    } else if (this.navigateTo) {
      try {
        const taxonId = await this.toTaxonId(parsed)
        window.location.href = `${this.navigateTo}?taxon_id=${taxonId}`
      } catch (e) {
        this.showError(e.message)
      }
    } else {
      await this.resolve(parsed)
    }
  }

  async toTaxonId(parsed) {
    if (parsed.type === "taxon_id") return parsed.value
    if (parsed.type === "observation_id") {
      const taxon = await getObservation(parsed.value)
      return taxon.id
    }
    if (parsed.type === "merlin_species") {
      const sciName = await getEbirdSciName(parsed.value)
      const results = await searchTaxa(sciName, getPrimaryLanguage(), null)
      if (!results.length) throw new Error(`No iNaturalist taxon found for "${sciName}".`)
      return results[0].id
    }
    if (parsed.type === "wikipedia") {
      const byTitle = await searchTaxa(parsed.value, getPrimaryLanguage(), null)
      if (byTitle.length) return byTitle[0].id
      const sciName = await wikipediaSciName(parsed.value, parsed.lang || "en")
      if (sciName) {
        const bySci = await searchTaxa(sciName, getPrimaryLanguage(), null)
        if (bySci.length) return bySci[0].id
      }
      throw new Error(`No iNaturalist taxon found for "${parsed.value}".`)
    }
    throw new Error("Unrecognised input.")
  }

  async navigateOrResolve(parsed) {
    this.clearError()
    this.dispatch("loading")
    try {
      const taxonId = await this.toTaxonId(parsed)
      if (this.navigateTo) {
        window.location.href = `${this.navigateTo}?taxon_id=${taxonId}`
        return
      }
      await this.resolve({ type: "taxon_id", value: taxonId }, true)
    } catch (e) {
      this.showError(e.message)
    }
  }

  async resolveMerlin(speciesCode) {
    await this.navigateOrResolve({ type: "merlin_species", value: speciesCode })
  }

  async resolveWikipedia(parsed) {
    await this.navigateOrResolve(parsed)
  }

  async showAutocomplete(query, input = this.activeInput) {
    try {
      const primaryLocale = getPrimaryLanguage()
      const secondaryLocale = getSecondaryLanguage()
      const [results, secondary] = await Promise.all([
        searchTaxa(query, primaryLocale),
        secondaryLocale ? searchTaxa(query, secondaryLocale).catch(() => []) : Promise.resolve([]),
      ])
      const secondaryMap = Object.fromEntries(secondary.map(t => [t.id, t.preferred_common_name || ""]))
      this.renderResults(results, input, secondaryMap)
    } catch (e) {
      this.showError("Search failed. Please try again.")
    }
  }

  renderResults(results, input = this.activeInput, secondaryMap = {}) {
    const resultsEl = this.activeResultsFor(input)
    this.clearError()
    if (!results.length) {
      resultsEl.innerHTML = `<div class="dropdown-item">No plants found.</div>`
      resultsEl.classList.add("is-active")
      return
    }

    resultsEl.innerHTML = results.map(t => {
      const primary = t.preferred_common_name || t.name
      const secondary = secondaryMap[t.id] || ""
      return `
      <a class="dropdown-item" data-action="click->search#selectResult" data-taxon-id="${t.id}">
        <div class="is-flex is-align-items-center">
          ${t.default_photo ? `<img src="${t.default_photo.square_url}" class="mr-2" style="width:32px;height:32px;border-radius:4px;object-fit:cover;">` : ""}
          <div>
            <strong>${primary}</strong>
            ${secondary && secondary !== primary ? `<div class="is-size-7 has-text-grey">${secondary}</div>` : ""}
            <small class="has-text-grey">${t.name}</small>
          </div>
        </div>
      </a>`
    }).join("")
    resultsEl.classList.add("is-active")
  }

  async selectResult(event) {
    event.preventDefault()
    const taxonId = event.currentTarget.dataset.taxonId
    this.clearResults()
    this.activeInput.value = ""
    if (this.navigateTo) {
      window.location.href = `${this.navigateTo}?taxon_id=${taxonId}`
      return
    }
    await this.resolve({ type: "taxon_id", value: taxonId }, true)
  }

  async resolve(parsed, addToHistory = true) {
    console.log("[search] resolve", parsed)
    this.clearError()
    this.dispatch("loading")

    try {
      let taxon
      if (parsed.type === "taxon_id") {
        taxon = await getTaxon(parsed.value, getPrimaryLanguage())
      } else if (parsed.type === "observation_id") {
        taxon = await getObservation(parsed.value)
      }

      if (taxon) {
        if (addToHistory) {
          const url = new URL(window.location)
          url.searchParams.set("taxon_id", taxon.id)
          url.searchParams.delete("url")
          window.history.pushState({ taxonId: taxon.id }, "", url)
        }

        console.log("[search] dispatching search:loaded for taxon", taxon.id)
        this.dispatch("loaded", { detail: { taxon } })
        if (window.location.hash) {
          setTimeout(() => {
            const el = document.querySelector(window.location.hash)
            if (el) el.scrollIntoView({ behavior: "instant", block: "start" })
          }, 300)
        }
      } else {
        console.warn("[search] taxon resolved to null/undefined for", parsed)
      }
    } catch (e) {
      console.error("[search] resolve error", e)
      this.showError(e.message)
    }
  }

  showError(message) {
    this.clearResults()
    this.errorTarget.innerHTML = `
      <div class="notification is-danger is-light">
        <button class="delete" data-action="click->search#clearError"></button>
        ${message}
      </div>
    `
  }

  clearError() {
    this.errorTarget.innerHTML = ""
  }

  clearResults() {
    this.resultsTargets.forEach(el => {
      el.innerHTML = ""
      el.classList.remove("is-active")
    })
  }
}
