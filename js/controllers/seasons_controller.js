import { Controller } from "@hotwired/stimulus"
import { getNearbySpeciesForMonth, getPhenologySpecies, getHistogram, searchTaxa, getObservationPhotos, pickDiversePhotos, getTaxonEstablishment, getUserSpeciesGlobal } from "../services/inat_api.js"
import { getBirdVocalizationsNearby } from "../services/xeno_canto_api.js"
import { getActiveCoords, getLocationName, onLocationChange, setActiveLocation } from "../services/location_service.js"
import { getPrimaryLanguage, getSecondaryLanguage, getXenoCantoApiKey, getUsername } from "../services/settings_service.js"
import { getFiltersForTaxon } from "../services/taxon_filters.js"
import { PhotoZoom } from "../lib/photo_zoom.js"
import { getEbirdSpeciesCode } from "../services/ebird_api.js"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"]

const TYPES = [
  { key: "plants",     label: "Plants",     icon: "🌿", taxonId: 47126 },
  { key: "birds",      label: "Birds",      icon: "🐦", taxonId: 3 },
  { key: "insects",    label: "Insects",    icon: "🦋", taxonId: 47158 },
  { key: "mammals",    label: "Mammals",    icon: "🦊", taxonId: 40151 },
  { key: "reptiles",   label: "Reptiles",   icon: "🦎", taxonId: 26036 },
  { key: "amphibians", label: "Amphibians", icon: "🐸", taxonId: 20978 },
  { key: "fish",       label: "Fish",       icon: "🐟", taxonId: 47178 },
  { key: "arachnids",  label: "Arachnids",  icon: "🕷", taxonId: 47119 },
  { key: "fungi",      label: "Fungi",      icon: "🍄", taxonId: 47170 },
  { key: "mollusks",   label: "Mollusks",   icon: "🐚", taxonId: 47115 },
]

const PHENOLOGY_CATEGORIES = [
  { key: "all",            label: "All plants",     icon: "🌿" },
  { key: "flowering",      label: "Flowering",      icon: "🌼", termId: 12, termValueId: 13 },
  { key: "fruiting",       label: "Fruiting",       icon: "🍓", termId: 12, termValueId: 14 },
  { key: "budding",        label: "Budding",        icon: "🌱", termId: 12, termValueId: 15 },
  { key: "green-leaves",   label: "Green Leaves",   icon: "🍃", termId: 36, termValueId: 38 },
  { key: "colored-leaves", label: "Colored Leaves", icon: "🍂", termId: 36, termValueId: 39 },
  { key: "leaf-buds",      label: "Leaf Buds",      icon: "🌿", termId: 36, termValueId: 37 },
  { key: "no-leaves",      label: "No Leaves",      icon: "🪵", termId: 36, termValueId: 40 },
]

const BIRD_CATEGORIES = [
  { key: "all",     label: "All birds", icon: "🐦" },
  { key: "singing", label: "Singing",   icon: "🎵", xcKey: "song" },
  { key: "calling", label: "Calling",   icon: "📣", xcKey: "call" },
]

const INITIAL_ROWS = 24
const PAGE_SIZE = 24

const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))

export default class extends Controller {
  static targets = [
    "location", "monthLabel", "todayBtn", "pulseScope", "pulsePeak", "monthPills", "typePills",
    "areaPicker", "areaMap", "radiusBadge",
    "summary", "resultsTitle", "resultsCount", "results",
    "qv", "qvBackdrop", "qvThumb", "qvName", "qvSecondary", "qvSci", "qvMeta", "qvBadges",
    "qvMapContainer", "qvChart", "qvFull", "qvMerlin",
    "qvLightbox", "qvLightboxImg", "qvLightboxAnnotation", "qvLightboxInfo", "qvLightboxCaption",
    "sheet", "sheetBackdrop", "sheetTitle", "sheetSub", "sheetList",
  ]

  connect() {
    this.month = new Date().getMonth() + 1
    this.typeKey = "plants"
    this.category = "flowering"
    this.countCache = new Map()
    this.listCache = new Map()
    this.xcCache = new Map()
    this.xcInflight = new Map()
    this.taxonCache = new Map()
    this.pulseCache = new Map()
    this.pulseData = null
    this.pulseRequest = 0
    this.currentCounts = new Map()
    this.countsContextKey = ""
    this.countsRequest = 0
    this.listRequest = 0
    this.loadTimer = null
    this.shown = INITIAL_ROWS
    this.listData = null
    this.listMonth = this.month
    this.listCategory = this.category
    this.sheetOpen = false
    this.seenIds = new Set()
    this.seenLoaded = false
    this.seenPromise = null
    this.qvTaxonId = null
    this.qvIconic = ""
    this.qvBadgeState = { seen: false, season: null, status: null }
    this.qvPhotosLoadedFor = null
    this.qvPhotosList = []
    this.qvPhotoIndex = 0
    this.qvMapInst = null
    this.qvHeatLayer = null
    this.areaMapInst = null
    this.areaCircle = null
    this.areaMarker = null
    this.pendingRadius = 50
    this.pendingCenter = null
    this.L = null
    this.qvPhotoZoom = this.hasQvLightboxTarget && this.hasQvLightboxImgTarget
      ? new PhotoZoom(this.qvLightboxTarget, this.qvLightboxImgTarget, {
          onSwipe: (dir) => dir > 0 ? this.nextQvPhoto() : this.prevQvPhoto(),
          onTap: () => this.nextQvPhoto(),
        })
      : null

    this.cleanupLocation = onLocationChange(() => {
      this.listCache.clear()
      this.xcCache.clear()
      this.currentCounts.clear()
      this.countsContextKey = ""
      this.pulseCache.clear()
      this.pulseData = null
      this.updateAreaLocationUI()
      this.renderHeader()
      this.loadAll()
    })

    this.onKeyDown = (e) => {
      if (e.key !== "Escape") return
      if (this.hasQvLightboxTarget && !this.qvLightboxTarget.hidden) this.closeQvPhoto()
      else if (this.hasQvTarget && !this.qvTarget.hidden) this.closeQuickView()
      else if (this.sheetOpen) this.closeListSheet()
    }
    document.addEventListener("keydown", this.onKeyDown)
    this.bindQvSwipeToClose()

    this.listObserver = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver((entries) => {
          if (entries.some(e => e.isIntersecting)) this.showMore()
        }, { rootMargin: "300px 0px" })
      : null

    this.renderHeader()
    this.resetAreaPreviewToLocation()
    this.loadAll()
  }

