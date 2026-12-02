import { z } from "zod";

import { creditBalanceSchema, creditPurchaseSchema, creditTransactionSchema, successResultSchema } from "@platform/contracts/wire";

export type ApiRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

/** `/me/credits/purchases` selects a non-null `paymentId`, so an invoice is always reachable. */
export const userCreditPurchaseSchema = creditPurchaseSchema.extend({
  paymentId: z.string(),
});

/**
 * Both invoice endpoints put the URL at the top level rather than inside `data`. Failures arrive
 * as non-2xx responses, which `createApiRequest` turns into a thrown `ApiRequestError`, so the
 * success envelope is the only shape a caller can observe.
 */
export const invoiceDownloadResponseSchema = z.object({
  success: z.literal(true),
  invoiceUrl: z.string().min(1),
});

const balanceResponseSchema = successResultSchema(creditBalanceSchema);
const historyResponseSchema = successResultSchema(z.array(creditTransactionSchema));
const purchasesResponseSchema = successResultSchema(z.array(userCreditPurchaseSchema));

export type UserCreditPurchase = z.infer<typeof userCreditPurchaseSchema>;
export type InvoiceDownloadResponse = z.infer<typeof invoiceDownloadResponseSchema>;

export function createCreditsApi(apiRequest: ApiRequest) {
  return {
    async getBalance() {
      return balanceResponseSchema.parse(await apiRequest<unknown>("/me/credits/balance"));
    },
    async getHistory(limit = 50) {
      return historyResponseSchema.parse(
        await apiRequest<unknown>(`/me/credits/history?limit=${encodeURIComponent(String(limit))}`),
      );
    },
    async getPurchases(limit = 50) {
      return purchasesResponseSchema.parse(
        await apiRequest<unknown>(`/me/credits/purchases?limit=${encodeURIComponent(String(limit))}`),
      );
    },
    async downloadInvoice(paymentId: string) {
      return invoiceDownloadResponseSchema.parse(
        await apiRequest<unknown>("/me/credits/invoice", {
          method: "POST",
          body: JSON.stringify({ paymentId }),
        }),
      );
    },
  };
}
