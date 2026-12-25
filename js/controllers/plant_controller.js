import { Controller } from "@hotwired/stimulus"
import { getLocalizedName, getTaxonEstablishment } from "../services/inat_api.js"
import { getSecondaryLanguage, LANGUAGES } from "../services/settings_service.js"
import { getEbirdSpeciesCode } from "../services/ebird_api.js"

function statusBadgeHTML(status) {
  const labels = { native: "Native", endemic: "Endemic", introduced: "Introduced" }
  const cls = { native: "is-native", endemic: "is-endemic", introduced: "is-introduced" }[status.means] || ""
  const label = labels[status.means] || (status.means ? status.means[0].toUpperCase() + status.means.slice(1) : "")
  const place = String(status.place || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  return `<span class="taxon-status-badge ${cls}">${label}${place ? ` · ${place}` : ""}</span>`
}

export default class extends Controller {
  static targets = ["container"]

  connect() {
    this.heroPhoto = null
    this.heroFallback = null
    this.heroLightbox = document.createElement("div")
    this.heroLightbox.className = "hero-photo-lightbox"
    this.heroLightbox.hidden = true
    this.heroLightbox.innerHTML = `
      <button class="hero-photo-close" type="button" aria-label="Close photo">✕</button>
      <img alt="">`
    this.heroLightbox.addEventListener("click", (e) => {
      if (e.target === this.heroLightbox || e.target.closest(".hero-photo-close")) this.closeHeroPhoto()
    })
    this.onHeroKey = (e) => {
      if (e.key === "Escape" && !this.heroLightbox.hidden) this.closeHeroPhoto()
    }
    document.addEventListener("keydown", this.onHeroKey)
    document.body.appendChild(this.heroLightbox)
  }

  disconnect() {
    document.removeEventListener("keydown", this.onHeroKey)
    this.heroLightbox?.remove()
  }

  openHeroPhoto() {
    if (!this.heroPhoto) return
    const img = this.heroLightbox.querySelector("img")
    img.onerror = () => { img.onerror = null; img.src = this.heroFallback || this.heroPhoto }
    img.src = this.heroPhoto
    this.heroLightbox.hidden = false
    this.heroLightbox.querySelector(".hero-photo-close").focus({ preventScroll: true })
  }

  closeHeroPhoto() {
    this.heroLightbox.hidden = true
  }

  async show({ detail: { taxon } }) {
    this.render(taxon)
    document.title = `${taxon.preferred_common_name || taxon.name} — PlantScope`
    const nav = document.getElementById("section-nav")
    if (nav) nav.style.display = ""
    this.bindHeroPhoto(taxon)
    this.loadMerlinLink(taxon)
    this.loadEstablishmentStatus(taxon)

    const secondaryLocale = getSecondaryLanguage()
    if (secondaryLocale) {
      const secondaryName = await getLocalizedName(taxon.id, secondaryLocale)
      if (secondaryName) {
        const subtitle = this.containerTarget.querySelector(".plant-secondary-name")
        if (subtitle) {
          subtitle.textContent = `${secondaryName}`
          subtitle.style.display = ""
        }
      }
    }
  }

  render(taxon) {
    const commonName = taxon.preferred_common_name || taxon.name
    const scientificName = taxon.name
    const photo = taxon.default_photo
    const summary = taxon.wikipedia_summary || ""
    const wikiUrl = taxon.wikipedia_url

    const ancestors = (taxon.ancestors || [])
      .filter(a => a.rank_level >= 20)
      .map(a => a.name)
      .join(" › ")

    const heroPhoto = photo ? `
      <figure class="image is-3by2 plant-hero-image is-clickable" role="button" tabindex="0" aria-label="View full photo">
        <img src="${photo.medium_url}" alt="${commonName}" style="object-fit:cover;border-radius:8px;">
      </figure>
    ` : ""

    const aboutBox = summary ? `
      <div class="box mt-4">
        <h2 class="title is-5 mb-3">About</h2>
        <p>${summary}</p>
        ${wikiUrl ? `
          <p class="mt-3">
            <a href="${wikiUrl}" target="_blank" rel="noopener" class="is-size-7">
              📖 View on Wikipedia →
            </a>
          </p>
        ` : ""}
      </div>
    ` : ""

    this.containerTarget.innerHTML = `
      <div class="plant-header">
        <div class="plant-hero">
          ${heroPhoto}
        </div>
        <div class="plant-meta">
          <div class="is-flex is-align-items-center mb-1" style="gap:0.6rem;">
            <h1 class="title is-3 mb-0">${commonName}</h1>
            <button class="plant-star-btn" data-bookmark-target="star" data-action="click->bookmark#toggle">☆</button>
          </div>
          <p class="subtitle is-5 is-italic has-text-grey mb-1">
            ${scientificName}
            <a href="https://www.inaturalist.org/taxa/${taxon.id}" target="_blank" rel="noopener" class="is-size-7 ml-2" style="font-style:normal;">iNat ↗</a>
            ${taxon.iconic_taxon_name === "Aves" ? `<span class="merlin-link-slot"></span>` : ""}
          </p>
          <p class="plant-secondary-name is-size-6 has-text-grey-light mb-2" style="${getSecondaryLanguage() ? "" : "display:none;"}"></p>
          <p class="plant-status-line mb-2" style="display:none;"></p>
          ${ancestors ? `<p class="is-size-7 has-text-grey-light mb-4">${ancestors}</p>` : ""}
          <div class="is-hidden-touch">${aboutBox}</div>
        </div>
      </div>
      <div class="is-hidden-desktop">${aboutBox}</div>
    `
  }

  bindHeroPhoto(taxon) {
    const photo = taxon.default_photo
    const figure = this.containerTarget.querySelector(".plant-hero-image")
    if (!photo || !figure) return
    const medium = photo.medium_url || photo.square_url || ""
    this.heroFallback = medium
    this.heroPhoto = medium.includes("/medium.") ? medium.replace("/medium.", "/large.") : medium
    figure.addEventListener("click", () => this.openHeroPhoto())
    figure.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        this.openHeroPhoto()
      }
    })
  }

  async loadEstablishmentStatus(taxon) {
    const status = await getTaxonEstablishment(taxon.id)
    if (!status) return
    const line = this.containerTarget.querySelector(".plant-status-line")
    if (!line) return
    line.innerHTML = statusBadgeHTML(status)
    line.style.display = ""
  }

  async loadMerlinLink(taxon) {
    if (taxon.iconic_taxon_name !== "Aves") return
    const slot = this.containerTarget.querySelector(".merlin-link-slot")
    if (!slot) return
    try {
      const code = await getEbirdSpeciesCode(taxon.name, taxon.preferred_common_name)
      if (!code || !slot.isConnected) return
      slot.innerHTML = `<a href="https://merlinbirds.org/species/${code}" target="_blank" rel="noopener" class="is-size-7 ml-2" style="font-style:normal;">Merlin ↗</a>`
    } catch { /* Merlin link optional */ }
  }
}
