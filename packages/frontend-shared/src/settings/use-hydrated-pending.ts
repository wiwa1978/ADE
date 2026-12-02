import * as React from "react";

const subscribe = () => () => {};

/**
 * The session store can already hold a session on the first client render while the server
 * rendered the pending state. Staying pending until hydration completes keeps both renders equal.
 */
export function useHydratedPending(isPending: boolean): boolean {
  const hydrated = React.useSyncExternalStore(subscribe, () => true, () => false);
  return isPending || !hydrated;
}
