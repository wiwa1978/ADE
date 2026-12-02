import { z } from "zod";
import type { FeatureAccess, FeatureDefinition, FeatureEndpoint } from "@platform/module-contracts";
import { compileFeatures } from "./features";
import { paymentConfigSchema, providerProductIdsSchema, resolveProviderProductIds } from "../config/payment-policy";
import { parseHistoricalProductBindings } from "../config/provider-catalog";

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).refine(value => !["constructor", "prototype"].includes(value));
const amount = z.number().int().nonnegative().max(99_999_999);
const priced = {
  price: amount,
  currency: z.string().regex(/^[A-Z]{3}$/),
  providerProductIds: providerProductIdsSchema.default({}),
};
const included = z.array(key).default([]);

/** Public product policy, never provider credentials. Unknown fields fail closed. */
export const productBillingConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1),
  enabled: z.boolean(),
  mode: z.enum(["subscriptions", "credits", "transactions"]),
  maxCredits: amount.positive().default(10_000),
  developmentBypass: z.boolean().default(false),
  payments: paymentConfigSchema.prefault({}),
  features: z.record(key, z.object({
    name: z.string().trim().min(1),
    free: z.string().trim().min(1).optional(),
    credits: amount.describe("Cost per successful use in credits; 0 makes the feature available without payment in credits mode.").optional(),
  }).strict()),
  subscriptions: z.record(key, z.object({
    ...priced,
    interval: z.enum(["month", "year"]),
    popular: z.boolean().default(false),
    includes: included,
    inherits: included,
    highlights: z.array(z.string().min(1)).optional(),
  }).strict()).default({}),
  creditPackages: z.record(key, z.object({
    ...priced,
    credits: amount.positive(),
    bonus: amount.default(0),
    popular: z.boolean().default(false),
    name: z.string().trim().min(1).optional(),
    description: z.string().optional(),
  }).strict()).default({}),
  transactions: z.record(key, z.object({
    ...priced,
    name: z.string().trim().min(1),
    description: z.string().optional(),
    active: z.boolean().default(true),
    fulfillmentType: z.literal("entitlement").default("entitlement"),
    includes: included,
  }).strict()).default({}),
}).strict();

export type FeatureRegistration = { key: string; endpoints: readonly FeatureEndpoint[] };

/** Compile product policy into the same contracts used by routes, jobs and billing. */
export function compileProductBilling(input: unknown, registrations: readonly FeatureRegistration[]) {
  const config = productBillingConfigSchema.parse(input);
  const registered = new Set(registrations.map(feature => feature.key));
  if (registered.size !== registrations.length) throw new Error("Duplicate registered feature key");
  for (const feature of Object.keys(config.features)) {
    if (!registered.has(feature)) throw new Error(`Billing config names an unregistered feature: ${feature}`);
  }
  for (const feature of registered) {
    if (!Object.hasOwn(config.features, feature)) throw new Error(`Billing config is missing feature: ${feature}`);
  }

  const expanded = new Map<string, readonly string[]>();
  const visiting = new Set<string>();
  function validateIncludes(keys: readonly string[], owner: string) {
    if (new Set(keys).size !== keys.length) throw new Error(`Duplicate feature in ${owner}`);
    for (const feature of keys) {
      if (!registered.has(feature)) throw new Error(`${owner} includes unknown feature: ${feature}`);
      if (config.features[feature]!.free) throw new Error(`${owner} sells the free feature: ${feature}`);
    }
  }
  function planFeatures(planKey: string): readonly string[] {
    const cached = expanded.get(planKey);
    if (cached) return cached;
    if (!Object.hasOwn(config.subscriptions, planKey)) throw new Error(`Unknown inherited subscription: ${planKey}`);
    if (visiting.has(planKey)) throw new Error(`Subscription inheritance cycle: ${[...visiting, planKey].join(" -> ")}`);
    const plan = config.subscriptions[planKey]!;
    validateIncludes(plan.includes, `Subscription ${planKey}`);
    if (new Set(plan.inherits).size !== plan.inherits.length) throw new Error(`Duplicate inherited subscription: ${planKey}`);
    visiting.add(planKey);
    const features = [...new Set([...plan.inherits.flatMap(parent => planFeatures(parent)), ...plan.includes])];
    visiting.delete(planKey);
    expanded.set(planKey, features);
    return features;
  }
  const subscriptions = Object.entries(config.subscriptions).map(([key, { includes: _includes, inherits: _inherits, highlights, ...plan }]) => ({
    key, ...plan, providerProductIds: resolveProviderProductIds(plan.providerProductIds, config.payments.environment), features: highlights ?? planFeatures(key).map(feature => config.features[feature]!.name),
  }));
  // Explicit highlights must not skip validation/inheritance expansion.
  for (const plan of subscriptions) planFeatures(plan.key);
  const transactions = Object.entries(config.transactions).map(([key, { includes, ...product }]) => {
    validateIncludes(includes, `Transaction product ${key}`);
    return { key, ...product, providerProductIds: resolveProviderProductIds(product.providerProductIds, config.payments.environment) };
  });
  const credits = Object.entries(config.creditPackages).map(([key, value]) => {
    if (value.credits + value.bonus > config.maxCredits) throw new Error(`Credit package ${key} exceeds maxCredits`);
    return { key, ...value, providerProductIds: resolveProviderProductIds(value.providerProductIds, config.payments.environment) };
  });
  const allOffers = [...subscriptions, ...transactions, ...credits];
  const ids = allOffers.flatMap(offer => Object.values(offer.providerProductIds));
  if (new Set(ids).size !== ids.length) throw new Error("Provider product IDs must be unique across offers");
  const historicalProductIds = parseHistoricalProductBindings(JSON.stringify(config.payments.dodo[config.payments.environment].historicalProductIds), subscriptions);
  if (config.enabled && ({ subscriptions, credits, transactions: transactions.filter(product => product.active) })[config.mode].length === 0) {
    throw new Error(`Enabled ${config.mode} billing requires a purchasable catalog`);
  }

  const features: FeatureDefinition[] = registrations.map(registration => {
    const feature = config.features[registration.key]!;
    const plans = subscriptions.filter(plan => planFeatures(plan.key).includes(registration.key)).map(plan => plan.key);
    const products = Object.entries(config.transactions).filter(([, product]) => product.includes.includes(registration.key)).map(([key]) => key);
    if (feature.credits !== undefined && feature.credits > 0 && registration.endpoints.length === 0) {
      throw new Error(`Feature ${registration.key} needs a metered operation endpoint before credits can be configured`);
    }
    if (feature.credits !== undefined && feature.credits > config.maxCredits) throw new Error(`Feature ${registration.key} costs more than maxCredits`);
    const access: FeatureAccess = {
      ...(feature.free ? { free: feature.free } : {}),
      ...(plans.length ? { plans } : {}),
      ...(products.length ? { products } : {}),
      ...(feature.credits === undefined || (feature.credits === 0 && config.mode !== "credits") ? {} : { credits: feature.credits }),
    };
    if (!Object.keys(access).length) access.deny = "Not included in any configured offer";
    return { ...registration, name: feature.name, access };
  });
  const catalog = compileFeatures(features, { plans: subscriptions.map(plan => plan.key), products: transactions.map(product => product.key) });
  return {
    billing: { enabled: config.enabled, mode: config.mode, maxCredits: config.maxCredits, developmentBypass: config.developmentBypass, payments: config.payments, historicalProductIds, credits, subscriptions, transactions },
    features, catalog,
  };
}
