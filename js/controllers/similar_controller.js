import { Controller } from "@hotwired/stimulus"
import { getSimilarSpecies, getLocalizedName, getHistogram, getObservationPhotos, pickDiversePhotos, getTaxonEstablishment, getUserSpeciesGlobal } from "../services/inat_api.js"
import { getActiveCoords } from "../services/location_service.js"
import { getPrimaryLanguage, getSecondaryLanguage, getUsername } from "../services/settings_service.js"
import { getFiltersForTaxon } from "../services/taxon_filters.js"
import { PhotoZoom } from "../lib/photo_zoom.js"
import { getEbirdSpeciesCode } from "../services/ebird_api.js"

const ICONIC_ICONS = {
  Aves: "🐦", Plantae: "🌿", Insecta: "🦋", Mammalia: "🦊", Reptilia: "🦎",
  Amphibia: "🐸", Actinopterygii: "🐟", Arachnida: "🕷", Fungi: "🍄", Mollusca: "🐚",
}

const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))

export default class extends Controller {
  static targets = [
    "grid",
    "qv", "qvBackdrop", "qvThumb", "qvName", "qvSecondary", "qvSci", "qvMeta", "qvBadges",
    "qvMapContainer", "qvChart", "qvFull", "qvMerlin",
    "qvLightbox", "qvLightboxImg", "qvLightboxAnnotation", "qvLightboxInfo", "qvLightboxCaption",
  ]

  connect() {
    this.requestId = 0
    this.qvTaxonId = null
    this.qvIconic = ""
    this.qvBadgeState = { seen: false, season: null, status: null }
    this.seenIds = new Set()
    this.seenPromise = null
    this.qvPhotosLoadedFor = null
    this.qvPhotosList = []
    this.qvPhotoIndex = 0
    this.qvMapInst = null
    this.qvHeatLayer = null
    this.L = null
    this.qvTimer = null
    this.qvPhotoZoom = this.hasQvLightboxTarget && this.hasQvLightboxImgTarget
      ? new PhotoZoom(this.qvLightboxTarget, this.qvLightboxImgTarget, {
          onSwipe: (dir) => dir > 0 ? this.nextQvPhoto() : this.prevQvPhoto(),
          onTap: () => this.nextQvPhoto(),
        })
      : null

    this.onKeyDown = (e) => {
      if (e.key !== "Escape") return
      if (this.hasQvLightboxTarget && !this.qvLightboxTarget.hidden) this.closeQvPhoto()
      else if (this.hasQvTarget && !this.qvTarget.hidden) this.closeQuickView()
    }
    document.addEventListener("keydown", this.onKeyDown)
    this.bindQvSwipeToClose()
  }

  disconnect() {
    document.removeEventListener("keydown", this.onKeyDown)
    clearTimeout(this.qvTimer)
    this.qvPhotoZoom?.destroy()
    if (this.qvDragHandlers) {
      const { start, move, end } = this.qvDragHandlers
      this.qvTarget.removeEventListener("touchstart", start)
      this.qvTarget.removeEventListener("touchmove", move)
      this.qvTarget.removeEventListener("touchend", end)
      this.qvTarget.removeEventListener("touchcancel", end)
    }
    this.qvMapInst?.remove()
  }

