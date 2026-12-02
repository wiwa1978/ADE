import { randomBytes } from "node:crypto";

import { and, desc, eq, gt, gte, inArray, like, lt, lte, sql, type SQL } from "drizzle-orm";

import { discounts } from "@platform/platform-db";
import type { PlatformDb } from "@platform/platform-db";

import { escapeLikePattern, normalizeLimit, normalizeOffset } from "../../lib/utils";
import type { PaymentProvider, ProviderCreateDiscountInput, ProviderUpdateDiscountInput } from "../payments/provider";

type DiscountType = "fixed" | "percentage";
type DiscountStatus = "active" | "inactive" | "expired";

type CreateDiscountInput = {
  code: string;
  type: DiscountType;
  value: number;
  startDate: Date;
  endDate: Date;
  maxUses?: number | null;
};

type UpdateDiscountInput = {
  id: string;
  code?: string;
  type?: DiscountType;
  value?: number;
  startDate?: Date;
  endDate?: Date;
  maxUses?: number | null;
  status?: DiscountStatus;
};

type DiscountsServiceDeps = {
  db: PlatformDb;
  paymentProvider: PaymentProvider;
};

function inferDiscountStatus(startDate: Date, endDate: Date, now = new Date()): DiscountStatus {
  if (now < startDate) return "inactive";
  if (now > endDate) return "expired";
  return "active";
}

function getStatusWhereClause(status: DiscountStatus, now: Date): SQL {
  if (status === "active") return and(lte(discounts.startDate, now), gte(discounts.endDate, now))!;
  if (status === "inactive") return gt(discounts.startDate, now);
  return lt(discounts.endDate, now);
}

function discountFailure(error: string) {
  return { success: false as const, error };
}

function discountSuccess(payload: Record<string, unknown>) {
  return { success: true as const, ...payload };
}

function withProviderDiscountId<T extends { providerDiscountId?: string | null; dodoDiscountId?: string | null }>(discount: T) {
  return {
    ...discount,
    providerDiscountId: discount.providerDiscountId ?? discount.dodoDiscountId ?? null,
  };
}

