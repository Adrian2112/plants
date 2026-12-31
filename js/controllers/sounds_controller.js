import { Controller } from "@hotwired/stimulus"
import { getSounds, sortRecordings } from "../services/xeno_canto_api.js"
import { getXenoCantoApiKey } from "../services/settings_service.js"
import { getActiveCoords } from "../services/location_service.js"

const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))

// General context for common Xeno-canto recording types.
const CALL_TYPE_GUIDES = [
  { test: /alarm|alert|warning/, text: "Alarm call — used to warn others or signal a nearby threat." },
  { test: /begging|food-beg/, text: "Begging call — used by young or dependent birds to ask for food." },
  { test: /flight/, text: "Flight call — given while flying, often to stay in contact with others." },
  { test: /mating|courtship|display/, text: "Mating call — used to attract a mate." },
  { test: /territor/, text: "Territorial call — used to warn rivals away from a territory." },
  { test: /drum/, text: "Drumming — repeated pecking used to advertise territory or attract a mate." },
  { test: /wing/, text: "Wing sound — mechanical sound made by the wings in flight." },
  { test: /song/, text: "Song — usually used to defend territory or attract a mate." },
  { test: /\bcalls?\b/, text: "Call — a contact or attention sound; its meaning varies by species." },
]

export default class extends Controller {
  static targets = ["container", "grid", "loadMore", "sort", "quality", "type", "typeWrap", "error"]

  connect() {
    this.sciName = null
    this.activeAudio = null
    this.activeBtn = null
    this.recordings = []
    this.sortMode = "best"
    this.qualityFilter = "all"
    this.typeFilter = "all"
    this.playTimer = null
    this.errorTimer = null
  }

