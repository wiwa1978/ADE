"use client";

import { errorContent } from "@platform/frontend-shared/errors";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { fetchWithCreditApproval, type CreditQuote } from "@platform/frontend-shared/credit-approval";
import { API_BASE_URL } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

export function CreditFeatureAction({ quote, refresh = false }: { quote: CreditQuote; refresh?: boolean }) {
  const t = useTranslations("creditUsage");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function requestFeature() {
    setBusy(true); setError(null);
    try {
      if (!quote.path.startsWith("/api/") || quote.path.startsWith("//")) throw new Error("Invalid feature URL");
      const response = await fetchWithCreditApproval(fetch, `${API_BASE_URL}${quote.path}`, {
        credentials: "include", cache: "no-store", headers: refresh ? { "X-Credit-Refresh": "true" } : {},
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        if (result?.error?.details?.reason === "insufficient_credits") setError(t("insufficient"));
        else if (result?.error?.code !== "CREDIT_CONFIRMATION_REQUIRED") setError(result?.error?.message ?? t("failed"));
      } else { router.refresh(); }
    } catch (error) { setError(error instanceof Error ? error.message : t("failed")); }
    finally { setBusy(false); }
  }
  return <section className="rounded-2xl border bg-card p-5 space-y-3">
    <h2 className="font-semibold">{quote.name}</h2>
    <p className="text-sm text-muted-foreground">{t(refresh ? "refreshDescription" : "description", { cost: quote.cost })}</p>
    {quote.reason === "insufficient_credits" ? <Link className="underline" href="/billing">{t("buy")}</Link> : <Button disabled={busy} onClick={() => void requestFeature()}>{t(refresh ? "refresh" : "use", { cost: quote.cost })}</Button>}
    {error ? <p role="alert" className="text-sm text-destructive">{errorContent(<>{error}</>)}</p> : null}
  </section>;
}
