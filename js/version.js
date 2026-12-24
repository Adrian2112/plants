// Bump APP_VERSION together with CACHE_NAME in sw.js on every deploy,
// and update BUILD_TIME to the deploy moment. Shown in the burger menu
// so you can tell at a glance whether the phone is running new code.
export const APP_VERSION = "v10"
export const BUILD_TIME = "2026-12-24T18:54:27Z"

export function buildStamp() {
  const d = new Date(BUILD_TIME)
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  return `PlantScope ${APP_VERSION} · ${date}, ${time}`
}