  show({ detail: { taxon } }) {
    this.stopAudio()
    this.clearError()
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
        types.map(t => `<option value="${escHtml(t)}">${escHtml(t.charAt(0).toUpperCase() + t.slice(1))}</option>`).join("")
      if (!types.includes(this.typeFilter)) this.typeFilter = "all"
      this.typeTarget.value = this.typeFilter
      this.typeWrapTarget.hidden = false
    } else {
      this.typeFilter = "all"
      this.typeWrapTarget.hidden = true
    }
  }

  renderSounds() {
    this.stopAudio()
    let list = [...this.recordings]
    if (this.qualityFilter === "A") list = list.filter(r => r.q === "A")
    else if (this.qualityFilter === "AB") list = list.filter(r => r.q === "A" || r.q === "B")
    if (this.typeFilter !== "all") list = list.filter(r => String(r.type || "").trim() === this.typeFilter)

    const ranked = sortRecordings(list, this.sortMode)
    let visible = ranked.slice(0, 5)
    if (this.typeFilter === "all") {
      const typeKey = (r) => String(r.type || "").trim().toLowerCase() || "recording"
      const distinctTypes = new Set(ranked.map(typeKey))
      if (distinctTypes.size > 1) {
        // When showing all types, include the best recording of each type
        // instead of filling the list with several recordings of one type.
        const seen = new Set()
        visible = []
        for (const r of ranked) {
          const key = typeKey(r)
          if (seen.has(key)) continue
          seen.add(key)
          visible.push(r)
        }
      }
    }
    if (!visible.length) {
      this.gridTarget.innerHTML = `<p class="has-text-grey is-size-7">No recordings match these filters.</p>`
      return
    }
    this.gridTarget.innerHTML = visible.map(r => {
      const loc = roughLocation(r)
      const distance = r.distanceKm != null ? `${formatDistance(r.distanceKm)} away` : ""
      const locLine = [loc, distance].filter(Boolean).join(" · ")
      const metaLine = [formatDate(r.date), r.q ? `Quality ${r.q}` : ""].filter(Boolean).join(" · ")
      const typeLabel = formatType(r.type)
      const typeDesc = describeCallType(r.type)
      const details = formatRecordingDetails(r)
      const playUrl = r.playUrl || r.file || ""
      const fallbackUrl = r.file && r.file !== playUrl ? r.file : ""
      const xcUrl = r.url || (r.id ? `https://xeno-canto.org/${r.id}` : "")
      const credit = [
        r.rec ? `🎙 ${escHtml(r.rec)}` : "",
        xcUrl ? `<a href="${escHtml(xcUrl)}" target="_blank" rel="noopener">${r.id ? `XC${escHtml(r.id)}` : "Xeno-canto"} ↗</a>` : "",
      ].filter(Boolean).join(" · ")
      return `
        <div class="sound-item">
          <div class="sound-info">
            <div class="sound-type">${escHtml(typeLabel)}</div>
            ${typeDesc ? `<div class="sound-desc">${escHtml(typeDesc)}</div>` : ""}
            ${r.rmk ? `<div class="sound-remarks-wrap">
              <div class="sound-remarks" data-action="click->sounds#toggleRemarks" title="${escHtml(r.rmk)}">“${escHtml(r.rmk)}”</div>
              <button type="button" class="sound-more-btn" data-action="click->sounds#toggleRemarks" aria-expanded="false" hidden>More</button>
            </div>` : ""}
            ${locLine ? `<div class="sound-location">${escHtml(locLine)}</div>` : ""}
            ${details ? `<div class="sound-details">${escHtml(details)}</div>` : ""}
            ${metaLine ? `<div class="sound-meta has-text-grey is-size-7">${escHtml(metaLine)}</div>` : ""}
            ${credit ? `<div class="sound-credit">${credit}</div>` : ""}
          </div>
          <div class="sound-play-group">
            <span class="has-text-grey is-size-7">${formatLength(r.length)}</span>
            <button class="sound-play-btn" type="button"
                    data-file="${escHtml(playUrl)}"
                    data-fallback="${escHtml(fallbackUrl)}"
                    data-action="click->sounds#togglePlay"
                    aria-label="Play">▶</button>
          </div>
        </div>`
    }).join("")

    this.gridTarget.querySelectorAll(".sound-remarks-wrap").forEach(wrap => {
      const remarks = wrap.querySelector(".sound-remarks")
      const btn = wrap.querySelector(".sound-more-btn")
      if (!remarks || !btn) return
      const truncated = remarks.scrollHeight > remarks.clientHeight + 1
      wrap.classList.toggle("is-truncatable", truncated)
      btn.hidden = !truncated
    })
  }

  toggleRemarks(event) {
    const wrap = event.currentTarget.closest(".sound-remarks-wrap")
    const remarks = wrap?.querySelector(".sound-remarks")
    const btn = wrap?.querySelector(".sound-more-btn")
    if (!remarks || !btn || btn.hidden) return
    const expanded = remarks.classList.toggle("is-expanded")
    btn.textContent = expanded ? "Show less" : "More"
    btn.setAttribute("aria-expanded", String(expanded))
  }

  togglePlay(event) {
    const btn = event.currentTarget
    if (!btn) return

    if (this.activeBtn === btn && this.activeAudio) {
      this.stopAudio()
      return
    }

    this.stopAudio()
    const playUrl = btn.dataset.file || ""
    const fallbackUrl = btn.dataset.fallback || ""
    if (!playUrl) {
      this.showError("No audio file is available for this recording.")
      return
    }
    this.clearError()

    const audio = new Audio()
    audio.preload = "auto"
    this.activeAudio = audio
    this.activeBtn = btn
    btn.textContent = "…"
    btn.setAttribute("aria-label", "Loading")
    btn.dataset.active = "1"

    let usedFallback = false
    let started = false
    let attempt = 0

    const armTimeout = () => {
      clearTimeout(this.playTimer)
      this.playTimer = setTimeout(() => {
        if (this.activeAudio === audio && !started) fail()
      }, 15000)
    }

    const attemptPlay = (token) => {
      const p = audio.play()
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (this.activeAudio === audio && !started && token === attempt) fail()
        })
      }
    }

    const loadSource = (url) => {
      const token = ++attempt
      audio.src = url
      audio.load()
      armTimeout()
      attemptPlay(token)
    }

    const fail = () => {
      if (this.activeAudio !== audio) return
      clearTimeout(this.playTimer)
      if (!usedFallback && fallbackUrl && fallbackUrl !== playUrl) {
        usedFallback = true
        started = false
        loadSource(fallbackUrl)
        return
      }
      this.stopAudio()
      this.showError("Couldn't play this recording. It may be unavailable or blocked by the audio host.")
    }

    audio.addEventListener("playing", () => {
      if (this.activeAudio !== audio) return
      started = true
      clearTimeout(this.playTimer)
      this.playTimer = null
      btn.textContent = "⏹"
      btn.setAttribute("aria-label", "Stop")
    })
    audio.addEventListener("ended", () => {
      if (this.activeAudio === audio) this.stopAudio()
    })
    audio.addEventListener("error", () => {
      if (this.activeAudio === audio) fail()
    })

    loadSource(playUrl)
  }

  resetButton(btn) {
    if (!btn) return
    btn.textContent = "▶"
    btn.setAttribute("aria-label", "Play")
    delete btn.dataset.active
  }

  stopAudio(resetButtons = true) {
    clearTimeout(this.playTimer)
    this.playTimer = null
    const audio = this.activeAudio
    this.activeAudio = null
    this.activeBtn = null
    if (audio) {
      audio.onended = null
      audio.onerror = null
      audio.onplaying = null
      try {
        audio.pause()
        audio.removeAttribute("src")
        audio.load()
      } catch { /* ignore */ }
    }
    if (resetButtons && this.hasGridTarget) {
      this.gridTarget.querySelectorAll(".sound-play-btn").forEach(b => this.resetButton(b))
    }
  }

  clearError() {
    clearTimeout(this.errorTimer)
    this.errorTimer = null
    if (this.hasErrorTarget) {
      this.errorTarget.textContent = ""
      this.errorTarget.style.display = "none"
    }
  }

  showError(message) {
    if (!this.hasErrorTarget) return
    this.errorTarget.textContent = message
    this.errorTarget.style.display = ""
    clearTimeout(this.errorTimer)
    this.errorTimer = setTimeout(() => this.clearError(), 7000)
  }

  setNavLink(visible) {
    const link = document.querySelector("a[href='#section-sounds']")
    if (link) link.style.display = visible ? "" : "none"
  }

  skeletons() {
    return Array(4).fill(`<div class="sound-item skeleton" style="height:4rem;border-radius:6px;"></div>`).join("")
  }

  disconnect() {
    this.stopAudio()
    clearTimeout(this.errorTimer)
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

function describeCallType(type) {
  const raw = String(type || "").toLowerCase()
  if (!raw) return ""
  const guide = CALL_TYPE_GUIDES.find(g => g.test.test(raw))
  return guide?.text || ""
}

function formatRecordingDetails(rec) {
  const parts = []
  const sex = String(rec.sex || "").trim().toLowerCase()
  if (sex && sex !== "uncertain" && sex !== "unknown") parts.push(sex.charAt(0).toUpperCase() + sex.slice(1))
  const stage = String(rec.stage || "").trim()
  if (stage) parts.push(stage.charAt(0).toUpperCase() + stage.slice(1))
  const method = String(rec.method || "").trim()
  if (method) parts.push(method.charAt(0).toUpperCase() + method.slice(1))
  return parts.join(" · ")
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
