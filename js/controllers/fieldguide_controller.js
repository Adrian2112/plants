import { Controller } from "@hotwired/stimulus"
import { getNearbySpecies, getNearbySpeciesForMonth, getUserSpecies, getUserSpeciesGlobal, getLocalizedName, getTaxonEstablishment, getHistogram, getObservationPhotos, getRecentObservations, pickDiversePhotos } from "../services/inat_api.js"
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

export default class extends Controller {
  static targets = [
    "tabs", "contents",
    "filterLabel", "seasonLabel", "sortLabel",
    "search", "locationName", "radiusBadge",
    "totalSeen", "totalUnseen", "totalTotal",
    "sheet", "sheetBackdrop", "sheetThumb", "sheetName", "sheetSecondary", "sheetSci", "sheetObs",
    "sheetBadges", "sheetMapContainer", "sheetChart", "sheetLink", "sheetMerlin", "sheetLightbox", "sheetLightboxImg", "sheetLightboxCaption", "sheetLightboxInfo", "sheetLightboxAnnotation",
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
    this.secondaryNames = {}
    this.activeTab    = null
    this.sheetMapInst = null
    this.sheetHeatLayer = null
    this.areaMapInst  = null
    this.areaCircle   = null
    this.areaMarker   = null
    this.L            = null
    this.searchQuery  = ""
    this.pendingRadius = this.radiusValue
    this.pendingCenter = null
    this.sheetPhotoZoom = new PhotoZoom(this.sheetLightboxTarget, this.sheetLightboxImgTarget, {
      onSwipe: (dir) => dir > 0 ? this.nextSheetPhoto() : this.prevSheetPhoto(),
      onTap: () => this.nextSheetPhoto(),
    })

    this.bindSheetSwipeToClose()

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
    clearTimeout(this.sheetCloseTimer)
    clearTimeout(this.sheetSnapTimer)
    if (this.sheetDragHandlers) {
      const { start, move, end } = this.sheetDragHandlers
      this.sheetTarget.removeEventListener("touchstart", start)
      this.sheetTarget.removeEventListener("touchmove", move)
      this.sheetTarget.removeEventListener("touchend", end)
      this.sheetTarget.removeEventListener("touchcancel", end)
    }
  }

