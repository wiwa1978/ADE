import type { TransactionProduct } from "../../src/config/billing";
export const transactionProducts: TransactionProduct[] = [
  { key: "starterContent", name: "Starter content access", description: "Starter access", price: 500, currency: "EUR", active: true, fulfillmentType: "entitlement" },
  { key: "premiumContent", name: "Premium content access", description: "Premium access", price: 1000, currency: "EUR", active: true, fulfillmentType: "entitlement" },
];
