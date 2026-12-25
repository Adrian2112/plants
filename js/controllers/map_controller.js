import { Controller } from "@hotwired/stimulus"
import { onCoordsReady, getActiveCoords, setActiveLocation, isCustomLocation, isLocationEnabled, onLocationChange } from "../services/location_service.js"
import { getObservationsInBounds, getLocalizedName } from "../services/inat_api.js"
import { getPrimaryLanguage, getSecondaryLanguage } from "../services/settings_service.js"

const DEFAULT_CENTER = [20, 0]
const DEFAULT_ZOOM = 3
const USER_ZOOM = 8
const OBSERVATION_MIN_ZOOM = 12
const OBSERVATION_LIMIT = 100

export default class extends Controller {
  static targets = ["container", "viewToggle", "obsHint", "casualToggle"]

  connect() {
    this.map = null
    this.L = null
    this.heatmapLayer = null
    this.observationLayer = null
    this.taxonId = null
    this.speciesName = ""
    this.speciesSecondary = ""
    this.customMarker = null
    this.obsTimer = null
    this.obsRequestId = 0
    this.includeCasual = false
    this.secondaryCache = new Map()
    this.cleanupLocationListener = onLocationChange(() => {
      if (!isCustomLocation() && this.customMarker) {
        this.customMarker.remove()
        this.customMarker = null
      }
      if (this.map) this.renderViewToggle()
    })
  }

  disconnect() {
    this.cleanupLocationListener?.()
    clearTimeout(this.obsTimer)
  }

  async show({ detail: { taxon } }) {
    this.taxonId = taxon.id
    this.speciesName = taxon.preferred_common_name || taxon.name

    if (getSecondaryLanguage()) {
      getLocalizedName(taxon.id, getSecondaryLanguage())
        .then(name => { this.speciesSecondary = name || "" })
        .catch(() => {})
    }

    if (!this.L) this.L = await import("leaflet")
    const L = this.L

    if (!this.map) {
      this.map = L.map(this.containerTarget, { zoomControl: true, scrollWheelZoom: false }).setView(DEFAULT_CENTER, DEFAULT_ZOOM)

      this.containerTarget.addEventListener("wheel", (e) => {
        if (e.ctrlKey || e.metaKey) {
          this.map.scrollWheelZoom.enable()
        } else {
          this.map.scrollWheelZoom.disable()
        }
      })
      this.containerTarget._map = this.map

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 16,
      }).addTo(this.map)

