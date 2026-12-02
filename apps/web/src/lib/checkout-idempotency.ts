import { useRef } from "react";

/**
 * Holds one idempotency key per distinct checkout request.
 *
 * A key that never changes would reject the user's own legitimate second purchase; a key minted
 * per click would protect nothing. Keying on the request fingerprint gives both: repeat clicks and
 * retries of the *same* selection reuse the key and replay the first session, while editing the
 * plan, the discount code or the address mints a new one.
 *
 * The server treats a repeated key with a changed fingerprint as a client bug and answers 409, so
 * this hook's fingerprint must stay in step with the fields the API compares.
 */
export function useCheckoutIdempotencyKey() {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);

  return function keyFor(fingerprint: string) {
    if (current.current?.fingerprint !== fingerprint) {
      current.current = { fingerprint, key: crypto.randomUUID() };
    }

    return current.current.key;
  };
}
