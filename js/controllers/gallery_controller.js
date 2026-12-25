import { Controller } from "@hotwired/stimulus"
import { getObservationPhotos } from "../services/inat_api.js"
import { getActiveCoords, onLocationChange } from "../services/location_service.js"
import { getFiltersForTaxon } from "../services/taxon_filters.js"
import { getUsername } from "../services/settings_service.js"
import { PhotoZoom } from "../lib/photo_zoom.js"

export default class extends Controller {
  static targets = ["tabs", "grid", "empty", "loadMore", "mineSection", "mineGrid", "lightbox", "lightboxImg", "lightboxCaption", "fallbackNote"]

  connect() {
    this.taxonId = null
    this.filters = []
    this.currentFilter = 0
    this.loading = false
    this.allPhotos = []
    this.photoPool = []
    this.poolIndex = 0
    this.nextObsPage = 1
    this.loadedObservations = 0
    this.totalObservations = 0
    this.batchSize = 12
    this.usingFallback = false
    this.minePhotos = []
    this.lightboxPhotos = []
    this.lightboxIndex = 0

    this.handleKey = this.handleKey.bind(this)
    this.photoZoom = new PhotoZoom(this.lightboxTarget, this.lightboxImgTarget, {
      onSwipe: (dir) => dir > 0 ? this.nextPhoto() : this.prevPhoto(),
    })

    this.cleanupLocationListener = onLocationChange(() => {
      if (this.taxonId) this.switchFilter(this.currentFilter)
    })
  }

  disconnect() {
    this.cleanupLocationListener?.()
    this.photoZoom?.destroy()
  }

  show({ detail: { taxon } }) {
    this.taxonId = taxon.id
    this.filters = getFiltersForTaxon(taxon.iconic_taxon_name)
    this.renderTabs()
    this.switchFilter(0)
    this.loadMinePhotos()
  }

  // Tabs & main grid

  renderTabs() {
    this.tabsTarget.innerHTML = this.filters.map((f, i) =>
      `<li class="${i === 0 ? "is-active" : ""}">
        <a data-action="click->gallery#onTabClick" data-index="${i}">${f.label}</a>
      </li>`
    ).join("")
  }

  onTabClick(event) {
    event.preventDefault()
    this.switchFilter(parseInt(event.currentTarget.dataset.index))
  }

  switchFilter(index) {
    this.currentFilter = index
    this.allPhotos = []
    this.photoPool = []
    this.poolIndex = 0
    this.nextObsPage = 1
    this.loadedObservations = 0
    this.totalObservations = 0
    this.usingFallback = false
    if (this.hasFallbackNoteTarget) this.fallbackNoteTarget.style.display = "none"
    this.tabsTarget.querySelectorAll("li").forEach((li, i) => li.classList.toggle("is-active", i === index))
    this.gridTarget.innerHTML = this.skeletons()
    this.loadPhotos()
  }

  async loadPhotos() {
    if (this.loading) return
    this.loading = true
    this.loadMoreTarget.style.display = "none"

    const filter = this.filters[this.currentFilter] || this.filters[0]
    const isFirst = this.allPhotos.length === 0
    let locationOpts = this.usingFallback ? {} : (getActiveCoords() || {})
    let fallbackTried = this.usingFallback
    try {
      let batch = []
      while (true) {
        // Show photos in batches of 12. Observation pages are fetched only
        // when the buffered photo pool runs low; each observation may have
        // multiple photos.
        while (
          this.photoPool.length - this.poolIndex < this.batchSize &&
          (this.nextObsPage === 1 || this.loadedObservations < this.totalObservations)
        ) {
          const { photos, totalResults, obsCount } = await getObservationPhotos(this.taxonId, {
            termId: filter.termId,
            termValueId: filter.termValueId,
            page: this.nextObsPage,
            perPage: 30,
            ...locationOpts,
          })
          const fetchedObs = obsCount ?? 0
          this.totalObservations = totalResults ?? 0
          this.loadedObservations += fetchedObs
          this.nextObsPage++
          this.photoPool.push(...photos)
          if (!fetchedObs) break
          if (this.loadedObservations >= this.totalObservations) break
        }

        batch = this.photoPool.slice(this.poolIndex, this.poolIndex + this.batchSize)

        if (!batch.length && isFirst && !fallbackTried && locationOpts.lat != null) {
          // Nothing nearby: automatically retry with global photos
          this.usingFallback = true
          fallbackTried = true
          this.photoPool = []
          this.poolIndex = 0
          this.nextObsPage = 1
          this.loadedObservations = 0
          this.totalObservations = 0
          locationOpts = {}
          if (this.hasFallbackNoteTarget) this.fallbackNoteTarget.style.display = ""
          continue
        }

        this.poolIndex += batch.length
        break
      }

      if (isFirst) this.gridTarget.innerHTML = ""
      if (!batch.length && isFirst) {
        this.showEmpty(`No ${filter.label.toLowerCase()} photos available for this species.`)
      } else {
        this.emptyTarget.style.display = "none"
        this.appendPhotos(batch)
        const hasMore = this.poolIndex < this.photoPool.length || this.loadedObservations < this.totalObservations
        if (hasMore) this.loadMoreTarget.style.display = ""
      }
    } catch {
      if (isFirst) this.showEmpty("Unable to load photos.")
    }
    this.loading = false
  }

