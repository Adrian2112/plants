import { Controller } from "@hotwired/stimulus"
import { getSounds, sortRecordings } from "../services/xeno_canto_api.js"
import { getXenoCantoApiKey } from "../services/settings_service.js"
import { getActiveCoords } from "../services/location_service.js"

export default class extends Controller {
  static targets = ["container", "grid", "loadMore", "sort", "quality", "type", "typeWrap"]

  connect() {
    this.sciName = null
    this.activeAudio = null
    this.recordings = []
    this.sortMode = "best"
    this.qualityFilter = "all"
    this.typeFilter = "all"
  }

  show({ detail: { taxon } }) {
    this.stopAudio()
    const supported = ["Aves", "Mammalia", "Amphibia", "Insecta"]
    if (!supported.includes(taxon.iconic_taxon_name)) {
      this.containerTarget.style.display = "none"
      this.setNavLink(false)
      return
    }
    this.containerTarget.style.display = ""
    this.sciName = taxon.name

    if (!getXenoCantoApiKey()) {
      this.gridTarget.innerHTML = `<p class="has-text-grey is-size-7">Add a Xeno-canto API key in <a href="#" data-action="click->settings#open">Settings</a> to load sounds.</p>`
      this.loadMoreTarget.style.display = "none"
      return
    }

    this.gridTarget.innerHTML = this.skeletons()
    this.loadSounds()
  }

  onSortChange(event) {
    this.sortMode = event.currentTarget.value
    if (this.recordings.length) this.renderSounds()
  }

  onQualityChange(event) {
    this.qualityFilter = event.currentTarget.value
    if (this.recordings.length) this.renderSounds()
  }

  onTypeChange(event) {
    this.typeFilter = event.currentTarget.value
    if (this.recordings.length) this.renderSounds()
  }

  async loadSounds() {
    try {
      const { recordings } = await getSounds(this.sciName, getActiveCoords())
      this.recordings = recordings

      if (recordings.length === 0) {
        this.containerTarget.style.display = "none"
        this.setNavLink(false)
        return
      }

      if (this.hasSortTarget) this.sortMode = this.sortTarget.value || "best"
      this.populateTypeFilter()
      this.renderSounds()
      this.loadMoreTarget.style.display = "none"
      this.setNavLink(true)
    } catch {
      this.containerTarget.style.display = "none"
      this.setNavLink(false)
    }
  }

  populateTypeFilter() {
    if (!this.hasTypeTarget || !this.hasTypeWrapTarget) return
    const types = [...new Set(this.recordings.map(r => String(r.type || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
    if (types.length > 1) {
      this.typeTarget.innerHTML = `<option value="all">All types</option>` +
        types.map(t => `<option value="${t}">${t.charAt(0).toUpperCase() + t.slice(1)}</option>`).join("")
      if (!types.includes(this.typeFilter)) this.typeFilter = "all"
      this.typeTarget.value = this.typeFilter
      this.typeWrapTarget.hidden = false
    } else {
      this.typeFilter = "all"
      this.typeWrapTarget.hidden = true
    }
  }

  renderSounds() {
    let list = [...this.recordings]
    if (this.qualityFilter === "A") list = list.filter(r => r.q === "A")
    else if (this.qualityFilter === "AB") list = list.filter(r => r.q === "A" || r.q === "B")
    if (this.typeFilter !== "all") list = list.filter(r => String(r.type || "").trim() === this.typeFilter)

    const sorted = sortRecordings(list, this.sortMode).slice(0, 5)
    if (!sorted.length) {
      this.gridTarget.innerHTML = `<p class="has-text-grey is-size-7">No recordings match these filters.</p>`
      return
    }
    this.gridTarget.innerHTML = sorted.map(r => {
      const loc = roughLocation(r)
      const distance = r.distanceKm != null ? `${formatDistance(r.distanceKm)} away` : ""
      const locLine = [loc, distance].filter(Boolean).join(" · ")
      const metaLine = [formatDate(r.date), r.q ? `Quality ${r.q}` : ""].filter(Boolean).join(" · ")
      return `
        <div class="sound-item">
          <div class="sound-info">
            <div class="sound-type">${formatType(r.type)}</div>
            ${locLine ? `<div class="sound-location">${locLine}</div>` : ""}
            ${metaLine ? `<div class="sound-meta has-text-grey is-size-7">${metaLine}</div>` : ""}
          </div>
          <div class="sound-play-group">
            <span class="has-text-grey is-size-7">${formatLength(r.length)}</span>
            <button class="sound-play-btn" data-file="${r.file}" data-action="click->sounds#togglePlay" aria-label="Play">▶</button>
          </div>
        </div>`
    }).join("")
  }

  togglePlay(event) {
    const btn = event.currentTarget
    const file = btn.dataset.file

    if (this.activeAudio && !this.activeAudio.paused) {
      this.activeAudio.pause()
      this.activeAudio = null
      this.gridTarget.querySelectorAll(".sound-play-btn").forEach(b => b.textContent = "▶")
      if (btn.dataset.active) { delete btn.dataset.active; return }
    }

    const audio = new Audio(file)
    this.activeAudio = audio
    btn.textContent = "⏹"
    btn.dataset.active = "1"
    audio.play()
    audio.onended = () => { btn.textContent = "▶"; delete btn.dataset.active; this.activeAudio = null }
    audio.onerror = () => { btn.textContent = "▶"; delete btn.dataset.active; this.activeAudio = null }
  }

  setNavLink(visible) {
    const link = document.querySelector("a[href='#section-sounds']")
    if (link) link.style.display = visible ? "" : "none"
  }

  skeletons() {
    return Array(4).fill(`<div class="sound-item skeleton" style="height:4rem;border-radius:6px;"></div>`).join("")
  }

  stopAudio() {
    if (this.activeAudio) {
      this.activeAudio.pause()
      this.activeAudio = null
    }
  }

  disconnect() {
    this.stopAudio()
  }
}

function formatLength(len) {
  if (!len) return ""
  const parts = len.split(":")
  if (parts.length === 2) return `${parts[0]}m${parts[1]}s`
  return len
}

function formatDistance(km) {
  if (km < 1) return "<1 km"
  if (km < 10) return `${km.toFixed(1)} km`
  return `${Math.round(km).toLocaleString()} km`
}

function formatType(type) {
  const raw = String(type || "").trim()
  if (!raw) return "Recording"
  return raw.split(/[,/]+/).map(part => {
    const t = part.trim()
    return t ? t.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : ""
  }).filter(Boolean).join(" · ")
}

function roughLocation(rec) {
  const parts = String(rec.loc || "").split(",").map(s => s.trim()).filter(Boolean)
  if (parts.length >= 2) return parts.slice(-2).join(", ")
  return rec.cnt || parts[0] || ""
}

function formatDate(dateStr) {
  if (!dateStr) return ""
  const m = String(dateStr).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!m) return String(dateStr)
  const d = new Date(+m[1], +m[2] - 1, +m[3])
  if (isNaN(d)) return String(dateStr)
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
}
