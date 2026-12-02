import type { PlatformProductDefinition } from "@platform/module-contracts";
import { platformSchema } from "@platform/platform-db";
import { productBilling } from "./product-features";

export const productApplicationSchema = platformSchema;
export const productCatalog = productBilling.catalog;
export const productDefinition = {
  id: "notes", displayName: "Notes", billing: productBilling.billing,
  capabilities: productCatalog.capabilities,
} as const satisfies PlatformProductDefinition;
