import type { CreditPlanDefinition } from "./credit-plans";

export type CreditPackage = CreditPlanDefinition & { key: string; bonus: number; popular: boolean };