export function createDiscountsService(deps: DiscountsServiceDeps) {
  async function refreshDiscountStatuses<T extends { id: string; status: DiscountStatus; startDate: Date; endDate: Date }>(
    items: T[],
    now = new Date(),
  ): Promise<T[]> {
    const idsByNextStatus = new Map<DiscountStatus, string[]>();
    const refreshed = items.map((discount) => {
      const nextStatus = inferDiscountStatus(discount.startDate, discount.endDate, now);
      if (nextStatus === discount.status) {
        return discount;
      }

      const ids = idsByNextStatus.get(nextStatus) ?? [];
      ids.push(discount.id);
      idsByNextStatus.set(nextStatus, ids);
      return { ...discount, status: nextStatus };
    });

    if (idsByNextStatus.size > 0) {
      const updatedAt = new Date();
      await Promise.all(
        [...idsByNextStatus.entries()].map(([nextStatus, ids]) =>
          deps.db
            .update(discounts)
            .set({ status: nextStatus, updatedAt })
            .where(ids.length === 1 ? eq(discounts.id, ids[0]!) : inArray(discounts.id, ids)),
        ),
      );
    }

    return refreshed;
  }

  function requireProviderDiscounts() {
    if (!deps.paymentProvider.createDiscount || !deps.paymentProvider.updateDiscount || !deps.paymentProvider.deleteDiscount || !deps.paymentProvider.finance?.listDiscounts) {
      throw new Error("Payment provider discount operations are not configured");
    }

    return deps.paymentProvider;
  }

  async function validateProviderDiscountCode(code: string): Promise<{ valid: boolean }> {
    const list = await requireProviderDiscounts().finance?.listDiscounts?.();
    const found = list?.items.find((item) => item.code === code);
    return { valid: !found };
  }

  async function validateDiscountCode(code: string, excludeId?: string) {
    const normalizedCode = code.trim().toUpperCase();

    const existing = await deps.db.query.discounts.findFirst({
      where: excludeId
        ? and(eq(discounts.code, normalizedCode), sql`${discounts.id} != ${excludeId}`)
        : eq(discounts.code, normalizedCode),
    });

    if (existing) {
      return { valid: false, error: "Discount code already exists" };
    }

    const providerValidation = await validateProviderDiscountCode(normalizedCode);
    if (!providerValidation.valid) {
      return { valid: false, error: "Discount code already exists in payment provider" };
    }

    return { valid: true };
  }

  async function generateDiscountCode(overridePrefix?: string): Promise<string> {
    const prefix = overridePrefix || "DSCT";
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

    for (let attempt = 0; attempt < 20; attempt++) {
      const p1 = Array.from(randomBytes(3)).map((byte) => alphabet[byte % alphabet.length]).join("");
      const p2 = Array.from(randomBytes(4)).map((byte) => alphabet[byte % alphabet.length]).join("");
      const code = `${prefix}-${p1}-${p2}`;

      const existing = await deps.db.query.discounts.findFirst({
        where: eq(discounts.code, code),
      });

      if (!existing) {
        return code;
      }
    }

    throw new Error("Failed to generate unique discount code");
  }

  async function getDiscounts(limit = 20, offset = 0, search?: string, status?: DiscountStatus) {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const now = new Date();
    const whereConditions: SQL[] = [];

    if (search?.trim()) whereConditions.push(like(discounts.code, `%${escapeLikePattern(search.trim().toUpperCase())}%`));
    if (status) whereConditions.push(getStatusWhereClause(status, now));

    const whereClause = whereConditions.length > 0 ? and(...whereConditions) : undefined;

    const discountsList = await deps.db.query.discounts.findMany({
      where: whereClause,
      orderBy: desc(discounts.createdAt),
      limit: normalizedLimit,
      offset: normalizedOffset,
      with: {
        userDiscounts: {
          with: {
            user: {
              columns: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    const refreshedDiscountsList = await refreshDiscountStatuses(discountsList, now);

    const totalResult = await deps.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(discounts)
      .where(whereClause);

    const total = totalResult[0]?.count || 0;
    return {
      discounts: refreshedDiscountsList.map(withProviderDiscountId),
      total,
      hasMore: normalizedOffset + normalizedLimit < total,
    };
  }

  async function getDiscountById(id: string) {
    const discount = await deps.db.query.discounts.findFirst({
      where: eq(discounts.id, id),
      with: {
        userDiscounts: {
          with: {
            user: {
              columns: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    if (!discount) {
      return { success: false, discount: null, error: "Discount not found" };
    }

    const [refreshedDiscount] = await refreshDiscountStatuses([discount]);
    return { success: true, discount: withProviderDiscountId(refreshedDiscount!) };
  }

  async function createDiscount(input: CreateDiscountInput) {
    if (input.type !== "percentage") {
      return discountFailure("Only percentage discounts are supported");
    }

    if (input.value <= 0 || input.value > 100) {
      return discountFailure("Percentage discounts must be between 0.01 and 100");
    }

    if (input.endDate <= input.startDate) {
      return discountFailure("End date must be after start date");
    }

    const normalizedCode = input.code.trim().toUpperCase();
    const codeValidation = await validateDiscountCode(normalizedCode);
    if (!codeValidation.valid) {
      return discountFailure(codeValidation.error || "Invalid discount code");
    }

    const providerDiscountData: ProviderCreateDiscountInput = {
      amount: Math.round(input.value * 100),
      type: "percentage",
      code: normalizedCode,
      expiresAt: input.endDate.toISOString(),
      name: null,
      restrictedTo: null,
      subscriptionCycles: null,
      usageLimit: input.maxUses ?? null,
    };

    const providerDiscount = await requireProviderDiscounts().createDiscount!(providerDiscountData);
    const status = inferDiscountStatus(input.startDate, input.endDate);

    let created;
    try {
      created = await deps.db.transaction(async (tx) => {
        const [createdDiscount] = await tx
          .insert(discounts)
          .values({
            code: normalizedCode,
            type: input.type,
            value: input.value.toString(),
            startDate: input.startDate,
            endDate: input.endDate,
            maxUses: input.maxUses,
            currentUses: 0,
            providerDiscountId: providerDiscount.discountId,
            dodoDiscountId: providerDiscount.discountId,
            status,
          })
          .returning();

        return createdDiscount;
      });
    } catch (error) {
      try {
        await requireProviderDiscounts().deleteDiscount!(providerDiscount.discountId);
      } catch {
        // Preserve the local persistence failure; reconciliation can retry provider cleanup separately.
      }
      throw error;
    }

    return discountSuccess({ discount: withProviderDiscountId(created) });
  }

  async function updateDiscount(input: UpdateDiscountInput) {
    const existing = await deps.db.query.discounts.findFirst({
      where: eq(discounts.id, input.id),
    });

    if (!existing) {
      return discountFailure("Discount not found");
    }

    if (input.type !== undefined && input.type !== "percentage") {
      return discountFailure("Only percentage discounts are supported");
    }

    if (input.value !== undefined && (input.value <= 0 || input.value > 100)) {
      return discountFailure("Percentage discounts must be between 0.01 and 100");
    }

    if (input.code && input.code !== existing.code) {
      const normalizedCode = input.code.trim().toUpperCase();
      const codeValidation = await validateDiscountCode(normalizedCode, input.id);
      if (!codeValidation.valid) {
        return discountFailure(codeValidation.error || "Invalid discount code");
      }

      input.code = normalizedCode;
    }

    const startDate = input.startDate ?? existing.startDate;
    const endDate = input.endDate ?? existing.endDate;
    if (endDate <= startDate) {
      return discountFailure("End date must be after start date");
    }

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (input.code !== undefined) updateData.code = input.code;
    if (input.type !== undefined) updateData.type = input.type;
    if (input.value !== undefined) updateData.value = input.value.toString();
    if (input.startDate !== undefined) updateData.startDate = input.startDate;
    if (input.endDate !== undefined) updateData.endDate = input.endDate;
    if (input.maxUses !== undefined) updateData.maxUses = input.maxUses;
    if (input.status !== undefined) updateData.status = input.status;

    const existingProviderDiscountId = existing.providerDiscountId ?? existing.dodoDiscountId;
    if (existingProviderDiscountId) {
      const providerUpdateData: ProviderUpdateDiscountInput = {};
      if (input.code !== undefined) providerUpdateData.code = input.code;
      if (input.value !== undefined) providerUpdateData.amount = Math.round(input.value * 100);
      if (input.endDate !== undefined) providerUpdateData.expiresAt = input.endDate.toISOString();
      if (input.maxUses !== undefined) providerUpdateData.usageLimit = input.maxUses ?? null;
      if (Object.keys(providerUpdateData).length > 0) {
        await requireProviderDiscounts().updateDiscount!(existingProviderDiscountId, providerUpdateData);
      }
    }

    const [updated] = await deps.db
      .update(discounts)
      .set(updateData)
      .where(eq(discounts.id, input.id))
      .returning();

    return discountSuccess({ discount: withProviderDiscountId(updated), previousDiscount: withProviderDiscountId(existing) });
  }

  async function deleteDiscount(id: string) {
    const existing = await deps.db.query.discounts.findFirst({
      where: eq(discounts.id, id),
    });

    if (!existing) {
      return discountFailure("Discount not found");
    }

    const existingProviderDiscountId = existing.providerDiscountId ?? existing.dodoDiscountId;
    if (existingProviderDiscountId) {
      await requireProviderDiscounts().deleteDiscount!(existingProviderDiscountId);
    }

    await deps.db.delete(discounts).where(eq(discounts.id, id));
    return discountSuccess({ previousDiscount: withProviderDiscountId(existing) });
  }

  return {
    generateDiscountCode,
    validateDiscountCode,
    createDiscount,
    getDiscounts,
    getDiscountById,
    updateDiscount,
    deleteDiscount,
  };
}
