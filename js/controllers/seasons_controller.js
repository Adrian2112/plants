import { Controller } from "@hotwired/stimulus"
import { getNearbySpeciesForMonth, getPhenologySpecies } from "../services/inat_api.js"
import { getActiveCoords, getLocationName, onLocationChange } from "../services/location_service.js"
import { getPrimaryLanguage } from "../services/settings_service.js"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

const CATEGORIES = [
  { key: "all",            label: "All species",   icon: "🌿" },
  { key: "flowering",      label: "Flowering",     icon: "🌼", termId: 12, termValueId: 13 },
  { key: "fruiting",       label: "Fruiting",      icon: "🍓", termId: 12, termValueId: 14 },
  { key: "budding",        label: "Budding",       icon: "🌱", termId: 12, termValueId: 15 },
  { key: "green-leaves",   label: "Green Leaves",  icon: "🍃", termId: 36, termValueId: 38 },
  { key: "colored-leaves", label: "Colored Leaves", icon: "🍂", termId: 36, termValueId: 39 },
  { key: "leaf-buds",      label: "Leaf Buds",     icon: "🌿", termId: 36, termValueId: 37 },
  { key: "no-leaves",      label: "No Leaves",     icon: "🪵", termId: 36, termValueId: 40 },
]

export default class extends Controller {
  static targets = ["location", "monthLabel", "monthPills", "summary", "resultsTitle", "results"]

  connect() {
    this.month = new Date().getMonth() + 1
    this.category = "flowering"
    this.countsCache = new Map()
    this.listCache = new Map()
    this.countsRequest = 0
    this.listRequest = 0

    this.cleanupLocation = onLocationChange(() => {
      this.countsCache.clear()
      this.listCache.clear()
      this.renderHeader()
      this.loadAll()
    })

    this.renderHeader()
    this.loadAll()
  }

  disconnect() {
    this.cleanupLocation?.()
  }

  renderHeader() {
    const name = getLocationName() || "Your location"
    if (this.hasLocationTarget) this.locationTarget.textContent = name
    if (this.hasMonthLabelTarget) this.monthLabelTarget.textContent = MONTHS[this.month - 1]
    if (this.hasMonthPillsTarget) {
      this.monthPillsTarget.innerHTML = MONTHS.map((m, i) => {
        const num = i + 1
        const current = num === new Date().getMonth() + 1
        return `<button type="button" class="season-month-pill ${num === this.month ? "is-active" : ""} ${current ? "is-current" : ""}"
          data-action="click->seasons#selectMonth" data-month="${num}">${m.slice(0, 3)}</button>`
      }).join("")
    }
  }

  selectMonth(event) {
    const m = parseInt(event.currentTarget.dataset.month, 10)
    if (m === this.month) return
    this.month = m
    this.renderHeader()
    this.loadAll()
  }

  prevMonth() {
    this.month = this.month === 1 ? 12 : this.month - 1
    this.renderHeader()
    this.loadAll()
  }

  nextMonth() {
    this.month = this.month === 12 ? 1 : this.month + 1
    this.renderHeader()
    this.loadAll()
  }

  resetMonth() {
    const current = new Date().getMonth() + 1
    if (this.month === current) return
    this.month = current
    this.renderHeader()
    this.loadAll()
  }

