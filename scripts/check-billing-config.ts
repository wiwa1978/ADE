import { productBilling } from "../apps/api/src/composition/product-features";
import { productBillingConfigSchema } from "../apps/api/src/composition/billing-config";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { validatePaymentCatalog } from "../apps/api/src/config/payment-policy";

const schema = JSON.parse(readFileSync(new URL("../apps/api/src/composition/billing-config.schema.json", import.meta.url), "utf8"));
if (JSON.stringify(schema) !== JSON.stringify(z.toJSONSchema(productBillingConfigSchema, { io: "input" }))) throw new Error("Billing editor schema needs regeneration from productBillingConfigSchema");
validatePaymentCatalog(productBilling.billing);
console.log(`Billing configuration valid: ${productBilling.billing.mode}, ${productBilling.features.length} features, ${productBilling.billing.subscriptions.length} subscription plans, ${productBilling.billing.credits.length} credit packages, ${productBilling.billing.transactions.length} transaction products.`);
