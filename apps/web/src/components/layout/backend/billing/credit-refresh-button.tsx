"use client";

import { errorContent } from "@platform/frontend-shared/errors";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { fetchWithCreditApproval } from "@platform/frontend-shared/credit-approval";
import { API_BASE_URL } from "@/lib/api/client";
import { Button } from "@/components/ui/button";

export function CreditRefreshButton({ path, label, onRefreshed }: { path: string; label?: string; onRefreshed?: () => void | Promise<void> }) {
  const t = useTranslations("creditUsage");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function refresh() {
    setBusy(true); setError(null);
    try {
      if (!path.startsWith("/api/") || path.startsWith("//")) throw new Error("Invalid feature URL");
      const response = await fetchWithCreditApproval(fetch, API_BASE_URL + path, { credentials: "include", cache: "no-store", headers: { "X-Credit-Refresh": "true" } });
      if (response.ok) { await onRefreshed?.(); router.refresh(); }
      else {
        const payload = await response.json().catch(() => null);
        if (payload?.error?.details?.reason === "insufficient_credits") setError(t("insufficient"));
        else if (payload?.error?.code !== "CREDIT_CONFIRMATION_REQUIRED") setError(payload?.error?.message ?? t("failed"));
      }
    } catch (error) { setError(error instanceof Error ? error.message : t("failed")); }
    finally { setBusy(false); }
  }
  return <div><Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>{label ? t("refreshNamed", { name: label }) : t("refreshResults")}</Button>{error ? <p role="alert">{errorContent(<>{error}</>)}</p> : null}</div>;
}
