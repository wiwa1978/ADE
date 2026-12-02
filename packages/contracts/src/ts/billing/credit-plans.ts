export type CreditPlanDefinition = {
  credits: number;
  price: number;
  currency: string;
  providerProductIds: Record<string, string>;
  bonus?: number;
  popular?: boolean;
};

export type CreditPlanConfig = Record<string, CreditPlanDefinition>;

export type CreditBillingConfig = {
  features: Record<string, number>;
  maxCredits: number;
};

/** Offer keys and quantities come from the server catalog. */
export type CreditPlanKey = string;
