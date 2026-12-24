// Shared navbar pieces.
//
// The navbar markup is duplicated across index.html / taxon.html /
// pokedex.html (no build step, no templating). To stop the pages
// drifting apart — e.g. a stale cached copy of one page missing the
// reload button — this module guarantees the shared controls exist
// on every page at runtime. If the markup is already correct this
// is a no-op.
export function mountSharedNavbar() {
  const nav = document.querySelector("nav.navbar")
  if (!nav) return

  const brand = nav.querySelector(".navbar-brand")
  const toggle = nav.querySelector(".mobile-menu-toggle")
  if (brand && toggle && !nav.querySelector(".mobile-refresh-btn")) {
    const btn = document.createElement("button")
    btn.className = "mobile-refresh-btn"
    btn.type = "button"
    btn.setAttribute("aria-label", "Reload page")
    btn.title = "Reload page"
    btn.dataset.action = "click->menu#reloadPage"
    btn.textContent = "↻"
    brand.insertBefore(btn, toggle)
  }

  const panel = nav.querySelector(".mobile-menu")
  if (panel && !panel.querySelector(".mobile-menu-version")) {
    const version = document.createElement("div")
    version.className = "mobile-menu-version"
    version.dataset.menuTarget = "version"
    version.textContent = "PlantScope"
    panel.appendChild(version)
  }
}
