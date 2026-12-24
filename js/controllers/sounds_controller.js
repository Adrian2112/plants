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
      const locLine = [r.loc, r.distanceKm != null ? `${formatDistance(r.distanceKm)} away` : ""]
        .filter(Boolean).join(" · ")
      return `
        <div class="sound-item">
          <div class="sound-info">
            ${locLine ? `<div class="is-size-7">${locLine}</div>` : ""}
            <div class="has-text-grey is-size-7">${[r.q ? `Quality ${r.q}` : "", r.type, r.date, r.rec].filter(Boolean).join(" · ")}</div>
          </div>
          <div class="sound-play-group">
            <span class="has-text-grey is-size-7">${formatLength(r.length)}</span>
            <div class="is-flex" style="gap:0.3rem;">
              <button class="sound-play-btn" data-file="${r.file}" data-action="click->sounds#togglePlay" aria-label="Play">▶</button>
              <button class="sound-play-btn sound-download-btn" data-file="${r.file}" data-action="click->sounds#downloadSound" aria-label="Save offline" title="Save offline">⬇</button>
            </div>
          </div>
        </div>`
    }).join("")
    this.markCachedSounds()
  }

  markCachedSounds() {
    if (!("caches" in window)) return
    const buttons = [...this.gridTarget.querySelectorAll(".sound-download-btn")]
    if (!buttons.length) return
    caches.open("plantscope-audio-v1").then(async cache => {
      for (const btn of buttons) {
        const file = btn.dataset.file
        if (file && await cache.match(file).catch(() => null)) {
          btn.textContent = "✓"
          btn.title = "Saved offline"
        }
      }
    }).catch(() => {})
  }

  async downloadSound(event) {
    event.stopPropagation()
    const btn = event.currentTarget
    const file = btn.dataset.file
    if (!file || btn.dataset.busy) return
    btn.dataset.busy = "1"
    const prev = btn.textContent
    btn.textContent = "…"
    try {
      if (!("caches" in window)) throw new Error("no cache")
      const cache = await caches.open("plantscope-audio-v1")
      const existing = await cache.match(file).catch(() => null)
      if (!existing) {
        const res = await fetch(file, { mode: "no-cors" })
        await cache.put(file, res)
      }
      btn.textContent = "✓"
      btn.title = "Saved offline"
    } catch {
      btn.textContent = prev
      btn.title = "Couldn't save offline"
    } finally {
      delete btn.dataset.busy
    }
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