  appendPhotos(photos) {
    const startIndex = this.allPhotos.length
    this.allPhotos.push(...photos)
    this.gridTarget.insertAdjacentHTML("beforeend", photos.map((p, i) => `
      <div class="gallery-item" data-action="click->gallery#openLightbox" data-photo-index="${startIndex + i}">
        <img src="${p.small}" alt="Observation photo" loading="lazy">
      </div>
    `).join(""))
  }

  onLoadMore(event) {
    event.preventDefault()
    this.loadPhotos()
  }

  showEmpty(message) {
    this.gridTarget.innerHTML = ""
    this.emptyTarget.style.display = ""
    this.emptyTarget.textContent = message
    this.loadMoreTarget.style.display = "none"
  }

  skeletons() {
    return Array(6).fill('<div class="gallery-item skeleton"></div>').join("")
  }

  // Mine section

  async loadMinePhotos() {
    const username = getUsername()
    this.mineSectionTarget.style.display = "none"
    if (!username) return

    try {
      const { photos } = await getObservationPhotos(this.taxonId, { userLogin: username, perPage: 12 })
      const minePhotos = photos.slice(0, 12)
      if (minePhotos.length === 0) return
      this.minePhotos = minePhotos
      this.mineSectionTarget.style.display = ""
      this.mineGridTarget.innerHTML = minePhotos.map((p, i) => `
        <div class="gallery-item" data-action="click->gallery#openMineLightbox" data-mine-index="${i}">
          <img src="${p.small}" alt="My observation" loading="lazy">
          ${(p.date || p.place) ? `
            <div class="gallery-item-meta">
              ${p.date ? `<div class="gallery-item-date">${p.date}</div>` : ""}
              ${p.place ? `<div class="gallery-item-place">📍 ${p.place}</div>` : ""}
            </div>` : ""}
        </div>
      `).join("")
    } catch { /* silently skip */ }
  }

  // Lightbox

  openLightbox(event) {
    this.lightboxPhotos = this.allPhotos
    this.lightboxIndex = parseInt(event.currentTarget.dataset.photoIndex)
    this.showLightbox()
  }

  openMineLightbox(event) {
    this.lightboxPhotos = this.minePhotos
    this.lightboxIndex = parseInt(event.currentTarget.dataset.mineIndex)
    this.showLightbox()
  }

  showLightbox() {
    this.showLightboxPhoto()
    this.lightboxTarget.classList.add("is-active")
    document.addEventListener("keydown", this.handleKey)
  }

  closeLightbox() {
    this.photoZoom?.reset()
    this.lightboxTarget.classList.remove("is-active")
    document.removeEventListener("keydown", this.handleKey)
  }

  showLightboxPhoto() {
    const photo = this.lightboxPhotos[this.lightboxIndex]
    if (!photo) return
    this.photoZoom?.reset()
    const img = this.lightboxImgTarget
    img.onerror = null
    if (!navigator.onLine) {
      img.src = photo.small
    } else {
      img.src = photo.large || photo.small
      img.onerror = () => { img.onerror = null; img.src = photo.small }
    }
    this.lightboxCaptionTarget.innerHTML = `
      ${photo.annotations?.length ? `<span class="lightbox-annotation">🏷 ${photo.annotations.join(" · ")}</span>` : ""}
      <span>${photo.attribution || ""}</span>
      ${photo.date ? `<span class="ml-2">${photo.date}</span>` : ""}
      ${photo.place ? `<span class="ml-2">📍 ${photo.place}</span>` : ""}
      ${photo.obsId ? `<a href="https://www.inaturalist.org/observations/${photo.obsId}" target="_blank" rel="noopener" class="lightbox-obs-link">View on iNaturalist ↗</a>` : ""}
    `
  }

  prevPhoto(event) {
    event?.stopPropagation()
    if (this.lightboxIndex > 0) { this.lightboxIndex--; this.showLightboxPhoto() }
  }

  nextPhoto(event) {
    event?.stopPropagation()
    if (this.lightboxIndex < this.lightboxPhotos.length - 1) { this.lightboxIndex++; this.showLightboxPhoto() }
  }

  handleKey(event) {
    if (event.key === "Escape") this.closeLightbox()
    if (event.key === "ArrowLeft") this.prevPhoto()
    if (event.key === "ArrowRight") this.nextPhoto()
  }
}