  async show({ detail: { taxon } }) {
    const id = ++this.requestId
    const coords = getActiveCoords() || {}
    try {
      const results = await getSimilarSpecies(taxon, {
        lat: coords.lat, lng: coords.lng, radius: coords.radius ?? 50,
        locale: getPrimaryLanguage(), limit: 4,
      })
      if (id !== this.requestId) return
      if (!results.length) {
        this.element.style.display = "none"
        this.setNavLink(false)
        return
      }
      const secondaryLocale = getSecondaryLanguage()
      const withSecondary = await Promise.all(results.map(async (r) => ({
        ...r,
        secondaryName: secondaryLocale
          ? await getLocalizedName(r.taxon.id, secondaryLocale).catch(() => null)
          : null,
      })))
      if (id !== this.requestId) return
      this.gridTarget.innerHTML = withSecondary.map(({ taxon: t, count, secondaryName }) => {
        const name = t.preferred_common_name || t.name
        const photo = t.default_photo?.square_url || ""
        const icon = ICONIC_ICONS[t.iconic_taxon_name] || "🌿"
        return `
          <a class="dex-similar-card" href="taxon.html?taxon_id=${t.id}"
             data-action="click->similar#openQuickView"
             data-taxon-id="${t.id}"
             data-taxon-name="${escHtml(name)}"
             data-taxon-sci="${escHtml(t.name)}"
             data-taxon-photo="${escHtml(photo)}"
             data-taxon-secondary="${escHtml(secondaryName || "")}"
             data-taxon-count="${Number(count) || 0}"
             data-taxon-iconic="${escHtml(t.iconic_taxon_name || "")}"
             data-taxon-icon="${icon}">
            <div class="dex-similar-thumb">
              ${photo ? `<img src="${photo.replace("square", "small")}" alt="${escHtml(name)}" loading="lazy">` : `<span style="font-size:1.6rem;">${icon}</span>`}
            </div>
            <div class="dex-similar-body">
              <div class="dex-similar-name">${escHtml(name)}</div>
              ${secondaryName ? `<div class="dex-similar-secondary">${escHtml(secondaryName)}</div>` : ""}
              <div class="dex-similar-sci">${escHtml(t.name)}</div>
              <div class="dex-similar-count">${Number(count).toLocaleString()} misidentifications</div>
            </div>
          </a>`
      }).join("")
      this.element.style.display = ""
      this.setNavLink(true)
    } catch {
      if (id === this.requestId) {
        this.element.style.display = "none"
        this.setNavLink(false)
      }
    }
  }

  setNavLink(visible) {
    const link = document.querySelector("a[href='#section-similar']")
    if (link) link.style.display = visible ? "" : "none"
  }

  // ─── Quick view species sheet ──────────────────────────────────────────────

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
    event.preventDefault()
    const d = event.currentTarget.dataset
    const taxonId = String(d.taxonId || "")
    if (!taxonId) return
    const photo = d.taxonPhoto || ""
    this.qvTaxonId = taxonId
    this.qvIconic = d.taxonIconic || ""

    this.qvThumbTarget.innerHTML = photo
      ? `<img src="${escHtml(photo.replace("square", "medium"))}" alt="${escHtml(d.taxonName || "")}" style="width:100%;height:100%;object-fit:cover;">`
      : `<span style="font-size:2.5rem;">${d.taxonIcon || "🌿"}</span>`
    this.qvNameTarget.textContent = d.taxonName || ""
    this.qvSecondaryTarget.textContent = d.taxonSecondary || ""
    this.qvSecondaryTarget.style.display = d.taxonSecondary ? "" : "none"
    this.qvSciTarget.textContent = d.taxonSci || ""
    const count = Number(d.taxonCount || 0)
    this.qvMetaTarget.textContent = `${count.toLocaleString()} misidentification${count === 1 ? "" : "s"} nearby`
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
    if (this.hasQvLightboxTarget) this.qvLightboxTarget.hidden = true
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
    this.loadQvMerlin(taxonId, d.taxonSci || "", d.taxonName || "", this.qvIconic)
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

  // ─── Quick view details ────────────────────────────────────────────────────

  async loadSeenIds() {
    if (this.seenPromise) return this.seenPromise
    const username = getUsername()
    if (!username) return Promise.resolve()
    this.seenPromise = getUserSpeciesGlobal(username, { locale: getPrimaryLanguage() })
      .then(list => {
        this.seenIds = new Set(list.map(e => e.taxon?.id).filter(Boolean))
      })
      .catch(() => { /* seen badge is optional */ })
      .finally(() => {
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
      (photo.obsId ? ` <a href="https://www.inaturalist.org/observations/${photo.obsId}" target="_blank" rel="noopener" data-action="click->similar#stopQvLightboxClick">View on iNaturalist ↗</a>` : "")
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
}
