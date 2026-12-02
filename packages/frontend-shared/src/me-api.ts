import { z } from "zod";

import {
  applicationConfigResponseSchema,
  apiKeysResponseSchema,
  createApiKeyResponseSchema,
  countriesResponseSchema,
  createCheckoutResponseSchema,
  customerPortalResponseSchema,
  sessionResponseSchema,
  subscriptionPaymentsResponseSchema,
  successResultSchema,
  transactionBasketResponseSchema,
  transactionCheckoutResponseSchema,
  transactionEntitlementsResponseSchema,
  transactionOrderResponseSchema,
  transactionOrdersResponseSchema,
  revokeApiKeyResponseSchema,
  userSubscriptionResponseSchema,
} from "@platform/contracts/wire";
import { apiRoutes } from "@platform/contracts/ts";

import { invoiceDownloadResponseSchema, type ApiRequest } from "./credits";

export type { CountryRecord } from "@platform/contracts/wire";

export type CheckoutAddressInput = {
  street: string;
  number: string;
  zipcode: string;
  town: string;
  countryId: string;
};

/** `/me/profile-address` projects the billing columns off the user row, or `null` when unknown. */
export const userProfileAddressSchema = z.object({
  street: z.string().nullable(),
  number: z.string().nullable(),
  zipcode: z.string().nullable(),
  town: z.string().nullable(),
  countryId: z.string().nullable(),
});

