import { z } from "zod";
export type { CreditBalance, CreditPurchase, CreditTransaction } from "@platform/contracts";
export type { CreditPackageCatalogEntry as CreditPackage } from "@platform/contracts/wire";
export type FeatureType = string;
// Server catalog/capability validation is authoritative; no duplicated offer-key enum.
export const creditUsageSchema = z.object({ feature: z.string().min(1).max(200), description: z.string().optional() });
export const creditPurchaseSchema = z.object({ packageKey: z.string().min(1).max(200), paymentId: z.string() });
