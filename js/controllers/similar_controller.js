import { Controller } from "@hotwired/stimulus"
import { getSimilarSpecies, getLocalizedName } from "../services/inat_api.js"
import { getActiveCoords } from "../services/location_service.js"
import { getPrimaryLanguage, getSecondaryLanguage } from "../services/settings_service.js"

export default class extends Controller {
  static targets = ["grid"]

  connect() {
    this.requestId = 0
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
      const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
      this.gridTarget.innerHTML = withSecondary.map(({ taxon: t, count, secondaryName }) => {
        const name = t.preferred_common_name || t.name
        const photo = t.default_photo?.square_url || ""
        return `
          <a class="dex-similar-card" href="taxon.html?taxon_id=${t.id}">
            <div class="dex-similar-thumb">
              ${photo ? `<img src="${photo.replace("square", "small")}" alt="${esc(name)}" loading="lazy">` : `<span style="font-size:1.6rem;">🌿</span>`}
            </div>
            <div class="dex-similar-body">
              <div class="dex-similar-name">${esc(name)}</div>
              ${secondaryName ? `<div class="dex-similar-secondary">${esc(secondaryName)}</div>` : ""}
              <div class="dex-similar-sci">${esc(t.name)}</div>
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
}
