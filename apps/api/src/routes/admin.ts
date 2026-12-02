import { Hono } from "hono";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { featureGate } from "../lib/feature-guards";
import { registerAdminBillingRoutes } from "./admin-billing";
import { registerAdminDiscountRoutes } from "./admin-discounts";
import { registerAdminEmailRoutes } from "./admin-email";
import { createAdminRouteHelpers } from "./admin-helpers";
import { registerAdminLogRoutes } from "./admin-logs";
import { registerAdminNotificationRoutes } from "./admin-notifications";
import { registerAdminOperationsRoutes } from "./admin-operations";
import { registerAdminSettingsRoutes } from "./admin-settings";
import { registerAdminUserRoutes } from "./admin-users";
import { registerAdminVoucherRoutes } from "./admin-vouchers";
import { registerAdminWebhookRoutes } from "./admin-webhooks";

export function createAdminRouter(services: PlatformServices) {
  const router = new Hono<AppEnv>();
  const helpers = createAdminRouteHelpers(services);

  // Every platform feature flag must be enforced on the admin half too: a product that switches
  // a surface off must not still expose its admin CRUD.
  router.use("/discounts", featureGate("discounts"));
  router.use("/discounts/*", featureGate("discounts"));
  router.use("/vouchers", featureGate("vouchers"));
  router.use("/vouchers/*", featureGate("vouchers"));
  router.use("/notifications", featureGate("notifications"));
  router.use("/notifications/*", featureGate("notifications"));

  registerAdminWebhookRoutes(router, services);
  registerAdminOperationsRoutes(router, services);
  registerAdminEmailRoutes(router, services);
  registerAdminLogRoutes(router);
  registerAdminSettingsRoutes(router, services, helpers);
  registerAdminUserRoutes(router, services, helpers);
  registerAdminBillingRoutes(router, services, helpers);
  registerAdminDiscountRoutes(router, services, helpers);
  registerAdminVoucherRoutes(router, services, helpers);
  registerAdminNotificationRoutes(router, services, helpers);

  return router;
}
