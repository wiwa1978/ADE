"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { registerCreditApprover, type CreditQuote } from "@platform/frontend-shared/credit-approval";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export function CreditApprovalProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const t = useTranslations("creditUsage");
  const [quote, setQuote] = useState<CreditQuote | null>(null);
  const decision = useRef<((approved: boolean) => void) | null>(null);
  useEffect(() => {
    const unregister = registerCreditApprover(userId, next => new Promise(resolve => {
      // Parallel page requests may ask at once. Defer other features to an explicit retry.
      if (decision.current) { resolve(false); return; }
      decision.current = resolve;
      setQuote(next);
    }));
    return () => { unregister(); decision.current?.(false); decision.current = null; };
  }, [userId]);
  function finish(approved: boolean) {
    decision.current?.(approved); decision.current = null; setQuote(null);
  }
  return <>{children}<Dialog open={quote !== null} onOpenChange={open => { if (!open) finish(false); }}>
    <DialogContent><DialogHeader>
      <DialogTitle>{quote?.name}</DialogTitle>
      <DialogDescription>{t("confirm", { cost: quote?.cost ?? 0 })}</DialogDescription>
    </DialogHeader><DialogFooter>
      <Button variant="outline" onClick={() => finish(false)}>{t("cancel")}</Button>
      <Button onClick={() => finish(true)}>{t("use", { cost: quote?.cost ?? 0 })}</Button>
    </DialogFooter></DialogContent>
  </Dialog></>;
}
