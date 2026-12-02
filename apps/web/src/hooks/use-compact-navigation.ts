import * as React from "react"

const COMPACT_NAV_BREAKPOINT = 1536
const MEDIA_QUERY = `(max-width: ${COMPACT_NAV_BREAKPOINT - 1}px)`

function subscribe(onStoreChange: () => void) {
  if (typeof window === "undefined") {
    return () => {}
  }

  const mql = window.matchMedia(MEDIA_QUERY)
  mql.addEventListener("change", onStoreChange)
  return () => mql.removeEventListener("change", onStoreChange)
}

function getSnapshot() {
  if (typeof window === "undefined") {
    return false
  }

  return window.innerWidth < COMPACT_NAV_BREAKPOINT
}

export function useIsCompactNavigation() {
  return React.useSyncExternalStore(subscribe, getSnapshot, () => false)
}
