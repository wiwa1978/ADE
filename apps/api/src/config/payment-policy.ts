import { z } from "zod";

const productId = z.string().regex(/^pdt_[A-Za-z0-9]+$/);
const environmentSettings = z.object({
  brands: z.object({
    credits: z.string().regex(/^(brnd|bus)_[A-Za-z0-9]+$/).optional(),
    subscriptions: z.string().regex(/^(brnd|bus)_[A-Za-z0-9]+$/).optional(),
    transactions: z.string().regex(/^(brnd|bus)_[A-Za-z0-9]+$/).optional(),
  }).strict().default({}),
  webhookId: z.string().regex(/^ep_[A-Za-z0-9]+$/).optional(),
  historicalProductIds: z.record(productId, z.string().min(1)).default({}),
}).strict();

/** Public provider settings belong beside the catalog. Credentials remain in the secret store. */
export const paymentConfigSchema = z.object({
  provider: z.literal("dodo").default("dodo"),
  environment: z.enum(["test_mode", "live_mode"]).default("test_mode"),
  liveApproved: z.boolean().default(false),
  dodo: z.object({
    test_mode: environmentSettings.prefault({}),
    live_mode: environmentSettings.prefault({}),
  }).strict().prefault({}),
}).strict().superRefine((config, ctx) => {
  if (config.environment === "live_mode" && !config.liveApproved) {
    ctx.addIssue({ code: "custom", path: ["liveApproved"], message: "Explicitly set payments.liveApproved to true before enabling live payments" });
  }
});

export type PaymentConfig = z.infer<typeof paymentConfigSchema>;

/** A string is a sandbox ID, retained for existing configurations. Live IDs are always explicit. */
export const providerProductIdsSchema = z.record(z.string().min(1), z.union([
  productId,
  z.object({ test_mode: productId.optional(), live_mode: productId.optional() }).strict(),
]));

export function resolveProviderProductIds(ids: z.infer<typeof providerProductIdsSchema>, environment: PaymentConfig["environment"]): Record<string, string> {
  return Object.fromEntries(Object.entries(ids).flatMap(([provider, configured]) => {
    if (typeof configured === "string") return environment === "test_mode" ? [[provider, configured]] : [];
    if (configured.live_mode && configured.live_mode === configured.test_mode) throw new Error("Live and test provider product IDs must differ");
    const id = configured[environment];
    return id ? [[provider, id]] : [];
  }));
}

export function validatePaymentCatalog(input: {
  enabled: boolean;
  mode: "credits" | "subscriptions" | "transactions";
  payments: PaymentConfig;
  credits: readonly { key: string; providerProductIds: Record<string, string> }[];
  subscriptions: readonly { key: string; providerProductIds: Record<string, string> }[];
  transactions: readonly { key: string; active: boolean; providerProductIds: Record<string, string> }[];
}) {
  if (!input.enabled) return;
  const settings = input.payments.dodo[input.payments.environment];
  if (!settings.brands[input.mode]) throw new Error(`payments.dodo.${input.payments.environment}.brands.${input.mode} is required`);
  const offers = input.mode === "transactions" ? input.transactions.filter(offer => offer.active) : input[input.mode];
  for (const offer of offers) {
    if (!offer.providerProductIds.dodo) throw new Error(`Missing ${input.payments.environment} Dodo product ID for ${offer.key}`);
  }
}
