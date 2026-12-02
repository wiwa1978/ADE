import billingConfig from "./product-billing.json";
import { compileProductBilling, type FeatureRegistration } from "./billing-config";

export const productFeatureEndpoints = [
  { key: "notes.read", endpoints: ["GET /api/v1/notes"] },
  { key: "notes.preview", endpoints: ["POST /api/v1/notes/preview"] },
  { key: "notes.export", endpoints: ["POST /api/v1/notes/export"] },
] as const satisfies readonly FeatureRegistration[];
export const productBilling = compileProductBilling(billingConfig, productFeatureEndpoints);
export const productFeatures = productBilling.features;