  // Swipe the quick-view sheet down to dismiss it
  bindSheetSwipeToClose() {
    const sheet = this.sheetTarget
    const start = (e) => {
      if (!sheet.classList.contains("is-open") || e.touches.length !== 1) return
      if (e.target.closest("button, a, input, select, textarea, .leaflet-container")) return
      const t = e.touches[0]
      this.sheetDrag = { startY: t.clientY, startX: t.clientX, lastY: t.clientY, startTime: Date.now(), dragging: false }
      clearTimeout(this.sheetSnapTimer)
      clearTimeout(this.sheetCloseTimer)
    }
    const move = (e) => {
      const d = this.sheetDrag
      if (!d || e.touches.length !== 1) return
      const t = e.touches[0]
      const dy = t.clientY - d.startY
      const dx = t.clientX - d.startX
      if (!d.dragging) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) { this.sheetDrag = null; return }
        if (dy <= 0 || sheet.scrollTop > 0) {
          if (dy < -4) this.sheetDrag = null
          return
        }
        if (dy > 6) {
          d.dragging = true
          sheet.style.transition = "none"
        }
      }
      if (!d.dragging) return
      e.preventDefault()
      d.lastY = t.clientY
      const resisted = dy > 160 ? 160 + (dy - 160) * 0.35 : dy
      sheet.style.transform = `translateY(${resisted}px)`
    }
    const end = () => {
      const d = this.sheetDrag
      this.sheetDrag = null
      if (!d || !d.dragging) return
      const dy = d.lastY - d.startY
      const elapsed = Math.max(1, Date.now() - d.startTime)
      const velocity = dy / elapsed
      const shouldClose = dy > 90 || (dy > 45 && velocity > 0.6)
      if (shouldClose) {
        sheet.style.transition = "transform 0.2s ease"
        sheet.style.transform = "translateY(110%)"
        this.sheetCloseTimer = setTimeout(() => {
          sheet.style.transition = ""
          sheet.style.transform = ""
          this.closeSheet()
        }, 200)
      } else {
        sheet.style.transition = "transform 0.22s ease"
        sheet.style.transform = "translateY(0)"
        this.sheetSnapTimer = setTimeout(() => {
          if (sheet.classList.contains("is-open")) {
            sheet.style.transition = ""
            sheet.style.transform = ""
          }
        }, 220)
      }
    }
    this.sheetDragHandlers = { start, move, end }
    sheet.addEventListener("touchstart", start, { passive: true })
    sheet.addEventListener("touchmove", move, { passive: false })
    sheet.addEventListener("touchend", end, { passive: true })
    sheet.addEventListener("touchcancel", end, { passive: true })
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
    if (this.hasAreaPickerTarget && this.areaPickerTarget.open && this.areaMapInst && coords) {
      this.syncAreaMapToCoords()
    }
  }

  // ─── Data loading ──────────────────────────────────────────────────────────

  showNoLocation() {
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
      const [all, thisMonth, nextMonth, seenData, secondaryData, recentData, globalSeenData] = await Promise.all([
        getNearbySpecies({ lat, lng, radius, locale }),
        getNearbySpeciesForMonth({ lat, lng, radius, locale, month }),
        getNearbySpeciesForMonth({ lat, lng, radius, locale, month: nextMo }),
        username ? getUserSpecies(username, { lat, lng, radius, locale }).catch(() => []) : Promise.resolve([]),
        secondaryLocale ? getNearbySpecies({ lat, lng, radius, locale: secondaryLocale }).catch(() => []) : Promise.resolve([]),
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
      if (secondaryLocale) this.fillRecentSecondaryNames(secondaryLocale)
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

    const hasRecentTab = !!getUsername()

    if (!names.length && !(hasRecentTab && this.recentObs.length)) {
      this.tabsTarget.innerHTML = ""
      this.contentsTarget.innerHTML = `
        <div style="padding:2rem 1rem;text-align:center;color:var(--text-muted);">
          <p style="font-size:0.875rem;">No species match the current filters.</p>
        </div>`
      return
    }

    if (!this.activeTab || ((this.activeTab !== "Recent" || !hasRecentTab) && !groups[this.activeTab])) {
      this.activeTab = (hasRecentTab && this.recentObs.length) ? "Recent" : names[0]
    }

    const recentTab = `
        <a class="${this.activeTab === "Recent" ? "is-active" : ""}" data-tab="Recent"
           data-action="click->fieldguide#switchTab">
          🆕 <span class="dex-tab-label">Recent</span>
          <span class="dex-tab-badge">${this.recentObs.length}</span>
        </a>`

    this.tabsTarget.innerHTML = (hasRecentTab ? recentTab : "") + names.map(g => {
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
    this.contentsTarget.innerHTML = (hasRecentTab ? recentContent : "") + names.map(g => `
      <div class="dex-tab-content ${g === this.activeTab ? "is-active" : ""}" data-content="${g}">
        ${g === this.activeTab ? this.renderItems(groups[g]) : ""}
      </div>`
    ).join("")
  }

  async fillRecentSecondaryNames(secondaryLocale) {
    const missing = [...new Set(
      this.recentObs.map(o => o.taxon.id).filter(id => !this.secondaryNames[id])
    )].slice(0, 30)
    if (!missing.length) return
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        const id = missing[next++]
        try {
          const name = await getLocalizedName(id, secondaryLocale)
          if (name) this.secondaryNames[id] = name
        } catch { /* ignore */ }
      }
    }
    await Promise.all([worker(), worker(), worker()])
    if (this.activeTab === "Recent") {
      const panel = this.contentsTarget.querySelector('[data-content="Recent"]')
      if (panel && panel.classList.contains("is-active")) {
        panel.innerHTML = this.renderRecentItems()
          }
    }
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
           data-taxon-group="${getDisplayName(taxon.iconic_taxon_name)}"
           data-taxon-iconic="${taxon.iconic_taxon_name || ""}">
          <div class="dex-block-thumb">
            ${small
              ? `<img src="${small}" alt="${name}" loading="lazy">`
              : `<span style="font-size:1.4rem;">${icon}</span>`}
            ${seen ? `<span class="dex-seen-dot"></span>` : ""}
          </div>
          <div class="dex-block-body">
            <div class="dex-block-name">${name}${seen ? `<span class="dex-seen-check" aria-label="Seen">✓</span>` : ""}</div>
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

      const seasonPill = inSeason
        ? `<span class="dex-season-pill is-inseason">🌱 In season</span>`
        : soon
        ? `<span class="dex-season-pill is-soon">🔜 Coming soon</span>`
        : `<span class="dex-season-pill">❄ Off season</span>`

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
           data-taxon-group="${getDisplayName(taxon.iconic_taxon_name)}"
           data-taxon-iconic="${taxon.iconic_taxon_name || ""}">
          <div class="dex-block-thumb">
            ${photo
              ? `<img src="${photo}" alt="${name}" loading="lazy">`
              : `<span style="font-size:1.4rem;">${icon}</span>`}
            ${seen ? `<span class="dex-seen-dot"></span>` : ""}
          </div>
          <div class="dex-block-body">
            <div class="dex-block-name">${name}${seen ? `<span class="dex-seen-check" aria-label="Seen">✓</span>` : ""}</div>
            ${secondary ? `<div class="bookmark-secondary">${secondary}</div>` : ""}
            <div class="dex-block-sci">${taxon.name}</div>
            <div class="dex-block-footer">
              <span class="dex-block-meta">${count.toLocaleString()} obs</span>
              ${seasonPill}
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
    if (!e.target.open) {
      this.resetAreaPreviewToLocation()
      return
    }

    const L = await this.loadLeaflet()
    if (!this.areaMapInst) {
      const coords = getActiveCoords()
      const center = coords ? [coords.lat, coords.lng] : [20, 0]
      const zoom   = coords ? 8 : 3
      const radius = coords?.radius ?? this.pendingRadius ?? this.radiusValue
      this.pendingCenter = { lat: center[0], lng: center[1] }

      this.areaMapInst = L.map(this.areaMapTarget, {
        zoomControl: true, scrollWheelZoom: false,
      }).setView(center, zoom)

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 16,
      }).addTo(this.areaMapInst)

      this.areaCircle = L.circle(center, {
        radius: radius * 1000, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.08, weight: 2,
      }).addTo(this.areaMapInst)
      this.areaMarker = L.circleMarker(center, {
        radius: 6, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.9,
      }).addTo(this.areaMapInst)

      this.areaMapInst.on("moveend", () => this.syncAreaFromMap())
      this.areaMapInst.on("click", (ev) => this.areaMapInst?.panTo(ev.latlng))
      this.setAreaRadiusUI(radius)
    } else {
      this.syncAreaMapToCoords()
    }

    setTimeout(() => this.areaMapInst?.invalidateSize(), 50)
  }

  setAreaRadiusUI(radius) {
    this.pendingRadius = radius
    if (this.areaCircle) this.areaCircle.setRadius(radius * 1000)
    if (this.hasRadiusBadgeTarget) this.radiusBadgeTarget.textContent = `${radius} km radius`
    this.element.querySelectorAll(".dex-radius-pill").forEach(b => {
      b.classList.toggle("is-active", parseInt(b.dataset.radius, 10) === Number(radius))
    })
  }

  syncAreaFromMap() {
    if (!this.areaMapInst) return
    const c = this.areaMapInst.getCenter()
    this.pendingCenter = { lat: c.lat, lng: c.lng }
    this.areaCircle?.setLatLng(c)
    this.areaMarker?.setLatLng(c)
  }

  syncAreaMapToCoords() {
    const coords = getActiveCoords()
    if (!this.areaMapInst || !coords) return
    const center = [coords.lat, coords.lng]
    const radius = coords.radius ?? this.pendingRadius ?? this.radiusValue
    this.pendingCenter = { lat: coords.lat, lng: coords.lng }
    this.setAreaRadiusUI(radius)
    this.areaMapInst.setView(center, Math.max(this.areaMapInst.getZoom(), 8))
    this.areaCircle?.setLatLng(center)
    this.areaMarker?.setLatLng(center)
  }

  resetAreaPreviewToLocation() {
    const coords = getActiveCoords()
    const radius = coords?.radius ?? this.radiusValue
    this.pendingRadius = radius
    if (coords) this.pendingCenter = { lat: coords.lat, lng: coords.lng }
    if (this.areaCircle) this.areaCircle.setRadius(radius * 1000)
    if (this.hasRadiusBadgeTarget) this.radiusBadgeTarget.textContent = `${radius} km radius`
    this.element.querySelectorAll(".dex-radius-pill").forEach(b => {
      b.classList.toggle("is-active", parseInt(b.dataset.radius, 10) === Number(radius))
    })
    if (coords && this.areaMarker) {
      const center = [coords.lat, coords.lng]
      this.areaCircle?.setLatLng(center)
      this.areaMarker.setLatLng(center)
    }
  }

  selectRadius(e) {
    this.setAreaRadiusUI(parseInt(e.currentTarget.dataset.radius, 10))
  }

  useMapView() {
    const map = this.areaMapInst
    if (!map) return
    const center = map.getCenter()
    const bounds = map.getBounds()
    const radius = Math.max(1, Math.round(map.distance(center, bounds.getNorthEast()) / 1000))
    this.pendingCenter = { lat: center.lat, lng: center.lng }
    this.setAreaRadiusUI(radius)
    this.applyArea()
  }

  applyArea() {
    const center = this.pendingCenter || (this.areaMapInst ? this.areaMapInst.getCenter() : getActiveCoords())
    if (!center) return
    setActiveLocation(center.lat, center.lng, this.pendingRadius)
    if (this.hasAreaPickerTarget) this.areaPickerTarget.open = false
  }

  // ─── Species sheet ─────────────────────────────────────────────────────────

  openSheet(e) {
    e.preventDefault()
    const el = e.currentTarget
    const { taxonId, taxonName, taxonSci, taxonCount, taxonPhoto, taxonSeen, taxonInseason, taxonSoon, taxonSecondary } = el.dataset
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
      ? `<span class="dex-sheet-badge is-seen">✓ Seen</span>`
      : ""

    this.sheetBadgesTarget.innerHTML = `${seenBadge}${seasonBadge}`
    this.loadSheetEstablishment(taxonId)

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
    clearTimeout(this.sheetCloseTimer)
    clearTimeout(this.sheetSnapTimer)
    this.sheetTarget.style.transition = ""
    this.sheetTarget.style.transform = ""
    this.sheetDrag = null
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
    this.sheetLightboxAnnotationTarget.hidden = true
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
        annotations: p.annotations || [],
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
    const annotations = photo.annotations || []
    this.sheetLightboxAnnotationTarget.textContent = annotations.length ? `🏷 ${annotations.join(" · ")}` : ""
    this.sheetLightboxAnnotationTarget.hidden = !annotations.length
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

  async loadSheetEstablishment(taxonId) {
    const status = await getTaxonEstablishment(taxonId)
    if (!status || this.sheetTaxonId !== taxonId) return
    const labels = { native: "Native", endemic: "Endemic", introduced: "Introduced" }
    const cls = { native: "is-native", endemic: "is-endemic", introduced: "is-introduced" }[status.means] || ""
    const label = labels[status.means] || (status.means ? status.means[0].toUpperCase() + status.means.slice(1) : "")
    const place = String(status.place || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    this.sheetBadgesTarget.insertAdjacentHTML("beforeend",
      `<span class="dex-sheet-badge taxon-status-badge ${cls}">${label}${place ? ` · ${place}` : ""}</span>`)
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

    const heatUrl = `https://api.inaturalist.org/v1/heatmap/{z}/{x}/{y}.png?taxon_id=${taxonId}&quality_grade=research`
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