      if (isCustomLocation()) {
        this.restoreCustomLocation(L)
      }
      this.locateUser(L)
      this.map.on("zoomend moveend", () => this.scheduleObservationPins())
    }

    this.renderViewToggle()

    const heatUrl = this.heatmapUrl()
    if (this.heatmapLayer) {
      this.heatmapLayer.setUrl(heatUrl)
    } else {
      this.heatmapLayer = L.tileLayer(heatUrl, {
        opacity: 0.5, maxZoom: 16, keepBuffer: 0, updateWhenZooming: false,
      }).addTo(this.map)
    }
    this.renderCasualToggle()

    if (!this.observationLayer) {
      this.observationLayer = L.layerGroup().addTo(this.map)
    } else {
      this.observationLayer.clearLayers()
    }
    this.scheduleObservationPins()

    setTimeout(() => this.map.invalidateSize(), 100)
  }

  heatmapUrl() {
    const grade = this.includeCasual ? "" : "&quality_grade=research"
    return `https://api.inaturalist.org/v1/heatmap/{z}/{x}/{y}.png?taxon_id=${this.taxonId}${grade}`
  }

  renderCasualToggle() {
    if (!this.hasCasualToggleTarget) return
    const btn = this.casualToggleTarget
    btn.classList.toggle("is-success", this.includeCasual)
    btn.classList.toggle("is-outlined", !this.includeCasual)
    btn.setAttribute("aria-pressed", String(this.includeCasual))
    btn.textContent = this.includeCasual ? "✓ Including casual" : "Include casual"
  }

  toggleCasual() {
    this.includeCasual = !this.includeCasual
    this.renderCasualToggle()
    if (this.heatmapLayer) this.heatmapLayer.setUrl(this.heatmapUrl())
    this.scheduleObservationPins()
  }

  setObsHint(text) {
    if (this.hasObsHintTarget) this.obsHintTarget.textContent = text
  }

  scheduleObservationPins() {
    clearTimeout(this.obsTimer)
    if (!this.map || !this.taxonId) return
    if (this.map.getZoom() < OBSERVATION_MIN_ZOOM) {
      this.obsRequestId++
      this.observationLayer?.clearLayers()
      this.setObsHint(this.includeCasual ? "Zoom in to see individual observations" : "Zoom in to see individual research-grade observations")
      return
    }
    this.setObsHint("Loading observations…")
    this.obsTimer = setTimeout(() => this.loadObservationPins(), 300)
  }

  async loadObservationPins() {
    if (!this.map || !this.L || !this.taxonId || !this.observationLayer) return
    if (this.map.getZoom() < OBSERVATION_MIN_ZOOM) return
    const bounds = this.map.getBounds()
    const sw = bounds.getSouthWest()
    const ne = bounds.getNorthEast()
    const requestId = ++this.obsRequestId
    try {
      const { observations, total } = await getObservationsInBounds({
        taxonId: this.taxonId,
        swlat: sw.lat, swlng: sw.lng, nelat: ne.lat, nelng: ne.lng,
        perPage: OBSERVATION_LIMIT,
        locale: getPrimaryLanguage(),
        qualityGrade: this.includeCasual ? null : "research",
      })
      if (requestId !== this.obsRequestId) return
      this.renderObservationPins(observations, total)
    } catch {
      if (requestId === this.obsRequestId) this.setObsHint("Could not load observations")
    }
  }

  renderObservationPins(observations, total) {
    const L = this.L
    this.observationLayer.clearLayers()
    let shown = 0
    for (const obs of observations) {
      const coords = obs.geojson?.coordinates || obs.location?.split(",")?.map(Number).reverse()
      if (!coords || coords.length < 2) continue
      const lat = coords[1], lng = coords[0]
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      const isCasual = obs.quality_grade === "casual"
      const marker = L.circleMarker([lat, lng], {
        radius: 5, color: "#ffffff", weight: 1.5,
        fillColor: isCasual ? "#FFB74D" : "#4CAF50", fillOpacity: 0.95,
      })
      marker.bindPopup(() => this.observationPopupHTML(obs), { maxWidth: 270, minWidth: 220, className: "obs-map-popup" })
      marker.on("popupopen", (e) => this.loadPopupSecondary(e.popup, obs))
      marker.addTo(this.observationLayer)
      shown++
    }
    if (!shown) {
      this.setObsHint("No research-grade observations with photos in this view")
    } else {
      const countLabel = total > shown ? `${shown} of ${total.toLocaleString()}` : shown.toLocaleString()
      this.setObsHint(`${countLabel} observation${shown === 1 ? "" : "s"} in view · tap a pin for details`)
    }
  }

  observationPopupHTML(obs) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    const taxon = obs.taxon || {}
    const sameTaxon = taxon.id === this.taxonId
    const name = taxon.preferred_common_name || this.speciesName || taxon.name || ""
    const secondary = sameTaxon ? this.speciesSecondary : ""
    const sci = taxon.name || ""
    const photo = obs.photos?.[0]?.url || taxon.default_photo?.square_url || ""
    const photoSmall = photo ? photo.replace("square", "small") : ""
    const metaParts = []
    if (obs.observed_on) metaParts.push(`📅 ${esc(obs.observed_on)}`)
    if (obs.place_guess) metaParts.push(`📍 ${esc(obs.place_guess)}`)
    const observer = obs.user?.login || ""
    return `
      <div class="map-obs-popup">
        <div class="map-obs-head">
          ${photoSmall ? `<img src="${esc(photoSmall)}" alt="${esc(name)}" loading="lazy">` : ""}
          <div class="map-obs-titles">
            <div class="map-obs-name">${esc(name)}</div>
            ${secondary ? `<div class="map-obs-secondary">${esc(secondary)}</div>` : `<div class="map-obs-secondary" style="display:none;"></div>`}
            ${sci ? `<div class="map-obs-sci">${esc(sci)}</div>` : ""}
          </div>
        </div>
        ${metaParts.length ? `<div class="map-obs-meta">${metaParts.join(" · ")}</div>` : ""}
        ${observer ? `<div class="map-obs-meta">by ${esc(observer)}</div>` : ""}
        ${obs.quality_grade === "casual" ? `<div class="map-obs-meta"><span class="map-obs-casual-badge">Casual</span></div>` : ""}
        <a class="map-obs-link" href="https://www.inaturalist.org/observations/${obs.id}" target="_blank" rel="noopener">View on iNaturalist ↗</a>
      </div>`
  }

  async loadPopupSecondary(popup, obs) {
    const taxonId = obs.taxon?.id
    const secondaryLocale = getSecondaryLanguage()
    if (!taxonId || !secondaryLocale) return
    let secondary = this.secondaryCache.get(taxonId)
    if (secondary === undefined) {
      secondary = await getLocalizedName(taxonId, secondaryLocale).catch(() => null)
      this.secondaryCache.set(taxonId, secondary)
    }
    if (!secondary) return
    const primary = obs.taxon?.preferred_common_name || this.speciesName || ""
    if (secondary === primary) return
    const root = popup.getElement()
    if (!root) return
    let el = root.querySelector(".map-obs-secondary")
    if (!el) {
      const nameEl = root.querySelector(".map-obs-name")
      if (!nameEl) return
      el = document.createElement("div")
      el.className = "map-obs-secondary"
      nameEl.insertAdjacentElement("afterend", el)
    }
    el.textContent = secondary
    el.style.display = ""
  }

  renderViewToggle() {
    const active = isLocationEnabled() && isCustomLocation()
    this.viewToggleTarget.innerHTML = `
      <button class="button is-small ${active ? "is-success" : "is-outlined"}"
        data-action="click->map#filterByMapView"
        style="border-radius:999px;font-size:0.75rem;">
        🗺 Filter by map view
      </button>
    `
  }

  filterByMapView() {
    const center = this.map.getCenter()
    const bounds = this.map.getBounds()
    const radiusKm = Math.round(this.map.distance(center, bounds.getNorthEast()) / 1000)

    if (this.customMarker) this.customMarker.remove()
    this.customMarker = this.L.circleMarker([center.lat, center.lng], {
      radius: 6, color: "#ff9800", fillColor: "#ff9800", fillOpacity: 0.9,
    }).addTo(this.map)

    setActiveLocation(center.lat, center.lng, radiusKm)
  }

  restoreCustomLocation(L) {
    const coords = getActiveCoords()
    if (!coords) return
    this.map.setView([coords.lat, coords.lng], USER_ZOOM)
    if (this.customMarker) this.customMarker.remove()
    this.customMarker = L.circleMarker([coords.lat, coords.lng], {
      radius: 6, color: "#ff9800", fillColor: "#ff9800", fillOpacity: 0.9,
    }).addTo(this.map)
  }

  locateUser(L) {
    onCoordsReady(({ lat, lng }) => {
      if (!isCustomLocation()) this.map.setView([lat, lng], USER_ZOOM)
      L.circleMarker([lat, lng], {
        radius: 6, color: "#4CAF50", fillColor: "#4CAF50", fillOpacity: 0.8,
      }).addTo(this.map)
    })
  }
}
