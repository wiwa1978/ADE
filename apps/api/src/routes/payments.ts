import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { eq } from "drizzle-orm";

import { createCheckoutRequestSchema } from "@platform/contracts";
import { country } from "@platform/platform-db";

import type { AppEnv } from "../context";
import type { PlatformServices } from "../bootstrap";
import { creditPackages, subscriptionPlans, paymentConfig } from "../config/billing";
import { env } from "../env";
import { badGateway, badRequest, conflict, unauthorized, parseJsonBody, validationError } from "../lib/http";
import { isFeatureEnabled } from "../config/application";
import { ensureCreditBillingEnabled, ensureSubscriptionBillingEnabled, getBillingModeDisabledErrorMessage } from "../lib/feature-guards";
import { safeCompare } from "../lib/utils";
import { logger } from "../observability/logger";
import { CheckoutConflictError } from "../modules/billing/checkout-intents";
import { checkoutPriceSnapshot } from "../modules/billing/checkout-pricing";

/**
 * Deliberately narrow: a key is an opaque client-generated token, and every caller in this repo
 * sends a UUID. Rejecting anything else keeps junk and accidental collisions - `"1"`, an empty
 * string, a whole JSON blob - out of the uniqueness domain the charge protection rests on.
 */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{16,255}$/;

export { buildDodoCheckoutUrl } from "../lib/dodo-checkout";

export function createPaymentsRouter(services: PlatformServices) {
  const router = new Hono<AppEnv>();

  router.route("/payments", services.paymentsModule.router);
  router.route("/", createCheckoutRouter(services));

  router.get("/billing/reconcile", async (c) => {
    const secret = env.BILLING_RECONCILIATION_SECRET;
    const authorization = c.req.header("authorization") ?? "";

    if (!secret || !safeCompare(authorization, `Bearer ${secret}`)) {
      return unauthorized(c, "Unauthorized");
    }

    const run = await services.jobRunService.enqueue({
      jobKey: "platform-billing-reconciliation", triggerType: "manual",
      payload: { requestedBy: "billing-reconciliation-secret" },
    });
    return c.json({ success: true, data: { enqueued: true, jobId: run.id } }, 202);
  });

  return router;
}