export const userDataExportSummarySchema = z.object({
  id: z.string(),
  status: z.enum(["pending", "ready", "downloaded", "expired", "failed"]),
  fileName: z.string().nullable(),
  fileSizeBytes: z.number().nullable(),
  expiresAt: z.string().nullable(),
  downloadedAt: z.string().nullable(),
  failedReason: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

/** The download token is minted once, on creation, and never returned by a later read. */
export const createUserDataExportResponseDataSchema =
  userDataExportSummarySchema.extend({
    downloadToken: z.string(),
  });

/**
 * `/me/vouchers/redeem` spreads the redemption payload at the top level instead of nesting it
 * under `data`. A rejected code comes back as a non-2xx response, which `createApiRequest`
 * throws, so the success shape is the only one a caller can observe.
 */
export const redeemVoucherResultSchema = z.object({
  success: z.literal(true),
  creditsAdded: z.number(),
  newBalance: z.number(),
});

export type UserProfileAddress = z.infer<typeof userProfileAddressSchema>;
export type UserDataExportSummary = z.infer<typeof userDataExportSummarySchema>;
export type CreateUserDataExportResponse = z.infer<
  typeof createUserDataExportResponseDataSchema
>;
export type RedeemVoucherResult = z.infer<typeof redeemVoucherResultSchema>;

const profileAddressResponseSchema = successResultSchema(
  userProfileAddressSchema.nullable(),
);
const dataExportsResponseSchema = successResultSchema(
  z.array(userDataExportSummarySchema),
);
const createDataExportResponseSchema = successResultSchema(
  createUserDataExportResponseDataSchema,
);
const cancelDataExportResponseSchema = successResultSchema(
  userDataExportSummarySchema,
);

export function createMeApi(apiRequest: ApiRequest) {
  return {
    async getSession() {
      return sessionResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.session),
      );
    },
    async getApplicationConfig() {
      return applicationConfigResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.applicationConfig),
      );
    },
    async getProfileAddress() {
      return profileAddressResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.profileAddress),
      );
    },
    async getSubscription() {
      return userSubscriptionResponseSchema.parse(
        await apiRequest<unknown>("/me/subscription"),
      );
    },
    async getSubscriptionPayments(limit = 50) {
      return subscriptionPaymentsResponseSchema.parse(
        await apiRequest<unknown>(
          `/me/subscription/payments?limit=${encodeURIComponent(String(limit))}`,
        ),
      );
    },
    async downloadSubscriptionInvoice(paymentId: string) {
      return invoiceDownloadResponseSchema.parse(
        await apiRequest<unknown>("/me/subscription/invoice", {
          method: "POST",
          body: JSON.stringify({ paymentId }),
        }),
      );
    },
    async redeemVoucher(code: string) {
      return redeemVoucherResultSchema.parse(
        await apiRequest<unknown>("/me/vouchers/redeem", {
          method: "POST",
          body: JSON.stringify({ code }),
        }),
      );
    },
    async getCountries(lang: "en" | "fr" | "nl") {
      return countriesResponseSchema.parse(
        await apiRequest<unknown>(`/countries?lang=${lang}`),
      ).data;
    },
    async createCheckoutSession(
      packageKey: string,
      discountCode?: string,
      address?: CheckoutAddressInput,
      idempotencyKey?: string,
    ) {
      const body = {
        packageKey,
        ...(discountCode ? { discountCode } : {}),
        ...(address ? { address } : {}),
      };

      return createCheckoutResponseSchema.parse(
        await apiRequest<unknown>("/payments/checkout", {
          method: "POST",
          body: JSON.stringify(body),
          ...(idempotencyKey
            ? { headers: { "Idempotency-Key": idempotencyKey } }
            : {}),
        }),
      );
    },
    async createSubscriptionCheckoutSession(
      planKey: string,
      discountCode?: string,
      address?: CheckoutAddressInput,
      idempotencyKey?: string,
    ) {
      const body = {
        billingMode: "subscriptions",
        planKey,
        ...(discountCode ? { discountCode } : {}),
        ...(address ? { address } : {}),
      };

      return createCheckoutResponseSchema.parse(
        await apiRequest<unknown>("/payments/checkout", {
          method: "POST",
          body: JSON.stringify(body),
          ...(idempotencyKey
            ? { headers: { "Idempotency-Key": idempotencyKey } }
            : {}),
        }),
      );
    },
    async createCustomerPortalSession() {
      return customerPortalResponseSchema.parse(
        await apiRequest<unknown>("/me/customer-portal", {
          method: "POST",
        }),
      );
    },
    async listDataExports() {
      return dataExportsResponseSchema.parse(
        await apiRequest<unknown>("/me/data-exports"),
      );
    },
    async createDataExport() {
      return createDataExportResponseSchema.parse(
        await apiRequest<unknown>("/me/data-exports", {
          method: "POST",
        }),
      );
    },
    async cancelDataExport(exportId: string) {
      return cancelDataExportResponseSchema.parse(
        await apiRequest<unknown>(
          `/me/data-exports/${encodeURIComponent(exportId)}`,
          {
            method: "DELETE",
          },
        ),
      );
    },
    async listApiKeys() {
      return apiKeysResponseSchema.parse(
        await apiRequest<unknown>("/me/api-keys"),
      ).data;
    },
    async createApiKey(
      name: string,
      scopes: Array<"read:profile" | "read:billing" | "read:credits">,
    ) {
      return createApiKeyResponseSchema.parse(
        await apiRequest<unknown>("/me/api-keys", {
          method: "POST",
          body: JSON.stringify({ name, scopes }),
        }),
      ).data;
    },
    async revokeApiKey(keyId: string) {
      return revokeApiKeyResponseSchema.parse(
        await apiRequest<unknown>(`/me/api-keys/${encodeURIComponent(keyId)}`, {
          method: "DELETE",
        }),
      ).data;
    },
    async getTransactionBasket() {
      return transactionBasketResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionBasket),
      );
    },
    async upsertTransactionBasketItem(productKey: string, quantity: number) {
      return transactionBasketResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionBasketItems, {
          method: "PUT",
          body: JSON.stringify({ productKey, quantity }),
        }),
      );
    },
    async removeTransactionBasketItem(productKey: string) {
      return transactionBasketResponseSchema.parse(
        await apiRequest<unknown>(
          apiRoutes.me.transactionBasketItem(productKey),
          {
            method: "DELETE",
          },
        ),
      );
    },
    async clearTransactionBasket() {
      return transactionBasketResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionBasket, {
          method: "DELETE",
        }),
      );
    },
    async createTransactionCheckout() {
      return transactionCheckoutResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionCheckout, {
          method: "POST",
        }),
      );
    },
    async getTransactionOrders() {
      return transactionOrdersResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionOrders),
      );
    },
    async getTransactionOrder(orderId: string) {
      return transactionOrderResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionOrder(orderId)),
      );
    },
    async getTransactionEntitlements() {
      return transactionEntitlementsResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.transactionEntitlements),
      );
    },
  };
}
