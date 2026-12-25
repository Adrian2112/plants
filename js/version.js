// Bump APP_VERSION together with CACHE_NAME in sw.js on every deploy,
// and update BUILD_TIME to the deploy moment. Shown in the burger menu
// so you can tell at a glance whether the phone is running new code.
export const APP_VERSION = "v52"
export const BUILD_TIME = "2026-12-24T23:40:48Z"

export function buildStamp() {
  const d = new Date(BUILD_TIME)
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
  // Local time on the device (BUILD_TIME is stored in UTC), labelled
  // with the timezone abbreviation, e.g. "1:12 PM CST".
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" })
  return `PlantScope ${APP_VERSION} · ${date}, ${time}`
}
