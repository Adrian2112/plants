import { Controller } from "@hotwired/stimulus"
import { getNearbySpecies, getNearbySpeciesForMonth, getPhenologySpecies, getUserSpecies, getUserSpeciesGlobal, getUserObservationDates, getHistogram, getObservationPhotos, getRecentObservations, pickDiversePhotos, getRareNearbyBirds } from "../services/inat_api.js"
import { getActiveCoords, getLocationName, onLocationChange, setActiveLocation } from "../services/location_service.js"
import { getUsername, getPrimaryLanguage, getSecondaryLanguage, LANGUAGES } from "../services/settings_service.js"
import { getDisplayName, getFiltersForTaxon } from "../services/taxon_filters.js"
import { PhotoZoom } from "../lib/photo_zoom.js"
import { getEbirdSpeciesCode } from "../services/ebird_api.js"

const TAB_ICONS = {
  Birds: "🐦", Plants: "🌿", Insects: "🦋", Mammals: "🦊", Reptiles: "🦎",
  Amphibians: "🐸", Fish: "🐟", Arachnids: "🕷", Fungi: "🍄", Other: "🌍",
}

const TAB_ORDER = ["Birds", "Plants", "Insects", "Mammals", "Reptiles", "Amphibians", "Fish", "Arachnids", "Fungi", "Other"]

const FILTER_LABELS = { all: "All", unseen: "Unseen", seen: "Seen" }
const SEASON_LABELS = { any: "Any season", inseason: "🌱 In season", soon: "🔜 Coming soon", off: "❄ Off season" }
const SORT_LABELS   = { popular: "↓ Popular", availability: "↓ Availability", az: "A → Z", unseen: "Unseen first", rare: "↑ Rarest first" }

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const SEASON_CATEGORIES = [
  { key: "all",            label: "All species" },
  { key: "flowering",      label: "🌼 Flowering",     termId: 12, termValueId: 13 },
  { key: "fruiting",       label: "🍓 Fruiting",      termId: 12, termValueId: 14 },
  { key: "budding",        label: "🌱 Budding",       termId: 12, termValueId: 15 },
  { key: "green-leaves",   label: "🍃 Green Leaves",  termId: 36, termValueId: 38 },
  { key: "colored-leaves", label: "🍂 Colored Leaves", termId: 36, termValueId: 39 },
  { key: "leaf-buds",      label: "🌿 Leaf Buds",     termId: 36, termValueId: 37 },
  { key: "no-leaves",      label: "🪵 No Leaves",     termId: 36, termValueId: 40 },
]

export default class extends Controller {
  static targets = [
    "tabs", "contents",
    "filterLabel", "seasonLabel", "sortLabel",
    "rarePanel", "rareBadge", "rareList",
    "search", "locationName", "radiusBadge",
    "totalSeen", "totalUnseen", "totalTotal",
    "sheet", "sheetBackdrop", "sheetThumb", "sheetName", "sheetSecondary", "sheetSci", "sheetObs",
    "sheetBadges", "sheetMapContainer", "sheetChart", "sheetLink", "sheetMerlin", "sheetLightbox", "sheetLightboxImg", "sheetLightboxCaption", "sheetLightboxInfo",
    "areaPicker", "areaMap",
  ]

  static values = {
    filter: { type: String, default: "all" },
    season: { type: String, default: "any" },
    sort:   { type: String, default: "popular" },
    radius: { type: Number, default: 50 },
  }

  connect() {
    this.allSpecies    = []
    this.recentObs     = []
    this.inSeasonIds   = new Set()
    this.soonIds       = new Set()
    this.seenIds       = new Set()
    this.seenDates     = {}
    this.secondaryNames = {}
    this.activeTab    = null
    this.sheetMapInst = null
    this.sheetHeatLayer = null
    this.areaMapInst  = null
    this.areaCircle   = null
    this.L            = null
    this.searchQuery  = ""
    this.pendingRadius = this.radiusValue
    this.seasonMonth = new Date().getMonth() + 1
    this.seasonCategory = "all"
    this.seasonCache = new Map()

    this.sheetPhotoZoom = new PhotoZoom(this.sheetLightboxTarget, this.sheetLightboxImgTarget, {
      onSwipe: (dir) => dir > 0 ? this.nextSheetPhoto() : this.prevSheetPhoto(),
      onTap: () => this.nextSheetPhoto(),
    })

    this.closeDropdownsOnOutsideClick = () => this.closeAllDropdowns()
    document.addEventListener("click", this.closeDropdownsOnOutsideClick)

    this.cleanupLocation = onLocationChange(() => {
      this.updateLocationUI()
      this.load()
    })

    this.updateLocationUI()
    if (getActiveCoords()) {
      this.load()
    } else {
      this.showNoLocation()
    }
  }

  disconnect() {
    this.cleanupLocation?.()
    document.removeEventListener("click", this.closeDropdownsOnOutsideClick)
    this.sheetPhotoZoom?.destroy()
  }

  // ─── Location UI ───────────────────────────────────────────────────────────

  updateLocationUI() {
    const name = getLocationName()
    if (this.hasLocationNameTarget) {
      this.locationNameTarget.textContent = name || "Your location"
    }
    const coords = getActiveCoords()
    const r = coords?.radius ?? this.radiusValue
    if (this.hasRadiusBadgeTarget) {
      this.radiusBadgeTarget.textContent = `${r} km radius`
    }
  }

  // ─── Data loading ──────────────────────────────────────────────────────────

  showNoLocation() {
    if (this.hasRarePanelTarget) this.rarePanelTarget.hidden = true
    this.tabsTarget.innerHTML = ""
    this.contentsTarget.innerHTML = `
      <div style="padding:2.5rem 1rem;text-align:center;color:var(--text-muted);">
        <div style="font-size:2rem;margin-bottom:0.75rem;">📍</div>
        <p style="font-size:0.875rem;">Enable location or set a map area<br>to see nearby species.</p>
      </div>`
    this.setTotals(0, 0, 0)
  }