  selectCategory(event) {
    const key = event.currentTarget.dataset.category
    if (!key || key === this.category) return
    this.category = key
    this.renderSummary(this._lastCounts)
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
    }
  }

  loadAll() {
    const ctx = this.seasonContext()
    if (!ctx) {
      this.renderNoLocation()
      return
    }
    this.loadCounts()
    this.loadList()
  }

  renderNoLocation() {
    if (this.hasLocationTarget) this.locationTarget.textContent = "No location set"
    if (this.hasSummaryTarget) this.summaryTarget.innerHTML = ""
    if (this.hasResultsTitleTarget) this.resultsTitleTarget.textContent = "Seasons"
    if (this.hasResultsTarget) {
      this.resultsTarget.innerHTML = `
        <div class="season-empty">
          <div style="font-size:2rem;margin-bottom:.5rem;">📍</div>
          <p>Set a location from the menu (📍) to see what's in season near you.</p>
        </div>`
    }
  }

  async loadCounts() {
    const ctx = this.seasonContext()
    if (!ctx) return
    const key = [ctx.lat, ctx.lng, ctx.radius, ctx.month, ctx.locale].join("|")
    if (!this.countsCache.has(key)) {
      this.renderSummary(null)
      const requestId = ++this.countsRequest
      try {
        const counts = await Promise.all(CATEGORIES.map(async (cat) => {
          try {
            const results = cat.key === "all"
              ? await getNearbySpeciesForMonth({ ...ctx, perPage: 1 })
              : await getPhenologySpecies({ ...ctx, termId: cat.termId, termValueId: cat.termValueId, perPage: 1 })
            return { key: cat.key, count: results.totalResults ?? results.length }
          } catch {
            return { key: cat.key, count: null }
          }
        }))
        this.countsCache.set(key, counts)
        if (requestId === this.countsRequest) {
          this._lastCounts = counts
          this.renderSummary(counts)
        }
      } catch {
        if (requestId === this.countsRequest) this.renderSummary([])
      }
      return
    }
    this._lastCounts = this.countsCache.get(key)
    this.renderSummary(this._lastCounts)
  }

  renderSummary(counts) {
    if (!this.hasSummaryTarget) return
    const byKey = new Map((counts || []).map(c => [c.key, c.count]))
    this.summaryTarget.innerHTML = CATEGORIES.map(cat => {
      const count = byKey.get(cat.key)
      const active = cat.key === this.category ? "is-active" : ""
      const countText = counts == null ? "…" : (count == null ? "—" : count.toLocaleString())
      return `
        <button type="button" class="season-card ${active}" data-action="click->seasons#selectCategory" data-category="${cat.key}">
          <span class="season-card-icon">${cat.icon}</span>
          <span class="season-card-count">${countText}</span>
          <span class="season-card-label">${cat.label}</span>
        </button>`
    }).join("")
  }

  async loadList() {
    const ctx = this.seasonContext()
    if (!ctx) return
    const category = this.category
    const key = [ctx.lat, ctx.lng, ctx.radius, ctx.month, category, ctx.locale].join("|")
    const requestId = ++this.listRequest

    let data = this.listCache.get(key)
    if (!data) {
      if (this.hasResultsTarget) {
        this.resultsTarget.innerHTML = `<div class="season-loading">Loading species…</div>`
      }
      try {
        const cat = CATEGORIES.find(c => c.key === category)
        const results = category === "all"
          ? await getNearbySpeciesForMonth({ ...ctx, perPage: 500 })
          : await getPhenologySpecies({ ...ctx, termId: cat.termId, termValueId: cat.termValueId, perPage: 500 })
        data = {
          results: [...results].sort((a, b) => b.count - a.count),
          total: results.totalResults ?? results.length,
        }
        this.listCache.set(key, data)
      } catch {
        if (requestId === this.listRequest) {
          if (this.hasResultsTarget) this.resultsTarget.innerHTML = `<div class="season-empty"><p>Could not load seasonal data.</p></div>`
        }
        return
      }
    }
    if (requestId !== this.listRequest) return
    this.renderList(data, ctx.month, category)
  }

  renderList({ results, total }, month, category) {
    const cat = CATEGORIES.find(c => c.key === category) || CATEGORIES[0]
    if (this.hasResultsTitleTarget) {
      const countLabel = total > results.length
        ? `${results.length} of ${total.toLocaleString()}`
        : total.toLocaleString()
      this.resultsTitleTarget.innerHTML = `${cat.icon} ${cat.label} in ${MONTHS[month - 1]} <span class="season-count-label">${countLabel} species</span>`
    }
    if (!this.hasResultsTarget) return
    if (!results.length) {
      this.resultsTarget.innerHTML = `<div class="season-empty"><p>No observations matching ${cat.label.toLowerCase()} nearby in ${MONTHS[month - 1]}.</p></div>`
      return
    }
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    this.resultsTarget.innerHTML = `<div class="season-grid">` + results.map(({ count, taxon }) => {
      const name = taxon.preferred_common_name || taxon.name
      const photo = taxon.default_photo?.square_url || ""
      return `
        <a class="season-species-card" href="taxon.html?taxon_id=${taxon.id}">
          <div class="season-species-thumb">
            ${photo ? `<img src="${photo.replace("square", "small")}" alt="${esc(name)}" loading="lazy">` : `<span style="font-size:1.8rem;">🌿</span>`}
          </div>
          <div class="season-species-body">
            <div class="season-species-name">${esc(name)}</div>
            <div class="season-species-sci">${esc(taxon.name)}</div>
            <div class="season-species-meta">${count.toLocaleString()} obs in ${MONTHS[month - 1]}</div>
          </div>
        </a>`
    }).join("") + `</div>`
  }
}
