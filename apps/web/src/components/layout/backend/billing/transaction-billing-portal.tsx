"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { TransactionBasket, TransactionEntitlement, TransactionOrder } from "@platform/contracts";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { TransactionProduct } from "@/config/billing";
import { useTransactionCart } from "@/components/providers/transaction-cart-provider";
import { TransactionEntitlements } from "./transaction-entitlements";
import { TransactionOrders } from "./transaction-orders";
import { TransactionProductCatalog } from "./transaction-product-catalog";

export const CHECKOUT_POLL_INTERVAL_MS = 3_000;
export const CHECKOUT_POLL_ATTEMPTS = 10;

type TransactionBillingPortalProps = {
  products: readonly TransactionProduct[];
  userId: string;
  checkoutOutcome: "success" | "cancel" | null;
  initialBasket: TransactionBasket;
  initialOrders: TransactionOrder[];
  initialEntitlements: TransactionEntitlement[];
};

export function TransactionBillingPortal(props: TransactionBillingPortalProps) {
  return <TransactionBillingPortalContent key={props.userId} {...props} />;
}

function TransactionBillingPortalContent({
  userId,
  checkoutOutcome,
  initialBasket,
  initialOrders,
  initialEntitlements,
  products,
}: TransactionBillingPortalProps) {
  const t = useTranslations("billing.transaction");
  const router = useRouter();
  const cart = useTransactionCart();
  const seedBasket = cart.seedBasket;
  const userMatchesProvider = cart.providerUserId === userId;
  const catalogEnabled = cart.enabled && userMatchesProvider;

  const [orderCountAtReturn] = useState(initialOrders.length);
  const [pollAttempt, setPollAttempt] = useState(0);
  const awaitingFulfilment = checkoutOutcome === "success"
    && initialOrders.length === orderCountAtReturn
    && pollAttempt < CHECKOUT_POLL_ATTEMPTS;

  useEffect(() => {
    if (catalogEnabled) seedBasket(initialBasket);
  }, [catalogEnabled, initialBasket, seedBasket]);

  useEffect(() => {
    if (!awaitingFulfilment) return;
    const timer = setTimeout(() => {
      setPollAttempt((attempt) => attempt + 1);
      router.refresh();
    }, CHECKOUT_POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [awaitingFulfilment, pollAttempt, router]);

  return (
    <div className="space-y-10">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {catalogEnabled && cart.basketFetching ? t("loading") : ""}
      </p>
      <header className="max-w-3xl space-y-2">
        <p className="text-sm font-medium uppercase tracking-[0.2em] text-primary">{t("eyebrow")}</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="text-muted-foreground">{t("description")}</p>
      </header>

      {checkoutOutcome === "success" ? (
        <Alert>
          <AlertTitle>{t("checkout.successTitle")}</AlertTitle>
          <AlertDescription>
            {awaitingFulfilment ? t("checkout.successPending") : t("checkout.successDescription")}
          </AlertDescription>
        </Alert>
      ) : null}
      {checkoutOutcome === "cancel" ? (
        <Alert variant="destructive">
          <AlertTitle>{t("checkout.cancelTitle")}</AlertTitle>
          <AlertDescription>{t("checkout.cancelDescription")}</AlertDescription>
        </Alert>
      ) : null}

      {catalogEnabled && cart.basketError && cart.basketHasData ? (
        <Alert variant="destructive">
          <AlertDescription>{t("errors.basketQuery")}</AlertDescription>
        </Alert>
      ) : null}
      <TransactionProductCatalog
        products={products}
        quantities={catalogEnabled ? cart.quantities : {}}
        pending={!catalogEnabled || cart.mutationPending || cart.checkoutPending}
        onQuantityChange={(productKey, quantity) => {
          if (catalogEnabled) cart.changeCatalogQuantity(productKey, quantity);
        }}
        onSubmit={(productKey, quantity) => {
          if (catalogEnabled) cart.upsert(productKey, quantity);
        }}
      />

      <TransactionOrders orders={initialOrders} />
      <TransactionEntitlements entitlements={initialEntitlements} products={products} />
    </div>
  );
}