  showLoading() {
    this.tabsTarget.innerHTML = ""
    this.contentsTarget.innerHTML = `
      <div style="padding:2rem 1rem;text-align:center;color:var(--text-muted);">
        <p style="font-size:0.875rem;">Loading nearby species…</p>
      </div>`
  }

  showError() {
    this.tabsTarget.innerHTML = ""
    this.contentsTarget.innerHTML = `
      <div style="padding:2rem 1rem;text-align:center;color:var(--text-muted);">
        <p style="font-size:0.875rem;">Unable to load species. Try again later.</p>
      </div>`
  }

  async load() {
    const coords = getActiveCoords()
    if (!coords) { this.showNoLocation(); return }

    const { lat, lng } = coords
    const radius         = coords.radius ?? this.radiusValue
    const locale         = getPrimaryLanguage()
    const secondaryLocale = getSecondaryLanguage()
    const month          = new Date().getMonth() + 1
    const nextMo         = month === 12 ? 1 : month + 1
    const username       = getUsername()

    // Skip redundant loads: a location-change event (e.g. GPS resolving
    // after first paint) re-triggers load() with identical params.
    const signature = [lat, lng, radius, locale, secondaryLocale, month, username].join("|")
    if (signature === this.loadSignature) return
    this.loadSignature = signature

    this.showLoading()

    try {
      const [all, thisMonth, nextMonth, seenData, secondaryData, datesData, recentData, globalSeenData] = await Promise.all([
        getNearbySpecies({ lat, lng, radius, locale }),
        getNearbySpeciesForMonth({ lat, lng, radius, locale, month }),
        getNearbySpeciesForMonth({ lat, lng, radius, locale, month: nextMo }),
        username ? getUserSpecies(username, { lat, lng, radius, locale }).catch(() => []) : Promise.resolve([]),
        secondaryLocale ? getNearbySpecies({ lat, lng, radius, locale: secondaryLocale }).catch(() => []) : Promise.resolve([]),
        username ? getUserObservationDates(username).catch(() => ({})) : Promise.resolve({}),
        username ? getRecentObservations({ userLogin: username }).catch(() => []) : Promise.resolve([]),
        username ? getUserSpeciesGlobal(username, { locale }).catch(() => []) : Promise.resolve([]),
      ])

      this.allSpecies     = all.sort((a, b) => b.count - a.count)
      // True totals from the API (page is capped at 500, total_results is not)
      this.totalNearby = all.totalResults ?? all.length
      this.totalSeenInArea = username ? (seenData.totalResults ?? seenData.length) : 0
      this.inSeasonIds    = new Set(thisMonth.map(e => e.taxon.id))
      this.soonIds        = new Set(nextMonth.filter(e => !this.inSeasonIds.has(e.taxon.id)).map(e => e.taxon.id))
      // Seen badges: anywhere you've uploaded (global), falling back to
      // the in-area set if the global fetch failed/empty.
      const globalIds = globalSeenData.map(e => e.taxon?.id).filter(Boolean)
      this.seenIds        = new Set(globalIds.length ? globalIds : seenData.map(e => e.taxon?.id).filter(Boolean))
      this.secondaryNames = Object.fromEntries(secondaryData.map(e => [e.taxon.id, e.taxon.preferred_common_name || ""]))
      this.seenDates      = datesData

      // Recent uploads: dedupe by taxon (API is newest-first, so the
      // first occurrence per species is its most recent observation).
      const countsById = new Map(all.map(e => [e.taxon.id, e.count]))
      const seenTaxa = new Set()
      this.recentObs = []
      for (const obs of recentData) {
        const taxon = obs.taxon
        if (!taxon || seenTaxa.has(taxon.id)) continue
        seenTaxa.add(taxon.id)
        this.recentObs.push({
          taxon,
          date: obs.observed_on || "",
          place: obs.place_guess || null,
          observer: obs.user?.login || "",
          obsId: obs.id,
          count: countsById.get(taxon.id) || 0,
          photo: obs.photos?.[0]?.url || taxon.default_photo?.square_url || "",
        })
      }

      this.render()
      this.loadRareBirds(lat, lng, radius, locale)
    } catch {
      this.loadSignature = null // allow a later location change to retry
      this.showError()
    }
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  render() {
    const filtered = this.getFiltered()
    this.updateTotals()
    this.renderPanel(filtered)
  }

  getFiltered() {
    let list = [...this.allSpecies]

    if (this.searchQuery) {
      const q = this.searchQuery
      list = list.filter(({ taxon }) =>
        (taxon.preferred_common_name || "").toLowerCase().includes(q) ||
        taxon.name.toLowerCase().includes(q)
      )
    }

    if (this.filterValue === "seen")   list = list.filter(({ taxon }) =>  this.seenIds.has(taxon.id))
    if (this.filterValue === "unseen") list = list.filter(({ taxon }) => !this.seenIds.has(taxon.id))

    if (this.seasonValue === "inseason") list = list.filter(({ taxon }) =>  this.inSeasonIds.has(taxon.id))
    if (this.seasonValue === "soon")     list = list.filter(({ taxon }) =>  this.soonIds.has(taxon.id))
    if (this.seasonValue === "off")      list = list.filter(({ taxon }) => !this.inSeasonIds.has(taxon.id) && !this.soonIds.has(taxon.id))

    if (this.sortValue === "rare") {
      list.sort((a, b) => a.count - b.count)
    } else if (this.sortValue === "availability") {
      list.sort((a, b) => {
        const score = t => this.inSeasonIds.has(t.id) ? 2 : this.soonIds.has(t.id) ? 1 : 0
        return score(b.taxon) - score(a.taxon) || b.count - a.count
      })
    } else if (this.sortValue === "az") {
      list.sort((a, b) => (a.taxon.preferred_common_name || a.taxon.name).localeCompare(b.taxon.preferred_common_name || b.taxon.name))
    } else if (this.sortValue === "unseen") {
      list.sort((a, b) => (this.seenIds.has(a.taxon.id) ? 1 : 0) - (this.seenIds.has(b.taxon.id) ? 1 : 0) || b.count - a.count)
    }
    // "popular" is already sorted by count desc from load()

    return list
  }

  updateTotals() {
    const total = this.totalNearby ?? this.allSpecies.length
    const seen = Math.min(this.totalSeenInArea ?? this.allSpecies.filter(({ taxon }) => this.seenIds.has(taxon.id)).length, total)
    this.setTotals(seen, total - seen, total)
  }

  setTotals(seen, unseen, total) {
    if (this.hasTotalSeenTarget)   this.totalSeenTarget.textContent   = seen.toLocaleString()
    if (this.hasTotalUnseenTarget) this.totalUnseenTarget.textContent = unseen.toLocaleString()
    if (this.hasTotalTotalTarget)  this.totalTotalTarget.textContent  = total.toLocaleString()
  }

  async loadRareBirds(lat, lng, radius, locale) {
    if (!this.hasRarePanelTarget) return
    try {
      const results = await getRareNearbyBirds({ lat, lng, radius, locale })
      const rare = results.filter(r => r.taxon && r.count >= 1 && r.count <= 3)
      const unseen = rare.filter(r => !this.seenIds.has(r.taxon.id))
      const list = (unseen.length ? unseen : rare).slice(0, 5)
      if (!list.length) { this.rarePanelTarget.hidden = true; return }
      this.rareBadgeTarget.textContent = `${list.length} species`
      this.rareListTarget.innerHTML = list.map(({ count, taxon }) => {
        const name      = taxon.preferred_common_name || taxon.name
        const photo     = taxon.default_photo?.square_url || ""
        const iconic    = taxon.iconic_taxon_name || ""
        const seen      = this.seenIds.has(taxon.id)
        const inSeason  = this.inSeasonIds.has(taxon.id)
        const soon      = this.soonIds.has(taxon.id)
        const secondary = this.secondaryNames[taxon.id] || ""
        const lastSeen  = seen ? (this.seenDates[taxon.id] || "") : ""
        const pill = inSeason
          ? `<span class="dex-season-pill is-inseason">🌱 In season</span>`
          : soon ? `<span class="dex-season-pill is-soon">🔜 Coming soon</span>` : ""
        return `
          <a class="panel-block dex-block ${seen ? "is-seen" : ""}"
             href="#"
             data-action="click->fieldguide#openSheet"
             data-taxon-id="${taxon.id}"
             data-taxon-name="${name}"
             data-taxon-sci="${taxon.name}"
             data-taxon-count="${count}"
             data-taxon-photo="${photo}"
             data-taxon-seen="${seen}"
             data-taxon-inseason="${inSeason}"
             data-taxon-soon="${soon}"
             data-taxon-secondary="${secondary}"
             data-taxon-last-seen="${lastSeen}"
             data-taxon-group="${getDisplayName(iconic)}"
             data-taxon-iconic="${iconic}">
            <div class="dex-block-thumb">
              ${photo ? `<img src="${photo}" alt="${name}" loading="lazy">` : `<span style="font-size:1.4rem;">🦜</span>`}
              ${seen ? `<span class="dex-seen-dot"></span>` : ""}
            </div>
            <div class="dex-block-body">
              <div class="dex-block-name">${name}</div>
              ${secondary ? `<div class="bookmark-secondary">${secondary}</div>` : ""}
              <div class="dex-block-sci">${taxon.name}</div>
              <div class="dex-block-footer">
                <span class="dex-block-meta">${count} obs nearby</span>
                ${pill}
              </div>
            </div>
          </a>`
      }).join("")
      this.rarePanelTarget.hidden = false
    } catch {
      this.rarePanelTarget.hidden = true
    }
  }

  renderPanel(filtered) {
    // Group by iconic taxon display name
    const groups = {}
    for (const entry of filtered) {
      const g = getDisplayName(entry.taxon.iconic_taxon_name)
      if (!groups[g]) groups[g] = []
      groups[g].push(entry)
    }

    const names = TAB_ORDER.filter(g => groups[g])
    for (const g of Object.keys(groups)) {
      if (!names.includes(g)) names.push(g)
    }

    if (!names.length && !this.recentObs.length && this.activeTab !== "Seasons") {
      this.tabsTarget.innerHTML = ""
      this.contentsTarget.innerHTML = `
        <div style="padding:2rem 1rem;text-align:center;color:var(--text-muted);">
          <p style="font-size:0.875rem;">No species match the current filters.</p>
        </div>`
      return
    }

    if (!this.activeTab || (this.activeTab !== "Recent" && this.activeTab !== "Seasons" && !groups[this.activeTab])) this.activeTab = "Recent"

    const recentTab = `
        <a class="${this.activeTab === "Recent" ? "is-active" : ""}" data-tab="Recent"
           data-action="click->fieldguide#switchTab">
          🆕 <span class="dex-tab-label">Recent</span>
          <span class="dex-tab-badge">${this.recentObs.length}</span>
        </a>`

    const seasonsTab = `
        <a class="${this.activeTab === "Seasons" ? "is-active" : ""}" data-tab="Seasons"
           data-action="click->fieldguide#switchTab">
          📅 <span class="dex-tab-label">Seasons</span>
        </a>`

    this.tabsTarget.innerHTML = recentTab + seasonsTab + names.map(g => {
      const seenCount = groups[g].filter(({ taxon }) => this.seenIds.has(taxon.id)).length
      return `
        <a class="${g === this.activeTab ? "is-active" : ""}" data-tab="${g}"
           data-action="click->fieldguide#switchTab">
          ${TAB_ICONS[g] || "🌍"} <span class="dex-tab-label">${g}</span>
          <span class="dex-tab-badge">${seenCount}/${groups[g].length}</span>
        </a>`
    }).join("")
    this.tabsTarget.scrollLeft = 0

    this.currentGroups = groups
    // Render only the active tab upfront; other tabs render lazily on
    // first switch so first paint isn't blocked by ~500 hidden rows.
    const recentContent = `
      <div class="dex-tab-content ${this.activeTab === "Recent" ? "is-active" : ""}" data-content="Recent">
        ${this.activeTab === "Recent" ? this.renderRecentItems() : ""}
      </div>`
    const seasonsContent = `
      <div class="dex-tab-content ${this.activeTab === "Seasons" ? "is-active" : ""}" data-content="Seasons">
        ${this.activeTab === "Seasons" ? this.seasonsHTML() : ""}
      </div>`
    this.contentsTarget.innerHTML = recentContent + seasonsContent + names.map(g => `
      <div class="dex-tab-content ${g === this.activeTab ? "is-active" : ""}" data-content="${g}">
        ${g === this.activeTab ? this.renderItems(groups[g]) : ""}
      </div>`
    ).join("")
    if (this.activeTab === "Seasons") this.loadSeasonData()
  }

  // ─── Seasons tab ───────────────────────────────────────────────────────────

  seasonsHTML() {
    const monthOptions = MONTH_NAMES.map((m, i) =>
      `<option value="${i + 1}" ${i + 1 === this.seasonMonth ? "selected" : ""}>${m}</option>`
    ).join("")
    const chips = SEASON_CATEGORIES.map(c =>
      `<button type="button" class="dex-season-chip ${c.key === this.seasonCategory ? "is-active" : ""}"
        data-action="click->fieldguide#onSeasonCategoryChange" data-category="${c.key}">${c.label}</button>`
    ).join("")
    return `
      <div class="is-flex is-align-items-center mb-3" style="gap:0.5rem;">
        <div class="select is-small">
          <select data-action="change->fieldguide#onSeasonMonthChange" aria-label="Month">${monthOptions}</select>
        </div>
        <span class="is-size-7 has-text-grey">near ${escapeText(getLocationName() || "your location")}</span>
      </div>
      <div class="dex-season-chips mb-3">${chips}</div>
      <div data-season-results>
        <p class="has-text-grey is-size-7">Loading…</p>
      </div>`
  }

  onSeasonMonthChange(e) {
    this.seasonMonth = parseInt(e.currentTarget.value, 10)
    this.refreshSeasonsUI()
  }

  onSeasonCategoryChange(e) {
    this.seasonCategory = e.currentTarget.dataset.category
    this.refreshSeasonsUI()
  }

  refreshSeasonsUI() {
    const panel = this.contentsTarget.querySelector('[data-content="Seasons"]')
    if (!panel) return
    panel.innerHTML = this.seasonsHTML()
    this.loadSeasonData()
  }

  async loadSeasonData() {
    const coords = getActiveCoords()
    if (!coords) return
    const month = this.seasonMonth
    const category = this.seasonCategory
    const locale = getPrimaryLanguage()
    const radius = coords.radius ?? this.radiusValue
    const cacheKey = [coords.lat, coords.lng, radius, month, category, locale].join("|")

    if (this.seasonCache.has(cacheKey)) {
      this.renderSeasonData(cacheKey, month, category, this.seasonCache.get(cacheKey))
      return
    }

    const resultsEl = () => this.contentsTarget.querySelector('[data-content="Seasons"] [data-season-results]')
    const loadingEl = resultsEl()
    if (loadingEl) loadingEl.innerHTML = `<p class="has-text-grey is-size-7">Loading…</p>`

    try {
      let results
      if (category === "all") {
        results = await getNearbySpeciesForMonth({ lat: coords.lat, lng: coords.lng, radius, month, locale })
      } else {
        const cat = SEASON_CATEGORIES.find(c => c.key === category)
        results = await getPhenologySpecies({
          lat: coords.lat, lng: coords.lng, radius, month,
          termId: cat.termId, termValueId: cat.termValueId, locale,
        })
      }
      const total = results.totalResults ?? results.length
      const data = { results: [...results].sort((a, b) => b.count - a.count), total }
      this.seasonCache.set(cacheKey, data)
      if (this.activeTab === "Seasons" && this.seasonMonth === month && this.seasonCategory === category) {
        this.renderSeasonData(cacheKey, month, category, data)
      }
    } catch {
      if (this.activeTab === "Seasons" && this.seasonMonth === month && this.seasonCategory === category) {
        const el = resultsEl()
        if (el) el.innerHTML = `<p class="has-text-grey is-size-7">Could not load seasonal data.</p>`
      }
    }
  }

  renderSeasonData(cacheKey, month, category, { results, total }) {
    const panel = this.contentsTarget.querySelector('[data-content="Seasons"]')
    const el = panel?.querySelector("[data-season-results]")
    if (!el) return
    const cat = SEASON_CATEGORIES.find(c => c.key === category)
    const totalLabel = total > results.length
      ? `${results.length} of ${total.toLocaleString()}`
      : total.toLocaleString()
    const heading = `<p class="is-size-7 has-text-grey mb-2">${cat.label} · ${MONTH_NAMES[month - 1]} · ${totalLabel} species</p>`
    if (!results.length) {
      el.innerHTML = `${heading}<p class="has-text-grey is-size-7">No observations matching this filter nearby in ${MONTH_NAMES[month - 1]}.</p>`
      return
    }
    el.innerHTML = heading + results.map(({ count, taxon }) => {
      const name      = taxon.preferred_common_name || taxon.name
      const photo     = taxon.default_photo?.square_url || ""
      const iconic    = taxon.iconic_taxon_name || ""
      const seen      = this.seenIds.has(taxon.id)
      const inSeason  = this.inSeasonIds.has(taxon.id)
      const soon      = this.soonIds.has(taxon.id)
      const secondary = this.secondaryNames[taxon.id] || ""
      const lastSeen  = seen ? (this.seenDates[taxon.id] || "") : ""
      const icon      = TAB_ICONS[getDisplayName(iconic)] || "🌿"
      return `
        <a class="panel-block dex-block ${seen ? "is-seen" : ""}"
           href="#"
           data-action="click->fieldguide#openSheet"
           data-taxon-id="${taxon.id}"
           data-taxon-name="${name}"
           data-taxon-sci="${taxon.name}"
           data-taxon-count="${count}"
           data-taxon-photo="${photo}"
           data-taxon-seen="${seen}"
           data-taxon-inseason="${inSeason}"
           data-taxon-soon="${soon}"
           data-taxon-secondary="${secondary}"
           data-taxon-last-seen="${lastSeen}"
           data-taxon-group="${getDisplayName(iconic)}"
           data-taxon-iconic="${iconic}">
          <div class="dex-block-thumb">
            ${photo ? `<img src="${photo}" alt="${name}" loading="lazy">` : `<span style="font-size:1.4rem;">${icon}</span>`}
            ${seen ? `<span class="dex-seen-dot"></span>` : ""}
          </div>
          <div class="dex-block-body">
            <div class="dex-block-name">${name}</div>
            ${secondary ? `<div class="bookmark-secondary">${secondary}</div>` : ""}
            <div class="dex-block-sci">${taxon.name}</div>
            <div class="dex-block-footer">
              <span class="dex-block-meta">${count.toLocaleString()} obs · ${MONTH_NAMES[month - 1]}</span>
            </div>
          </div>
        </a>`
    }).join("")
  }

  renderRecentItems() {
    let items = this.recentObs
    if (this.searchQuery) {
      const q = this.searchQuery
      items = items.filter(({ taxon }) =>
        (taxon.preferred_common_name || "").toLowerCase().includes(q) ||
        taxon.name.toLowerCase().includes(q)
      )
    }
    if (!items.length) {
      const msg = getUsername()
        ? "No recent uploads yet."
        : "Set your iNaturalist username in ⚙️ Settings to see your recent uploads."
      return `
        <div style="padding:2rem 1rem;text-align:center;color:var(--text-muted);">
          <p style="font-size:0.875rem;">${msg}</p>
        </div>`
    }
    return items.map(({ taxon, date, place, observer, count, photo }) => {
      const seen        = this.seenIds.has(taxon.id)
      const inSeason    = this.inSeasonIds.has(taxon.id)
      const soon        = this.soonIds.has(taxon.id)
      const name        = taxon.preferred_common_name || taxon.name
      const square      = taxon.default_photo?.square_url || photo || ""
      const small       = square ? square.replace("square", "small") : ""
      const icon        = TAB_ICONS[getDisplayName(taxon.iconic_taxon_name)] || "🌍"
      const secondary   = this.secondaryNames[taxon.id] || ""
      const lastSeen    = seen ? (this.seenDates[taxon.id] || "") : ""
      const meta        = [date ? `🆕 ${formatDate(date)}` : "", place].filter(Boolean).join(" · ")
      return `
        <a class="panel-block dex-block ${seen ? "is-seen" : ""}"
           href="#"
           data-action="click->fieldguide#openSheet"
           data-taxon-id="${taxon.id}"
           data-taxon-name="${name}"
           data-taxon-sci="${taxon.name}"
           data-taxon-count="${count}"
           data-taxon-photo="${square}"
           data-taxon-seen="${seen}"
           data-taxon-inseason="${inSeason}"
           data-taxon-soon="${soon}"
           data-taxon-secondary="${secondary}"
           data-taxon-last-seen="${lastSeen}"
           data-taxon-group="${getDisplayName(taxon.iconic_taxon_name)}"
           data-taxon-iconic="${taxon.iconic_taxon_name || ""}">
          <div class="dex-block-thumb">
            ${small
              ? `<img src="${small}" alt="${name}" loading="lazy">`
              : `<span style="font-size:1.4rem;">${icon}</span>`}
            ${seen ? `<span class="dex-seen-dot"></span>` : ""}
          </div>
          <div class="dex-block-body">
            <div class="dex-block-name">${name}</div>
            ${secondary ? `<div class="bookmark-secondary">${secondary}</div>` : ""}
            <div class="dex-block-sci">${taxon.name}</div>
            <div class="dex-block-footer">
              <span class="dex-block-meta">${meta}</span>
            </div>
          </div>
        </a>`
    }).join("")
  }

  renderItems(items) {
    const secondaryLocale = getSecondaryLanguage()
    const secondaryLabel  = secondaryLocale ? (LANGUAGES.find(l => l.code === secondaryLocale)?.label || secondaryLocale) : null

    return items.map(({ count, taxon }) => {
      const seen          = this.seenIds.has(taxon.id)
      const inSeason      = this.inSeasonIds.has(taxon.id)
      const soon          = this.soonIds.has(taxon.id)
      const name          = taxon.preferred_common_name || taxon.name
      const photo         = taxon.default_photo?.square_url || ""
      const icon          = TAB_ICONS[getDisplayName(taxon.iconic_taxon_name)] || "🌍"
      const secondary     = secondaryLocale ? (this.secondaryNames[taxon.id] || "") : ""
      const lastSeen      = seen ? (this.seenDates[taxon.id] || "") : ""

      const seasonPill = inSeason
        ? `<span class="dex-season-pill is-inseason">🌱 In season</span>`
        : soon
        ? `<span class="dex-season-pill is-soon">🔜 Coming soon</span>`
        : `<span class="dex-season-pill">❄ Off season</span>`

      const seenLabel = seen
        ? `<span class="dex-seen-label">Seen ✓${lastSeen ? ` · ${formatDate(lastSeen)}` : ""}</span>`
        : ""

      return `
        <a class="panel-block dex-block ${seen ? "is-seen" : ""} ${soon && !inSeason ? "is-soon" : ""}"
           href="#"
           data-action="click->fieldguide#openSheet"
           data-taxon-id="${taxon.id}"
           data-taxon-name="${name}"
           data-taxon-sci="${taxon.name}"
           data-taxon-count="${count}"
           data-taxon-photo="${photo}"
           data-taxon-seen="${seen}"
           data-taxon-inseason="${inSeason}"
           data-taxon-soon="${soon}"
           data-taxon-secondary="${secondary}"
           data-taxon-last-seen="${lastSeen}"
           data-taxon-group="${getDisplayName(taxon.iconic_taxon_name)}"
           data-taxon-iconic="${taxon.iconic_taxon_name || ""}">
          <div class="dex-block-thumb">
            ${photo
              ? `<img src="${photo}" alt="${name}" loading="lazy">`
              : `<span style="font-size:1.4rem;">${icon}</span>`}
            ${seen ? `<span class="dex-seen-dot"></span>` : ""}
          </div>
          <div class="dex-block-body">
            <div class="dex-block-name">${name}</div>
            ${secondary ? `<div class="bookmark-secondary">${secondary}</div>` : ""}
            <div class="dex-block-sci">${taxon.name}</div>
            <div class="dex-block-footer">
              <span class="dex-block-meta">${count.toLocaleString()} obs</span>
              ${seasonPill}
              ${seenLabel}
            </div>
          </div>
        </a>`
    }).join("")
  }

  // ─── Tab switching ─────────────────────────────────────────────────────────

  switchTab(e) {
    e.preventDefault()
    const key = e.currentTarget.dataset.tab
    this.activeTab = key
    this.tabsTarget.querySelectorAll("a").forEach(a => a.classList.toggle("is-active", a.dataset.tab === key))
    this.contentsTarget.querySelectorAll(".dex-tab-content").forEach(c => {
      c.classList.toggle("is-active", c.dataset.content === key)
      if (c.dataset.content === key && !c.childElementCount) {
        if (key === "Recent") c.innerHTML = this.renderRecentItems()
        else if (key === "Seasons") { c.innerHTML = this.seasonsHTML(); this.loadSeasonData() }
        else if (this.currentGroups?.[key]) c.innerHTML = this.renderItems(this.currentGroups[key])
      }
    })
    e.currentTarget.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" })
  }

  // ─── Dropdowns ─────────────────────────────────────────────────────────────

  toggleFilterDropdown(e) { e.stopPropagation(); this.toggleDropdown("filterDropdown") }
  toggleSeasonDropdown(e) { e.stopPropagation(); this.toggleDropdown("seasonDropdown") }
  toggleSortDropdown(e)   { e.stopPropagation(); this.toggleDropdown("sortDropdown")   }

  toggleDropdown(id) {
    const dd = this.element.querySelector(`#${id}`)
    const wasOpen = dd.classList.contains("is-active")
    this.closeAllDropdowns()
    if (!wasOpen) dd.classList.add("is-active")
  }

  closeAllDropdowns() {
    this.element.querySelectorAll(".dex-dropdown").forEach(d => d.classList.remove("is-active"))
  }

  setFilter(e) {
    e.stopPropagation()
    const val = e.currentTarget.dataset.value
    this.filterValue = val
    this.filterLabelTarget.textContent = FILTER_LABELS[val] || val
    this.markActive("filterDropdown", val)
    this.closeAllDropdowns()
    this.render()
  }

  setSeason(e) {
    e.stopPropagation()
    const val = e.currentTarget.dataset.value
    this.seasonValue = val
    this.seasonLabelTarget.textContent = SEASON_LABELS[val] || val
    this.markActive("seasonDropdown", val)
    this.closeAllDropdowns()
    this.render()
  }

  setSort(e) {
    e.stopPropagation()
    const val = e.currentTarget.dataset.value
    this.sortValue = val
    this.sortLabelTarget.textContent = SORT_LABELS[val] || val
    this.markActive("sortDropdown", val)
    this.closeAllDropdowns()
    this.render()
  }

  markActive(ddId, activeVal) {
    this.element.querySelector(`#${ddId}`).querySelectorAll(".dex-dd-item").forEach(item => {
      item.classList.toggle("is-active", item.dataset.value === activeVal)
    })
  }

  // ─── Search ────────────────────────────────────────────────────────────────

  onSearch(e) {
    this.searchQuery = e.target.value.toLowerCase().trim()
    this.render()
  }

  // ─── Area picker ───────────────────────────────────────────────────────────

  async onAreaPickerToggle(e) {
    if (!e.target.open || this.areaMapInst) return

    const L = await this.loadLeaflet()
    const coords = getActiveCoords()
    const center = coords ? [coords.lat, coords.lng] : [20, 0]
    const zoom   = coords ? 8 : 3

    this.areaMapInst = L.map(this.areaMapTarget, {
      zoomControl: true, scrollWheelZoom: false,
    }).setView(center, zoom)

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 16,
    }).addTo(this.areaMapInst)

