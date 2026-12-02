import { productBilling } from "../apps/api/src/composition/product-features";
import { validatePaymentCatalog } from "../apps/api/src/config/payment-policy";

validatePaymentCatalog(productBilling.billing);
const { payments, enabled, mode } = productBilling.billing;
if (enabled && !payments.dodo[payments.environment].webhookId) throw new Error("Configure payments.dodo webhookId for the selected environment in product-billing.json before deployment");
console.log(`Payment configuration valid: ${enabled ? mode : "disabled"}, ${payments.provider}, ${payments.environment}. Public settings come from product-billing.json.`);