export function createCheckoutRouter(services: PlatformServices, options: {
  requireAuth?: MiddlewareHandler<AppEnv> | false;
  applicationUrl?: string;
} = {}) {
  const router = new Hono<AppEnv>();
  const applicationUrl = options.applicationUrl ?? env.APP_URL;

  function productIdForActiveProvider(product: { providerProductIds: Record<string, string>; key: string }) {
    const productId = product.providerProductIds[services.paymentProviders.activeProvider.name];
    if (!productId) {
      throw new Error(`No provider product configured for ${services.paymentProviders.activeProvider.name}:${product.key}`);
    }

    return productId;
  }

  const checkoutHandler = async (c: Context<AppEnv>) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(createCheckoutRequestSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid checkout payload");
    }

    const idempotencyKey = c.req.header("idempotency-key")?.trim();
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      return badRequest(c, "Idempotency-Key must be 16-255 characters of [A-Za-z0-9_.:-]");
    }

    const packageKey = "packageKey" in parsedBody.data ? parsedBody.data.packageKey : undefined;
    const planKey = "planKey" in parsedBody.data ? parsedBody.data.planKey : undefined;
    const discountCode = "discountCode" in parsedBody.data ? parsedBody.data.discountCode : undefined;
    const address = "address" in parsedBody.data ? parsedBody.data.address : undefined;
    const requestMode = "billingMode" in parsedBody.data ? parsedBody.data.billingMode : "credits";

    try {
      if (requestMode === "credits") {
        ensureCreditBillingEnabled();
      } else {
        ensureSubscriptionBillingEnabled();
      }
    } catch (error) {
      const billingModeError = getBillingModeDisabledErrorMessage(error);
      if (billingModeError) {
        return badRequest(c, billingModeError);
      }

      throw error;
    }

    const selectedProduct = requestMode === "credits"
      ? creditPackages.find((pkg) => pkg.key === packageKey)
      : subscriptionPlans.find((plan) => plan.key === planKey);
    if (!selectedProduct) {
      return badRequest(c, requestMode === "credits" ? "Unknown package" : "Unknown plan");
    }

    let productId: string;
    try {
      productId = productIdForActiveProvider(selectedProduct);
    } catch {
      return badRequest(c, "Selected product is not configured for the active payment provider");
    }

    const authUser = c.get("authUser");
    if (!authUser) {
      // requireAuth middleware should have prevented this, but be defensive.
      return unauthorized(c, "Unauthenticated");
    }

    const billingAddress = address
      ? await checkoutBillingAddress(services, address)
      : null;

    if (address && !billingAddress) {
      return badRequest(c, "Selected billing address is invalid");
    }

    // The discount is resolved and canonicalised here so the intent row carries
    // the authoritative code. The webhook reprices from that row, so a code the
    // client invented can never reach the provider or the amount assertion.
    let resolvedDiscountCode: string | undefined;
    let priceSnapshot = checkoutPriceSnapshot(selectedProduct);
    if (discountCode) {
      // A product with discounts switched off has no valid codes, so an offered code is rejected
      // exactly like an unknown one rather than leaking that the surface exists but is disabled.
      const discount = isFeatureEnabled("discounts")
        ? await services.discountResolver.findByCode(discountCode)
        : null;
      if (!discount) {
        return badRequest(c, "Unknown or inactive discount code");
      }

      if (discount.type !== "percentage") {
        return badRequest(c, "Selected discount code is not supported");
      }

      resolvedDiscountCode = discount.code;
      priceSnapshot = checkoutPriceSnapshot(selectedProduct, discount);
    }

    if (paymentConfig.environment === "live_mode") {
      const verify = services.paymentProviders.activeProvider.verifyProductContract;
      if (!verify) return badGateway(c, "Live catalog verification is not configured");
      try {
        await verify({ billingMode: requestMode, productId, amount: selectedProduct.price, currency: selectedProduct.currency,
          ...("interval" in selectedProduct ? { interval: selectedProduct.interval } : {}) });
      } catch {
        return badGateway(c, "The billing catalog could not be verified. Please contact support.");
      }
    }

    // The provider call is the step that actually creates a payable session, so it is the step
    // that must not run twice for one intent. Everything above is pure resolution and is safe to
    // repeat.
    const startCheckout = async (checkoutIntent: { id: string; referenceId: string }) => {
      let checkoutUrl: string;
      try {
        checkoutUrl = await services.paymentProviders.activeProvider.createCheckoutUrl({
          productId,
          currency: priceSnapshot.currency,
          userId: authUser.id,
          billingMode: requestMode,
          ...(requestMode === "credits" ? { packageKey } : { planKey }),
          ...(resolvedDiscountCode ? { discountCode: resolvedDiscountCode } : {}),
          referenceId: checkoutIntent.referenceId,
          customerEmail: authUser.email ?? null,
          billingAddress,
          ...(options.applicationUrl ? {
            successUrl: new URL("/billing?success=true", applicationUrl).toString(),
            cancelUrl: new URL("/billing?cancel=true", applicationUrl).toString(),
          } : {}),
        });
      } catch (error) {
        logger.error(
          {
            requestId: c.get("requestId"),
            userId: authUser.id,
            billingMode: requestMode,
            error,
          },
          "billing_checkout.create.failed",
        );
        // A lost response is not proof that the provider created nothing.
        // Preserve both the claim and its key; retries must not create a charge.
        await services.checkoutIntentsService.markCreationUncertain({ id: checkoutIntent.id });
        return badGateway(c, "Failed to create checkout");
      }

      await services.checkoutIntentsService.attachCheckoutUrl({ id: checkoutIntent.id, checkoutUrl });
      return c.json({ success: true, data: { checkoutUrl } });
    };

    if (!idempotencyKey) return badRequest(c, "Checkout requires an Idempotency-Key header");

    let claim;
    try {
      claim = await services.checkoutIntentsService.claim({
        userId: authUser.id, billingMode: requestMode, packageKey, planKey, productId,
        discountCode: resolvedDiscountCode, idempotencyKey,
        metadata: { source: "payments.checkout", priceSnapshot, providerAttempted: true },
      });
    } catch (error) {
      if (error instanceof CheckoutConflictError) return conflict(c, error.message);
      throw error;
    }

    if (!claim.replayed) {
      return startCheckout(claim.intent);
    }

    // A key that already bought something different is a client bug, not a retry. Answering with
    // the first session would charge for a product the caller did not ask for this time.
    const priorRequest = {
      billingMode: claim.intent.billingMode,
      packageKey: claim.intent.packageKey,
      planKey: claim.intent.planKey,
      productId: claim.intent.productId,
      discountCode: claim.intent.discountCode,
    };
    const thisRequest = {
      billingMode: requestMode,
      packageKey: packageKey ?? null,
      planKey: planKey ?? null,
      productId,
      discountCode: resolvedDiscountCode ?? null,
    };

    for (const field of Object.keys(thisRequest) as (keyof typeof thisRequest)[]) {
      if (priorRequest[field] !== thisRequest[field]) {
        return conflict(c, "Idempotency-Key was already used for a different checkout");
      }
    }

    if (!claim.intent.checkoutUrl) {
      // The winning request is still talking to the provider. It owns the session, so this one
      // waits rather than opening a second.
      return conflict(c, "This checkout is being created or awaiting provider confirmation; retry with the same key");
    }

    return c.json({ success: true, data: { checkoutUrl: claim.intent.checkoutUrl } });
  };

  const requireAuth = options.requireAuth === false
    ? async (_c: Context<AppEnv>, next: () => Promise<void>) => next()
    : options.requireAuth ?? services.authModule.requireAuth;
  router.post("/payments/checkout", requireAuth, checkoutHandler);

  return router;
}

async function checkoutBillingAddress(services: PlatformServices, address: {
  street: string;
  number: string;
  zipcode: string;
  town: string;
  countryId: string;
}) {
  const [selectedCountry] = await services.db
    .select({ code: country.code, name: country.name })
    .from(country)
    .where(eq(country.id, address.countryId))
    .limit(1);

  if (!selectedCountry) {
    return null;
  }

  return {
    street: address.street,
    number: address.number,
    zipcode: address.zipcode,
    town: address.town,
    countryCode: selectedCountry.code,
    countryName: selectedCountry.name,
  };
}