    if (coords) {
      const r = (coords.radius ?? this.radiusValue) * 1000
      this.areaCircle = L.circle(center, {
        radius: r, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.08, weight: 2,
      }).addTo(this.areaMapInst)
      L.circleMarker(center, { radius: 6, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.9 }).addTo(this.areaMapInst)
    }

    setTimeout(() => this.areaMapInst.invalidateSize(), 50)
  }

  selectRadius(e) {
    this.element.querySelectorAll(".dex-radius-pill").forEach(b => b.classList.remove("is-active"))
    e.currentTarget.classList.add("is-active")
    this.pendingRadius = parseInt(e.currentTarget.dataset.radius)
    if (this.areaCircle) this.areaCircle.setRadius(this.pendingRadius * 1000)
    if (this.hasRadiusBadgeTarget) this.radiusBadgeTarget.textContent = `${this.pendingRadius} km radius`
  }

  applyArea() {
    const coords = getActiveCoords()
    if (!coords) return
    setActiveLocation(coords.lat, coords.lng, this.pendingRadius)
    if (this.hasAreaPickerTarget) this.areaPickerTarget.open = false
  }

  // ─── Species sheet ─────────────────────────────────────────────────────────

  openSheet(e) {
    e.preventDefault()
    const el = e.currentTarget
    const { taxonId, taxonName, taxonSci, taxonCount, taxonPhoto, taxonSeen, taxonInseason, taxonSoon, taxonSecondary, taxonLastSeen } = el.dataset
    const seen     = taxonSeen === "true"
    const inSeason = taxonInseason === "true"
    const soon     = taxonSoon === "true"

    this.sheetThumbTarget.innerHTML = taxonPhoto
      ? `<img src="${taxonPhoto.replace("square", "medium")}" alt="${taxonName}" style="width:100%;height:100%;object-fit:cover;">`
      : `<span style="font-size:2.5rem;">${TAB_ICONS[el.dataset.taxonGroup] || "🌍"}</span>`

    this.sheetNameTarget.textContent = taxonName
    this.sheetSecondaryTarget.textContent = taxonSecondary || ""
    this.sheetSecondaryTarget.style.display = taxonSecondary ? "" : "none"
    this.sheetSciTarget.textContent  = taxonSci
    this.sheetObsTarget.textContent  = `${parseInt(taxonCount).toLocaleString()} observations nearby`
    this.sheetLinkTarget.href        = `taxon.html?taxon_id=${taxonId}`
    this.sheetMerlinTarget.style.display = "none"
    this.sheetMerlinTarget.removeAttribute("href")
    this.loadSheetMerlin(taxonId, taxonSci, taxonName, el.dataset.taxonIconic || "")

    const seasonBadge = inSeason
      ? `<span class="dex-sheet-badge is-season">🌱 In season</span>`
      : soon
      ? `<span class="dex-sheet-badge" style="background:rgba(255,152,0,.12);color:#FFB74D;border-color:rgba(255,152,0,.3);">🔜 Coming soon</span>`
      : `<span class="dex-sheet-badge" style="background:rgba(96,125,139,.12);color:#90a4ae;border-color:rgba(96,125,139,.3);">❄ Off season</span>`

    const seenBadge = seen
      ? `<span class="dex-sheet-badge is-seen">✓ ${taxonLastSeen ? `Last seen ${formatDate(taxonLastSeen)}` : "Seen"}</span>`
      : ""

    this.sheetBadgesTarget.innerHTML = `${seenBadge}${seasonBadge}`

    this.sheetChartTarget.innerHTML =
      `<div style="color:var(--text-muted);font-size:0.75rem;text-align:center;padding-top:0.5rem;">Loading…</div>`

    this.sheetTaxonId = taxonId
    this.sheetIconic = el.dataset.taxonIconic || ""
    this.sheetPhotosLoadedFor = null
    this.sheetPhotosList = []
    this.sheetLightboxTarget.hidden = true

    this.sheetTarget.classList.add("is-open")
    this.sheetBackdropTarget.classList.add("is-open")

    this.loadSheetMap(taxonId)
    this.loadSheetChart(taxonId)
  }

  closeSheet() {
    this.sheetTarget.classList.remove("is-open")
    this.sheetBackdropTarget.classList.remove("is-open")
    this.sheetLightboxTarget.hidden = true
  }

  // ─── Quick-look photos ─────────────────────────────────────────────────────

  // Tapping the sheet image opens the photo slideshow directly.
  async openSheetLightbox() {
    const taxonId = this.sheetTaxonId
    if (!taxonId) return
    this.sheetLightboxTarget.hidden = false
    this.sheetPhotoZoom?.reset()
    this.sheetLightboxImgTarget.removeAttribute("src")
    this.sheetLightboxInfoTarget.innerHTML = ""
    this.sheetLightboxCaptionTarget.textContent = "Loading photos…"
    if (this.sheetPhotosLoadedFor !== taxonId) {
      await this.loadSheetPhotoList(taxonId, this.sheetIconic)
    }
    if (this.sheetTaxonId !== taxonId) return // sheet moved on to another species
    if (!this.sheetPhotosList?.length) {
      this.sheetLightboxCaptionTarget.textContent = "No photos nearby yet"
      return
    }
    this.showSheetPhoto(0)
  }

  async loadSheetPhotoList(taxonId, iconicTaxonName) {
    this.sheetPhotosLoadedFor = taxonId
    this.sheetPhotosList = []

    const filters = getFiltersForTaxon(iconicTaxonName).filter(f => f.termId != null)
    const effective = filters.length ? filters : [{ label: "Photos", termId: null, termValueId: null }]

    const username = getUsername()
    const [sections, mine] = await Promise.all([
      Promise.all(effective.map(async (filter) => {
        try {
          // Global top-ranked (votes) observations — deliberately NOT
          // location-filtered for the quick view slideshow. Pick the
          // top 2 from different uploads/users instead of 2 photos of
          // one scene.
          const { photos } = await getObservationPhotos(taxonId, {
            termId: filter.termId, termValueId: filter.termValueId, perPage: 10,
          })
          return { label: filter.label, photos: pickDiversePhotos(photos, 2) }
        } catch {
          return { label: filter.label, photos: [] }
        }
      })),
      username
        ? getObservationPhotos(taxonId, { userLogin: username, perPage: 12, qualityGrade: null }).catch(() => ({ photos: [] }))
        : Promise.resolve({ photos: [] }),
    ])

    // Your own uploads first ("Mine"), then 2 ranked per category nearby.
    const seenSrc = new Set()
    const seenObsGlobal = new Set()
    const pushPhoto = (label, p) => {
      const src = p.large || p.medium || p.small
      if (!src || seenSrc.has(src)) return
      if (p.obsId != null && seenObsGlobal.has(p.obsId)) return
      seenSrc.add(src)
      if (p.obsId != null) seenObsGlobal.add(p.obsId)
      this.sheetPhotosList.push({
        label, src, mine: label === "Mine",
        obsId: p.obsId || null, attribution: p.attribution || "",
        date: p.date || "", place: p.place || "", observer: p.observer || "",
      })
    }
    for (const p of pickDiversePhotos(mine.photos || [], 12)) pushPhoto("Mine", p)
    for (const s of sections) {
      for (const p of s.photos) pushPhoto(s.label, p)
    }

    // Fallback: no labeled photos available -> first few general
    // (global top-ranked) photos.
    if (!this.sheetPhotosList.length) {
      try {
        const all = await getObservationPhotos(taxonId, { perPage: 10 })
        for (const p of pickDiversePhotos(all.photos, 6)) pushPhoto("Photos", p)
      } catch { /* ignore */ }
    }
  }

  showSheetPhoto(i) {
    const list = this.sheetPhotosList || []
    if (!list.length) return
    this.sheetPhotoIndex = ((i % list.length) + list.length) % list.length
    const photo = list[this.sheetPhotoIndex]
    this.sheetPhotoZoom?.reset()
    this.sheetLightboxImgTarget.src = photo.src.replace("square", "large")
    this.sheetLightboxCaptionTarget.textContent = `${photo.label} · ${this.sheetPhotoIndex + 1} of ${list.length}`
    // Same info as the full taxon-page lightbox: attribution, date,
    // place, observer, and a link to the observation.
    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    const parts = []
    if (photo.attribution) parts.push(`<span>${esc(photo.attribution)}</span>`)
    if (photo.date) parts.push(`<span>${esc(photo.date)}</span>`)
    if (photo.place) parts.push(`<span>📍 ${esc(photo.place)}</span>`)
    if (photo.observer) parts.push(`<span>by ${esc(photo.observer)}</span>`)
    this.sheetLightboxInfoTarget.innerHTML =
      parts.join(` <span>·</span> `) +
      (photo.obsId ? ` <a href="https://www.inaturalist.org/observations/${photo.obsId}" target="_blank" rel="noopener" data-action="click->fieldguide#stopLightboxClick">View on iNaturalist ↗</a>` : "")
    this.sheetLightboxTarget.hidden = false
  }

  stopLightboxClick(e) {
    e.stopPropagation()
  }

  nextSheetPhoto(e) {
    e?.stopPropagation()
    this.showSheetPhoto((this.sheetPhotoIndex || 0) + 1)
  }

  prevSheetPhoto(e) {
    e?.stopPropagation()
    this.showSheetPhoto((this.sheetPhotoIndex || 0) - 1)
  }

  closeSheetPhoto() {
    this.sheetPhotoZoom?.reset()
    this.sheetLightboxTarget.hidden = true
  }

  async loadSheetMerlin(taxonId, sciName, commonName, iconicTaxonName) {
    if (iconicTaxonName !== "Aves") return
    try {
      const code = await getEbirdSpeciesCode(sciName, commonName)
      if (!code || this.sheetTaxonId !== taxonId) return
      this.sheetMerlinTarget.href = `https://merlinbirds.org/species/${code}`
      this.sheetMerlinTarget.style.display = ""
    } catch { /* optional */ }
  }

  async loadSheetMap(taxonId) {
    const L = await this.loadLeaflet()
    const el = this.sheetMapContainerTarget

    if (!this.sheetMapInst) {
      const coords = getActiveCoords()
      const center = coords ? [coords.lat, coords.lng] : [20, 0]

      this.sheetMapInst = L.map(el, {
        zoomControl: true, scrollWheelZoom: false,
      }).setView(center, 9)

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 16,
      }).addTo(this.sheetMapInst)

      if (coords) {
        L.circleMarker([coords.lat, coords.lng], {
          radius: 6, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.9, weight: 2,
        }).addTo(this.sheetMapInst)
      }
    }

    const heatUrl = `https://api.inaturalist.org/v1/heatmap/{z}/{x}/{y}.png?taxon_id=${taxonId}`
    if (this.sheetHeatLayer) {
      this.sheetHeatLayer.setUrl(heatUrl)
    } else {
      this.sheetHeatLayer = L.tileLayer(heatUrl, {
        opacity: 0.7, maxZoom: 16, keepBuffer: 0, updateWhenZooming: false,
      }).addTo(this.sheetMapInst)
    }

    setTimeout(() => this.sheetMapInst.invalidateSize(), 60)
  }

  async loadSheetChart(taxonId) {
    const coords = getActiveCoords()
    if (!coords) return
    try {
      const histogram = await getHistogram(taxonId, null, null, {
        lat: coords.lat, lng: coords.lng, radius: coords.radius ?? this.radiusValue,
      })
      this.renderChart(histogram)
    } catch { /* chart is optional */ }
  }

  renderChart(histogram) {
    const labels = ["J","F","M","A","M","J","J","A","S","O","N","D"]
    const counts = Array.from({ length: 12 }, (_, i) => histogram[i + 1] || 0)
    const max    = Math.max(...counts, 1)
    const cur    = new Date().getMonth()

    this.sheetChartTarget.innerHTML = labels.map((m, i) => {
      const h = Math.max(Math.round((counts[i] / max) * 100), 3)
      const active = i === cur
      return `
        <div class="dex-mini-col ${active ? "is-current" : ""}">
          <div class="dex-mini-bar-wrap">
            <div class="dex-mini-bar ${active ? "is-current" : ""}" style="height:${h}%"></div>
          </div>
          <span>${m}</span>
        </div>`
    }).join("")
  }

  // ─── Leaflet ───────────────────────────────────────────────────────────────

  async loadLeaflet() {
    if (!this.L) this.L = await import("leaflet")
    return this.L
  }
}

function escapeText(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
}

function formatDate(dateStr) {
  if (!dateStr) return ""
  // Parse YYYY-MM-DD manually so datetime strings / timezones can't
  // break it (e.g. "2025-03-05T14:22:00-06:00" + "T00:00:00" is invalid).
  const m = String(dateStr).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  let d, year
  if (m) {
    year = +m[1]
    d = new Date(year, +m[2] - 1, +m[3])
  } else {
    d = new Date(dateStr)
    if (isNaN(d)) return String(dateStr)
    year = d.getFullYear()
  }
  const sameYear = year === new Date().getFullYear()
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(!sameYear && { year: "numeric" }) })
}
