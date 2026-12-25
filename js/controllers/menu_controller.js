import { Controller } from "@hotwired/stimulus"
import { buildStamp } from "../version.js"
import { clearApiCache } from "../services/cache_service.js"

export default class extends Controller {
  static targets = ["button", "panel", "version"]

  connect() {
    this.renderVersion()
    this.closeOnOutsideClick = (event) => {
      if (!this.element.contains(event.target)) this.close()
    }
    this.closeOnEscape = (event) => {
      if (event.key === "Escape") this.close()
    }
    document.addEventListener("click", this.closeOnOutsideClick)
    document.addEventListener("keydown", this.closeOnEscape)
  }

  disconnect() {
    document.removeEventListener("click", this.closeOnOutsideClick)
    document.removeEventListener("keydown", this.closeOnEscape)
  }

  async renderVersion() {
    if (!this.hasVersionTarget) return
    let cacheInfo = ""
    try {
      if ("caches" in window) {
        const cache = await caches.open("plantscope-api-v1")
        const keys = await cache.keys()
        const jsonKeys = keys.filter(k => !k.url.includes("heatmap"))
        cacheInfo = ` · ${jsonKeys.length} cached API responses`
      }
    } catch { /* ignore */ }
    this.versionTarget.textContent = `${buildStamp()}${cacheInfo}`
  }

  toggle(event) {
    event.stopPropagation()
    this.panelTarget.hidden = !this.panelTarget.hidden
    this.syncButton()
    if (!this.panelTarget.hidden) this.renderVersion()
  }

  async reloadPage(event) {
    event?.preventDefault()
    try {
      // Manual reload refreshes API data (Recent uploads, counts, etc.)
      await clearApiCache()
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration()
        await reg?.update().catch(() => {})
      }
    } catch { /* ignore */ }
    window.location.reload()
  }

  close() {
    if (!this.panelTarget.hidden) {
      this.panelTarget.hidden = true
      this.syncButton()
    }
  }

  syncButton() {
    const open = !this.panelTarget.hidden
    this.buttonTarget.setAttribute("aria-expanded", String(open))
    this.buttonTarget.classList.toggle("is-active", open)
  }

  async refresh() {
    this.close()
    const button = this.panelTarget.querySelector("[data-action*='menu#refresh']")
    if (button) {
      button.disabled = true
      button.textContent = "🔄 Refreshing…"
    }
    try {
      if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations()
        await Promise.all(registrations.map(r => r.unregister()))
      }
      if ("caches" in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map(k => caches.delete(k)))
      }
    } catch { /* ignore */ }
    const url = new URL(window.location.href)
    url.searchParams.set("_refresh", Date.now().toString())
    window.location.replace(url.toString())
  }
}