  disconnect() {
    this.cleanupLocation?.()
    document.removeEventListener("keydown", this.onKeyDown)
    clearTimeout(this.loadTimer)
    clearTimeout(this.qvTimer)
    this.listObserver?.disconnect()
    this.qvPhotoZoom?.destroy()
    if (this.qvDragHandlers) {
      const { start, move, end } = this.qvDragHandlers
      this.qvTarget.removeEventListener("touchstart", start)
      this.qvTarget.removeEventListener("touchmove", move)
      this.qvTarget.removeEventListener("touchend", end)
      this.qvTarget.removeEventListener("touchcancel", end)
    }
  }

  bindQvSwipeToClose() {
    const panel = this.qvTarget
    let startY = 0, startX = 0, lastY = 0, startTime = 0, dragging = false
    const start = (e) => {
      if (panel.hidden || e.touches.length !== 1) return
      if (e.target.closest("button, a, input, select, textarea, .leaflet-container")) return
      const t = e.touches[0]
      startY = t.clientY; startX = t.clientX; lastY = t.clientY; startTime = Date.now(); dragging = false
      clearTimeout(this.qvTimer)
    }
    const move = (e) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      const dy = t.clientY - startY
      const dx = t.clientX - startX
      if (!dragging) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) { startY = -9999; return }
        if (dy <= 0 || panel.scrollTop > 0) return
        if (dy > 6) { dragging = true; panel.style.transition = "none" }
      }
      if (!dragging) return
      e.preventDefault()
      lastY = t.clientY
      panel.style.transform = `translateY(${dy}px)`
    }
    const end = () => {
      if (!dragging) return
      dragging = false
      const dy = lastY - startY
      const elapsed = Math.max(1, Date.now() - startTime)
      const shouldClose = dy > 70 || (dy > 35 && dy / elapsed > 0.5)
      if (shouldClose) {
        panel.style.transition = "transform 0.18s ease"
        panel.style.transform = "translateY(110%)"
        this.qvTimer = setTimeout(() => this.closeQuickView(), 180)
      } else {
        panel.style.transition = "transform 0.2s ease"
        panel.style.transform = "translateY(0)"
        this.qvTimer = setTimeout(() => {
          if (!panel.hidden) { panel.style.transition = ""; panel.style.transform = "" }
        }, 200)
      }
    }
    this.qvDragHandlers = { start, move, end }
    panel.addEventListener("touchstart", start, { passive: true })
    panel.addEventListener("touchmove", move, { passive: false })
    panel.addEventListener("touchend", end, { passive: true })
    panel.addEventListener("touchcancel", end, { passive: true })
  }

  openQuickView(event) {
    const d = event.currentTarget.dataset
    const taxonId = String(d.taxonId || "")
    const photo = d.photo || ""
    this.qvTaxonId = taxonId
    this.qvIconic = d.iconic || ""

    this.qvThumbTarget.innerHTML = photo
      ? `<img src="${escHtml(photo.replace("small", "medium"))}" alt="${escHtml(d.name || "")}" style="width:100%;height:100%;object-fit:cover;">`
      : `<span style="font-size:2.5rem;">${d.icon || "🌿"}</span>`
    this.qvNameTarget.textContent = d.name || ""
    this.qvSecondaryTarget.textContent = d.secondary || ""
    this.qvSecondaryTarget.style.display = d.secondary ? "" : "none"
    this.qvSciTarget.textContent = d.sci || ""
    const count = Number(d.count || 0)
    const unit = d.unit || "observations"
    this.qvMetaTarget.textContent = d.count != null
      ? `${count.toLocaleString()} ${unit} in ${MONTHS[this.listMonth - 1]}`
      : (d.meta || "")
    this.qvFullTarget.href = `taxon.html?taxon_id=${encodeURIComponent(taxonId)}`
    this.qvMerlinTarget.style.display = "none"
    this.qvMerlinTarget.removeAttribute("href")
    this.qvChartTarget.innerHTML =
      `<div style="color:var(--text-muted);font-size:0.75rem;text-align:center;padding-top:0.5rem;">Loading…</div>`

    this.qvBadgeState = { seen: this.seenIds.has(Number(taxonId)), season: null, status: null }
    this.renderQvBadges()
    this.qvPhotosLoadedFor = null
    this.qvPhotosList = []
    this.qvPhotoIndex = 0
    this.qvLightboxTarget.hidden = true
    this.qvPhotoZoom?.reset()

    this.qvTarget.hidden = false
    this.qvBackdropTarget.hidden = false
    this.qvTarget.classList.remove("is-open")
    this.qvBackdropTarget.classList.remove("is-open")
    requestAnimationFrame(() => {
      if (!this.qvTarget.hidden) {
        this.qvTarget.classList.add("is-open")
        this.qvBackdropTarget.classList.add("is-open")
      }
    })

    this.loadQvMap(taxonId)
    this.loadQvChart(taxonId)
    this.loadQvEstablishment(taxonId)
    this.loadQvMerlin(taxonId, d.sci || "", d.name || "", this.qvIconic)
    this.loadSeenIds()
    this.qvFullTarget.focus({ preventScroll: true })
  }

  closeQuickView() {
    if (!this.hasQvTarget) return
    clearTimeout(this.qvTimer)
    this.qvTarget.style.transition = ""
    this.qvTarget.style.transform = ""
    this.qvTarget.classList.remove("is-open")
    this.qvBackdropTarget.classList.remove("is-open")
    this.qvTarget.hidden = true
    this.qvBackdropTarget.hidden = true
    if (this.hasQvLightboxTarget) this.qvLightboxTarget.hidden = true
    this.qvPhotoZoom?.reset()
  }

  // ─── Field Guide-style quick view details ─────────────────────────────────

  async loadSeenIds() {
    if (this.seenPromise) return this.seenPromise
    const username = getUsername()
    if (!username) {
      this.seenLoaded = true
      return Promise.resolve()
    }
    this.seenPromise = getUserSpeciesGlobal(username, { locale: getPrimaryLanguage() })
      .then(list => {
        this.seenIds = new Set(list.map(e => e.taxon?.id).filter(Boolean))
      })
      .catch(() => { /* seen badge is optional */ })
      .finally(() => {
        this.seenLoaded = true
        if (this.hasQvTarget && !this.qvTarget.hidden && this.qvTaxonId) {
          const seen = this.seenIds.has(Number(this.qvTaxonId))
          if (seen !== this.qvBadgeState.seen) {
            this.qvBadgeState.seen = seen
            this.renderQvBadges()
          }
        }
      })
    return this.seenPromise
  }

  renderQvBadges() {
    if (!this.hasQvBadgesTarget) return
    const st = this.qvBadgeState || {}
    let html = ""
    if (st.seen) html += `<span class="dex-sheet-badge is-seen">✓ Seen</span>`
    if (st.season === "in") {
      html += `<span class="dex-sheet-badge is-season">🌱 In season</span>`
    } else if (st.season === "soon") {
      html += `<span class="dex-sheet-badge" style="background:rgba(255,152,0,.12);color:#FFB74D;border-color:rgba(255,152,0,.3);">🔜 Coming soon</span>`
    } else if (st.season === "off") {
      html += `<span class="dex-sheet-badge" style="background:rgba(96,125,139,.12);color:#90a4ae;border-color:rgba(96,125,139,.3);">❄ Off season</span>`
    }
    if (st.status) {
      const labels = { native: "Native", endemic: "Endemic", introduced: "Introduced" }
      const cls = { native: "is-native", endemic: "is-endemic", introduced: "is-introduced" }[st.status.means] || ""
      const label = labels[st.status.means] || (st.status.means ? st.status.means[0].toUpperCase() + st.status.means.slice(1) : "")
      if (label) {
        const place = st.status.place ? ` · ${escHtml(st.status.place)}` : ""
        html += `<span class="dex-sheet-badge taxon-status-badge ${cls}">${escHtml(label)}${place}</span>`
      }
    }
    this.qvBadgesTarget.innerHTML = html
  }

  async loadQvEstablishment(taxonId) {
    const status = await getTaxonEstablishment(taxonId)
    if (!status || String(this.qvTaxonId) !== String(taxonId)) return
    this.qvBadgeState.status = status
    this.renderQvBadges()
  }

  async loadQvMerlin(taxonId, sciName, commonName, iconicTaxonName) {
    if (iconicTaxonName !== "Aves") return
    try {
      const code = await getEbirdSpeciesCode(sciName, commonName)
      if (!code || String(this.qvTaxonId) !== String(taxonId)) return
      this.qvMerlinTarget.href = `https://merlinbirds.org/species/${code}`
      this.qvMerlinTarget.style.display = ""
    } catch { /* optional */ }
  }

  async loadQvMap(taxonId) {
    const L = await this.loadLeaflet()
    if (this.qvTarget.hidden || String(this.qvTaxonId) !== String(taxonId)) return
    const el = this.qvMapContainerTarget
    const coords = getActiveCoords()

    if (!this.qvMapInst) {
      const center = coords ? [coords.lat, coords.lng] : [20, 0]
      this.qvMapInst = L.map(el, {
        zoomControl: true, scrollWheelZoom: false,
      }).setView(center, 9)

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 16,
      }).addTo(this.qvMapInst)

      if (coords) {
        L.circleMarker([coords.lat, coords.lng], {
          radius: 6, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.9, weight: 2,
        }).addTo(this.qvMapInst)
      }
    }

    const heatUrl = `https://api.inaturalist.org/v1/heatmap/{z}/{x}/{y}.png?taxon_id=${encodeURIComponent(taxonId)}&quality_grade=research`
    if (this.qvHeatLayer) {
      this.qvHeatLayer.setUrl(heatUrl)
    } else {
      this.qvHeatLayer = L.tileLayer(heatUrl, {
        opacity: 0.7, maxZoom: 16, keepBuffer: 0, updateWhenZooming: false,
      }).addTo(this.qvMapInst)
    }

    setTimeout(() => this.qvMapInst?.invalidateSize(), 80)
  }

  async loadQvChart(taxonId) {
    const coords = getActiveCoords()
    if (!coords) return
    try {
      const histogram = await getHistogram(taxonId, null, null, {
        lat: coords.lat, lng: coords.lng, radius: coords.radius ?? 50,
      })
      if (String(this.qvTaxonId) !== String(taxonId)) return
      this.renderQvChart(histogram)
      this.updateQvSeasonBadge(histogram)
    } catch { /* chart is optional */ }
  }

  renderQvChart(histogram) {
    const labels = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"]
    const counts = Array.from({ length: 12 }, (_, i) => Number(histogram?.[i + 1] ?? histogram?.[String(i + 1)] ?? 0) || 0)
    const max = Math.max(...counts, 1)
    const cur = new Date().getMonth()

    this.qvChartTarget.innerHTML = labels.map((m, i) => {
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

  updateQvSeasonBadge(histogram) {
    const cur = new Date().getMonth() + 1
    const next = cur === 12 ? 1 : cur + 1
    const thisMonth = Number(histogram?.[cur] ?? histogram?.[String(cur)] ?? 0) || 0
    const nextMonth = Number(histogram?.[next] ?? histogram?.[String(next)] ?? 0) || 0
    this.qvBadgeState.season = thisMonth > 0 ? "in" : nextMonth > 0 ? "soon" : "off"
    this.renderQvBadges()
  }

  // ─── Quick-look photo slideshow ────────────────────────────────────────────

  async openQvLightbox() {
    const taxonId = this.qvTaxonId
    if (!taxonId) return
    this.qvLightboxTarget.hidden = false
    this.qvPhotoZoom?.reset()
    this.qvLightboxImgTarget.removeAttribute("src")
    this.qvLightboxInfoTarget.innerHTML = ""
    this.qvLightboxAnnotationTarget.hidden = true
    this.qvLightboxCaptionTarget.textContent = "Loading photos…"
    if (this.qvPhotosLoadedFor !== taxonId) {
      await this.loadQvPhotoList(taxonId, this.qvIconic)
    }
    if (String(this.qvTaxonId) !== String(taxonId)) return
    if (!this.qvPhotosList?.length) {
      this.qvLightboxCaptionTarget.textContent = "No photos available"
      return
    }
    this.showQvPhoto(0)
  }

  async loadQvPhotoList(taxonId, iconicTaxonName) {
    this.qvPhotosLoadedFor = taxonId
    this.qvPhotosList = []

    const filters = getFiltersForTaxon(iconicTaxonName).filter(f => f.termId != null)
    const effective = filters.length ? filters : [{ label: "Photos", termId: null, termValueId: null }]

    const username = getUsername()
    const [sections, mine] = await Promise.all([
      Promise.all(effective.map(async (filter) => {
        try {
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

    const seenSrc = new Set()
    const seenObsGlobal = new Set()
    const pushPhoto = (label, p) => {
      const src = p.large || p.medium || p.small
      if (!src || seenSrc.has(src)) return
      if (p.obsId != null && seenObsGlobal.has(p.obsId)) return
      seenSrc.add(src)
      if (p.obsId != null) seenObsGlobal.add(p.obsId)
      this.qvPhotosList.push({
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

    if (!this.qvPhotosList.length) {
      try {
        const all = await getObservationPhotos(taxonId, { perPage: 10 })
        for (const p of pickDiversePhotos(all.photos, 6)) pushPhoto("Photos", p)
      } catch { /* ignore */ }
    }
  }

  showQvPhoto(i) {
    const list = this.qvPhotosList || []
    if (!list.length) return
    this.qvPhotoIndex = ((i % list.length) + list.length) % list.length
    const photo = list[this.qvPhotoIndex]
    this.qvPhotoZoom?.reset()
    this.qvLightboxImgTarget.src = photo.src.replace("square", "large")
    this.qvLightboxCaptionTarget.textContent = `${photo.label} · ${this.qvPhotoIndex + 1} of ${list.length}`
    const annotations = photo.annotations || []
    this.qvLightboxAnnotationTarget.textContent = annotations.length ? `🏷 ${annotations.join(" · ")}` : ""
    this.qvLightboxAnnotationTarget.hidden = !annotations.length
    const parts = []
    if (photo.attribution) parts.push(`<span>${escHtml(photo.attribution)}</span>`)
    if (photo.date) parts.push(`<span>${escHtml(photo.date)}</span>`)
    if (photo.place) parts.push(`<span>📍 ${escHtml(photo.place)}</span>`)
    if (photo.observer) parts.push(`<span>by ${escHtml(photo.observer)}</span>`)
    this.qvLightboxInfoTarget.innerHTML =
      parts.join(` <span>·</span> `) +
      (photo.obsId ? ` <a href="https://www.inaturalist.org/observations/${photo.obsId}" target="_blank" rel="noopener" data-action="click->seasons#stopQvLightboxClick">View on iNaturalist ↗</a>` : "")
    this.qvLightboxTarget.hidden = false
  }

  stopQvLightboxClick(e) {
    e.stopPropagation()
  }

  nextQvPhoto(e) {
    e?.stopPropagation()
    this.showQvPhoto((this.qvPhotoIndex || 0) + 1)
  }

  prevQvPhoto(e) {
    e?.stopPropagation()
    this.showQvPhoto((this.qvPhotoIndex || 0) - 1)
  }

  closeQvPhoto() {
    this.qvPhotoZoom?.reset()
    if (this.hasQvLightboxTarget) this.qvLightboxTarget.hidden = true
  }

  async loadLeaflet() {
    if (!this.L) this.L = await import("leaflet")
    return this.L
  }

  // ─── Map area picker ───────────────────────────────────────────────────────

  updateAreaLocationUI() {
    const coords = getActiveCoords()
    if (this.hasAreaPickerTarget && this.areaPickerTarget.open && this.areaMapInst && coords) {
      this.syncAreaMapToCoords()
    } else {
      this.resetAreaPreviewToLocation()
    }
  }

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
      const radius = coords?.radius ?? this.pendingRadius ?? 50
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
    const radius = coords.radius ?? this.pendingRadius ?? 50
    this.pendingCenter = { lat: coords.lat, lng: coords.lng }
    this.setAreaRadiusUI(radius)
    this.areaMapInst.setView(center, Math.max(this.areaMapInst.getZoom(), 8))
    this.areaCircle?.setLatLng(center)
    this.areaMarker?.setLatLng(center)
  }

  resetAreaPreviewToLocation() {
    const coords = getActiveCoords()
    const radius = coords?.radius ?? 50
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

  currentType() {
    return TYPES.find(t => t.key === this.typeKey) || TYPES[0]
  }

  categoriesForType(type) {
    if (type.key === "plants") return PHENOLOGY_CATEGORIES
    if (type.key === "birds") return BIRD_CATEGORIES
    return [{ key: "all", label: `All ${type.label.toLowerCase()}`, icon: type.icon, single: true }]
  }

  renderHeader() {
    const name = getLocationName() || "Your location"
    const type = this.currentType()
    const currentMonth = new Date().getMonth() + 1
    if (this.hasLocationTarget) this.locationTarget.textContent = name
    if (this.hasMonthLabelTarget) this.monthLabelTarget.textContent = MONTHS[this.month - 1]
    if (this.hasTodayBtnTarget) this.todayBtnTarget.hidden = this.month === currentMonth
    if (this.hasPulseScopeTarget) this.pulseScopeTarget.textContent = type.label
    if (this.hasTypePillsTarget) {
      this.typePillsTarget.innerHTML = TYPES.map(t =>
        `<button type="button" class="season-type-pill ${t.key === this.typeKey ? "is-active" : ""}"
          data-action="click->seasons#selectType" data-type="${t.key}">${t.icon} ${t.label}</button>`
      ).join("")
    }
    this.renderMonths()
  }

  renderMonths() {
    if (!this.hasMonthPillsTarget) return
    const currentMonth = new Date().getMonth() + 1
    const values = this.pulseData
      ? Array.from({ length: 12 }, (_, i) => Number(this.pulseData?.[i + 1] ?? this.pulseData?.[String(i + 1)] ?? 0) || 0)
      : null
    const max = values ? Math.max(...values, 1) : 1
    this.monthPillsTarget.innerHTML = MONTHS.map((_, i) => {
      const num = i + 1
      const h = values ? (values[i] ? Math.max(4, Math.round((values[i] / max) * 20)) : 3) : 5
      return `<button type="button" class="season-month-btn ${num === this.month ? "is-selected" : ""} ${num === currentMonth ? "is-current" : ""}"
        data-action="click->seasons#selectMonth" data-month="${num}" aria-label="${MONTHS[i]}">
        <span class="season-month-bar-wrap"><span class="season-month-bar" style="height:${h}px"></span></span>
        <span class="season-month-letter">${MONTH_LETTERS[i]}</span>
      </button>`
    }).join("")
    if (this.hasPulsePeakTarget) {
      if (!values || !values.some(v => v > 0)) {
        this.pulsePeakTarget.textContent = ""
      } else {
        let peakIdx = 0
        for (let i = 1; i < 12; i++) if (values[i] > values[peakIdx]) peakIdx = i
        this.pulsePeakTarget.textContent = `Peak · ${MONTHS[peakIdx]}`
      }
    }
  }

  async loadPulse() {
    const coords = getActiveCoords()
    if (!coords) return
    const type = this.currentType()
    if (!type.taxonId) return
    const radius = coords.radius ?? 50
    const key = [type.key, coords.lat, coords.lng, radius].join("|")
    if (this.pulseCache.has(key)) {
      this.pulseData = this.pulseCache.get(key)
      this.renderMonths()
      return
    }
    const requestId = ++this.pulseRequest
    this.pulseData = null
    this.renderMonths()
    try {
      const data = await getHistogram(type.taxonId, null, null, { lat: coords.lat, lng: coords.lng, radius })
      if (requestId !== this.pulseRequest) return
      this.pulseCache.set(key, data || {})
      this.pulseData = data || {}
      this.renderMonths()
    } catch { /* pulse is optional */ }
  }

  scheduleLoadAll() {
    clearTimeout(this.loadTimer)
    this.loadTimer = setTimeout(() => this.loadAll(), 200)
  }

  selectMonth(event) {
    const m = parseInt(event.currentTarget.dataset.month, 10)
    if (m === this.month) return
    this.month = m
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderHeader()
    this.scheduleLoadAll()
  }

  selectType(event) {
    const key = event.currentTarget.dataset.type
    if (!key || key === this.typeKey) return
    this.typeKey = key
    const type = this.currentType()
    this.category = type.key === "birds" ? "singing" : type.key === "plants" ? "flowering" : "all"
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderHeader()
    this.scheduleLoadAll()
  }

  prevMonth() {
    this.month = this.month === 1 ? 12 : this.month - 1
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderHeader()
    this.scheduleLoadAll()
  }

  nextMonth() {
    this.month = this.month === 12 ? 1 : this.month + 1
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderHeader()
    this.scheduleLoadAll()
  }

  resetMonth() {
    const current = new Date().getMonth() + 1
    if (this.month === current) return
    this.month = current
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderHeader()
    this.scheduleLoadAll()
  }

  selectCategory(event) {
    const key = event.currentTarget.dataset.category
    if (!key || key === this.category) return
    this.category = key
    this.shown = INITIAL_ROWS
    this.closeListSheet()
    this.renderSummary([...this.currentCounts.entries()].map(([k, count]) => ({ key: k, count })))
    this.loadList()
  }

  seasonContext() {
    const coords = getActiveCoords()
    if (!coords) return null
    return {
      lat: coords.lat,
      lng: coords.lng,
      radius: coords.radius ?? 50,
      month: this.month,
      locale: getPrimaryLanguage(),
      taxonId: this.currentType().taxonId,
      typeKey: this.typeKey,
    }
  }

  loadAll() {
    const ctx = this.seasonContext()
    if (!ctx) {
      this.renderNoLocation()
      return
    }
    this.loadPulse()
    this.loadCounts()
    this.loadList()
  }

  renderNoLocation() {
    if (this.hasLocationTarget) this.locationTarget.textContent = "No location set"
    if (this.hasSummaryTarget) { this.summaryTarget.innerHTML = ""; this.summaryTarget.style.display = "none" }
    if (this.hasResultsTitleTarget) this.resultsTitleTarget.textContent = "Seasons"
    if (this.hasResultsCountTarget) this.resultsCountTarget.textContent = ""
    if (this.hasResultsTarget) {
      this.resultsTarget.innerHTML = `
        <div class="season-empty">
          <div style="font-size:2rem;margin-bottom:.5rem;">📍</div>
          <p>Set a location from the menu (📍) to see what's in season near you.</p>
        </div>`
    }
  }

  getXcData(ctx) {
    const key = [ctx.lat, ctx.lng, ctx.month].join("|")
    if (this.xcCache.has(key)) return Promise.resolve(this.xcCache.get(key))
    if (this.xcInflight.has(key)) return this.xcInflight.get(key)
    const promise = getBirdVocalizationsNearby({ lat: ctx.lat, lng: ctx.lng, month: ctx.month })
      .then(data => {
        this.xcCache.set(key, data)
        this.xcInflight.delete(key)
        return data
      })
      .catch(err => {
        this.xcInflight.delete(key)
        throw err
      })
    this.xcInflight.set(key, promise)
    return promise
  }

  async loadCounts() {
    const ctx = this.seasonContext()
    if (!ctx) return
    const type = this.currentType()
    const cats = this.categoriesForType(type)

    if (cats.length <= 1) {
      if (this.hasSummaryTarget) { this.summaryTarget.innerHTML = ""; this.summaryTarget.style.display = "none" }
      return
    }

    const ctxKey = [ctx.lat, ctx.lng, ctx.radius, ctx.month, ctx.locale, type.key].join("|")
    if (this.countsContextKey !== ctxKey) {
      this.countsContextKey = ctxKey
      this.currentCounts = new Map()
    }
    const requestId = ++this.countsRequest
    this.renderSummary([...this.currentCounts.entries()].map(([k, count]) => ({ key: k, count })))

    const loadCat = async (cat) => {
      const cacheKey = `${ctxKey}|${cat.key}`
      if (this.countCache.has(cacheKey)) {
        this.currentCounts.set(cat.key, this.countCache.get(cacheKey))
        return
      }
      let count = null
      try {
        if (cat.xcKey) {
          if (getXenoCantoApiKey()) {
            const xc = await this.getXcData(ctx)
            count = (xc[cat.xcKey] || []).length
          }
        } else {
          const results = cat.termId
            ? await getPhenologySpecies({ ...ctx, termId: cat.termId, termValueId: cat.termValueId, perPage: 1 })
            : await getNearbySpeciesForMonth({ ...ctx, perPage: 1 })
          count = results.totalResults ?? results.length
        }
      } catch {
        count = null
      }
      this.countCache.set(cacheKey, count)
      this.currentCounts.set(cat.key, count)
      if (requestId === this.countsRequest) {
        this.renderSummary([...this.currentCounts.entries()].map(([k, v]) => ({ key: k, count: v })))
      }
    }

    const selected = cats.find(c => c.key === this.category) || cats[0]
    await loadCat(selected)
    const rest = cats.filter(c => c.key !== selected.key)
    const worker = async () => {
      while (rest.length && requestId === this.countsRequest) {
        await loadCat(rest.shift())
      }
    }
    Promise.all([worker(), worker()]).catch(() => {})
  }

  renderSummary(counts) {
    if (!this.hasSummaryTarget) return
    const cats = this.categoriesForType(this.currentType())
    if (cats.length <= 1) {
      this.summaryTarget.innerHTML = ""
      this.summaryTarget.style.display = "none"
      return
    }
    this.summaryTarget.style.display = ""
    this.summaryTarget.className = "season-summary" + (cats.length === 2 ? " cols-2" : cats.length === 3 ? " cols-3" : "")
    const byKey = new Map((counts || []).map(c => [c.key, c.count]))
    this.summaryTarget.innerHTML = cats.map(cat => {
      const count = byKey.get(cat.key)
      const active = cat.key === this.category ? "is-active" : ""
      const countText = count === undefined ? "…" : count === null ? "—" : count.toLocaleString()
      return `
        <button type="button" class="season-card ${active}" data-action="click->seasons#selectCategory" data-category="${cat.key}">
          <span class="season-card-icon">${cat.icon}</span>
          <span class="season-card-count">${countText}</span>
          <span class="season-card-label">${cat.label}</span>
        </button>`
    }).join("")
  }

  async resolveXcTaxon(sciName, locale) {
    const key = `${sciName.toLowerCase()}|${locale}`
    if (this.taxonCache.has(key)) return this.taxonCache.get(key)
    try {
      const results = await searchTaxa(sciName, locale)
      if (!results.length) { this.taxonCache.set(key, null); return null }
      const t = results.find(r => String(r.name || "").toLowerCase() === sciName.toLowerCase()) || results[0]
      this.taxonCache.set(key, t)
      return t
    } catch {
      return null
    }
  }

  async resolveOneXc(s, locale, secondaryLocale) {
    const t = await this.resolveXcTaxon(s.sciName, locale)
    if (!t) return null
    let secondary = ""
    if (secondaryLocale) {
      const sec = await this.resolveXcTaxon(s.sciName, secondaryLocale)
      secondary = sec?.preferred_common_name || ""
    }
    return { taxon: t, count: s.count, secondaryName: secondary }
  }

  async resolveXcSpecies(species, locale, secondaryLocale) {
    const top = species.slice(0, 12)
    const resolved = new Array(top.length).fill(null)
    let next = 0
    const worker = async () => {
      while (next < top.length) {
        const i = next++
        resolved[i] = await this.resolveOneXc(top[i], locale, secondaryLocale)
      }
    }
    await Promise.all([worker(), worker(), worker()])
    return resolved.filter(Boolean)
  }

  async loadList() {
    const ctx = this.seasonContext()
    if (!ctx) return
    const type = this.currentType()
    const cats = this.categoriesForType(type)
    if (!cats.some(c => c.key === this.category)) this.category = cats[0].key
    const category = this.category
    const cat = cats.find(c => c.key === category)
    const key = [ctx.lat, ctx.lng, ctx.radius, ctx.month, category, ctx.locale, type.key].join("|")
    const requestId = ++this.listRequest

    let data = this.listCache.get(key)
    if (!data) {
      this.listData = null
      if (this.hasResultsTitleTarget) this.resultsTitleTarget.innerHTML = `${cat.icon} ${cat.label} in ${MONTHS[ctx.month - 1]}`
      if (this.hasResultsCountTarget) this.resultsCountTarget.textContent = ""
      if (this.hasResultsTarget) {
        this.resultsTarget.innerHTML = `<div class="season-loading">Loading species…</div>`
      }
      try {
        const secondaryLocale = getSecondaryLanguage()
        if (cat.xcKey) {
          if (!getXenoCantoApiKey()) {
            throw new Error("NO_XC_KEY")
          }
          const xc = await this.getXcData(ctx)
          const species = xc[cat.xcKey] || []
          const cards = await this.resolveXcSpecies(species, ctx.locale, secondaryLocale)
          data = { results: cards, total: species.length }
        } else {
          const fetchFor = (locale) => cat.termId
            ? getPhenologySpecies({ ...ctx, locale, termId: cat.termId, termValueId: cat.termValueId, perPage: 500 })
            : getNearbySpeciesForMonth({ ...ctx, locale, perPage: 500 })
          const [results, secondaryResults] = await Promise.all([
            fetchFor(ctx.locale),
            secondaryLocale ? fetchFor(secondaryLocale).catch(() => []) : Promise.resolve([]),
          ])
          const secondaryMap = Object.fromEntries((secondaryResults || []).map(({ taxon }) => [taxon.id, taxon.preferred_common_name || ""]))
          data = {
            results: [...results].sort((a, b) => b.count - a.count),
            total: results.totalResults ?? results.length,
            secondaryMap,
          }
        }
        this.listCache.set(key, data)
      } catch (e) {
        if (requestId !== this.listRequest) return
        if (e?.message === "NO_XC_KEY") {
          if (this.hasResultsTitleTarget) this.resultsTitleTarget.innerHTML = `${cat.icon} ${cat.label} in ${MONTHS[ctx.month - 1]}`
          if (this.hasResultsCountTarget) this.resultsCountTarget.textContent = ""
          if (this.hasResultsTarget) {
            this.resultsTarget.innerHTML = `<div class="season-empty"><p>Add a Xeno-canto API key in <a href="#" data-action="click->settings#open">Settings</a> to see singing and calling birds near you.</p></div>`
          }
        } else if (this.hasResultsTarget) {
          this.resultsTarget.innerHTML = `<div class="season-empty"><p>Could not load seasonal data.</p></div>`
        }
        return
      }
    }
    if (requestId !== this.listRequest) return
    this.renderList(data, ctx.month, category)
  }

  renderList(data, month, category) {
    const cats = this.categoriesForType(this.currentType())
    const cat = cats.find(c => c.key === category) || cats[0]
    const { results, total } = data
    this.listData = data
    this.listMonth = month
    this.listCategory = category
    if (this.hasResultsTitleTarget) this.resultsTitleTarget.innerHTML = `${cat.icon} ${cat.label} in ${MONTHS[month - 1]}`
    if (this.hasResultsCountTarget) {
      const countLabel = total > results.length ? `${results.length} of ${total.toLocaleString()}` : total.toLocaleString()
      this.resultsCountTarget.textContent = `${countLabel} species`
    }
    this.renderResultRows()
  }

  rowHTML(item, cat) {
    const { count, taxon } = item
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    const name = taxon.preferred_common_name || taxon.name
    const secondary = item.secondaryName || this.listData?.secondaryMap?.[taxon.id] || ""
    const photo = taxon.default_photo?.square_url || ""
    const thumb = photo.replace("square", "small")
    const isXc = this.listCategory === "singing" || this.listCategory === "calling"
    const meta = isXc
      ? `${count.toLocaleString()} recording${count === 1 ? "" : "s"} in ${MONTHS[this.listMonth - 1]}`
      : `${count.toLocaleString()} obs in ${MONTHS[this.listMonth - 1]}`
    return `
      <button type="button" class="season-row"
        data-action="click->seasons#openQuickView"
        data-taxon-id="${taxon.id}"
        data-name="${esc(name)}"
        data-secondary="${esc(secondary)}"
        data-sci="${esc(taxon.name)}"
        data-photo="${esc(thumb)}"
        data-meta="${esc(meta)}"
        data-count="${Number(count) || 0}"
        data-unit="${isXc ? "recordings" : "observations"}"
        data-iconic="${esc(taxon.iconic_taxon_name || "")}"
        data-icon="${cat.icon}">
        <span class="season-row-thumb">
          ${photo ? `<img src="${thumb}" alt="${esc(name)}" loading="lazy">` : `<span>${cat.icon}</span>`}
        </span>
        <span class="season-row-body">
          <span class="season-row-name">${esc(name)}</span>
          ${secondary ? `<span class="season-row-secondary">${esc(secondary)}</span>` : ""}
          <span class="season-row-sci">${esc(taxon.name)}</span>
        </span>
        <span class="season-row-stat">
          <span class="season-row-count">${count.toLocaleString()}</span>
          <span class="season-row-unit">${isXc ? "recordings" : "obs"}</span>
        </span>
        <span class="season-row-chev" aria-hidden="true">›</span>
      </button>`
  }

  renderResultRows() {
    if (!this.hasResultsTarget) return
    const data = this.listData
    if (!data) return
    this.listObserver?.disconnect()
    const cats = this.categoriesForType(this.currentType())
    const cat = cats.find(c => c.key === this.listCategory) || cats[0]
    const results = data.results
    if (!results.length) {
      this.resultsTarget.innerHTML = `<div class="season-empty"><p>No observations matching ${cat.label.toLowerCase()} nearby in ${MONTHS[this.listMonth - 1]}.</p></div>`
      return
    }
    const visible = results.slice(0, this.shown)
    const remaining = results.length - visible.length
    const sentinel = remaining > 0 ? `<div class="season-list-sentinel" aria-hidden="true"></div>` : ""
    let actions = ""
    if (results.length > INITIAL_ROWS) {
      actions = `<div class="season-list-actions">
        <button type="button" class="season-action-btn season-action-primary" data-action="click->seasons#openListSheet">View all ${data.total.toLocaleString()} →</button>
      </div>`
    }
    this.resultsTarget.innerHTML = `<div class="season-list-card">${visible.map(item => this.rowHTML(item, cat)).join("")}${sentinel}</div>${actions}`
    if (remaining > 0) {
      const el = this.resultsTarget.querySelector(".season-list-sentinel")
      if (el && this.listObserver) this.listObserver.observe(el)
    }
  }

  showMore() {
    if (!this.listData) return
    if (this.shown >= this.listData.results.length) return
    this.shown = Math.min(this.listData.results.length, this.shown + PAGE_SIZE)
    this.renderResultRows()
  }

  openListSheet() {
    if (!this.listData || !this.hasSheetTarget) return
    const cats = this.categoriesForType(this.currentType())
    const cat = cats.find(c => c.key === this.listCategory) || cats[0]
    const { results, total } = this.listData
    this.sheetTitleTarget.innerHTML = `<span aria-hidden="true">${cat.icon}</span> ${cat.label} <span class="in">in ${MONTHS[this.listMonth - 1]}</span>`
    this.sheetSubTarget.textContent = `${total.toLocaleString()} species · sorted by observations`
    this.sheetListTarget.innerHTML = results.map(item => this.rowHTML(item, cat)).join("")
    this.sheetTarget.hidden = false
    this.sheetBackdropTarget.hidden = false
    this.sheetOpen = true
    this.sheetTarget.querySelector(".season-sheet-scroll").scrollTop = 0
  }

  closeListSheet() {
    if (!this.hasSheetTarget) return
    this.sheetOpen = false
    this.sheetTarget.hidden = true
    this.sheetBackdropTarget.hidden = true
  }
}
