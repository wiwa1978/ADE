import { z } from "zod";

export const creditQuoteSchema = z.object({
  capability: z.string().min(1), name: z.string().min(1), cost: z.number().int().positive(),
  path: z.string().startsWith("/"), reason: z.string(),
});
export type CreditQuote = z.infer<typeof creditQuoteSchema>;
type Approver = (quote: CreditQuote) => Promise<boolean>;
let approver: Approver | undefined;
let accountScope = "";
const pending = new Map<string, { key: string; cost: number }>();
const inFlight = new Map<string, Promise<Response>>();

function bearerScope(header: string | null) {
  if (!header) return null;
  try {
    const payload = header.replace(/^Bearer\s+/i, "").split(".")[1];
    const claims = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/")));
    // Used only to keep a retry key across token refresh; the API still verifies every token.
    if (typeof claims.sub === "string") return JSON.stringify([claims.iss, claims.sub]);
  } catch { /* Opaque tokens retain their exact identity. */ }
  return header;
}

/** Browser/mobile hosts provide the consent UI. Server rendering never approves a charge. */
export function registerCreditApprover(userId: string, handler: Approver) {
  if (accountScope !== userId) pending.clear();
  accountScope = userId;
  approver = handler;
  return () => { if (approver === handler) { approver = undefined; pending.clear(); accountScope = ""; } };
}

export async function fetchWithCreditApproval(fetcher: typeof fetch, url: string, init: RequestInit, approve?: Approver, makeKey: () => string = () => crypto.randomUUID()): Promise<Response> {
  const confirm = approve ?? approver;
  const owner = accountScope;
  const headers = new Headers(init.headers);
  // Reopening a saved result and purchasing a refresh are different operations.
  const identity = JSON.stringify([owner, bearerScope(headers.get("authorization")), url, init.method ?? "GET", init.body ?? "", headers.get("X-Credit-Refresh") === "true"]);
  const existing = confirm ? inFlight.get(identity) : undefined;
  if (existing) return (await existing).clone();
  const execute = async () => {
  const previous = confirm ? pending.get(identity) : undefined;
  const send = (authorization?: { key: string; cost: number }) => {
    if (!authorization) return fetcher(url, init);
    const headers = new Headers(init.headers);
    if (authorization) { headers.set("Idempotency-Key", authorization.key); headers.set("X-Credit-Cost", String(authorization.cost)); }
    return fetcher(url, { ...init, headers });
  };
  let response = await send(previous);
  if (previous && response.status !== 401 && response.status < 500) pending.delete(identity);
  if (response.status !== 402 || !confirm) return response;
  const payload = await response.clone().json().catch(() => null);
  if (payload?.error?.code !== "CREDIT_CONFIRMATION_REQUIRED") return response;
  const quote = creditQuoteSchema.safeParse(payload.error.details);
  if (!quote.success || quote.data.reason === "insufficient_credits" || !(await confirm(quote.data))) return response;
  if (!approve && (owner !== accountScope || confirm !== approver)) return response;
  const authorization = { key: makeKey(), cost: quote.data.cost };
  pending.set(identity, authorization);
  // Keep the same authorization after a transport failure. An explicit retry reuses it.
  response = await send(authorization);
  if (response.status !== 401 && response.status < 500) pending.delete(identity);
  return response;
  };
  const result = execute();
  if (confirm) inFlight.set(identity, result);
  try { return (await result).clone(); }
  finally { if (inFlight.get(identity) === result) inFlight.delete(identity); }
}
