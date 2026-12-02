import { and, count, desc, eq, gte, ilike, inArray, or, sql } from "drizzle-orm";

import { accountClosures, creditPurchases, creditTransactions, user, vouchers } from "@platform/platform-db";
import type { PlatformDb, PlatformDbTransaction } from "@platform/platform-db";

import { escapeLikePattern, normalizeLimit, normalizeOffset, safeCompare } from "../../lib/utils";
import { getCreditBalanceSummary } from "../billing/service";
import { createAuditService, type getAuditRequestContext } from "../audit/service";

type AdminServiceDeps = {
  db: PlatformDb;
  adminSecret?: string;
};

export function createAdminService(deps: AdminServiceDeps) {
  function normalizeSearchEmail(searchEmail?: string) {
    const normalized = searchEmail?.trim();
    return normalized ? normalized.slice(0, 255) : undefined;
  }

  function getUserListCondition(search?: string, role?: "user" | "admin") {
    const normalized = search?.trim().slice(0, 255);
    const conditions = [];

    if (normalized) {
      const pattern = `%${escapeLikePattern(normalized)}%`;
      conditions.push(or(ilike(user.name, pattern), ilike(user.email, pattern)));
    }

    if (role) {
      conditions.push(eq(user.role, role));
    }

    return conditions.length > 0 ? and(...conditions) : undefined;
  }

  async function verifySecret(input: string, configuredSecret: string | undefined, missingError: string) {
    if (!configuredSecret) {
      return { success: false as const, error: missingError };
    }

    const trimmedInput = input.trim();
    const trimmedSecret = configuredSecret.trim();

    if (!trimmedInput) {
      return { success: false as const, error: "Secret key is required." };
    }

    const isValid =
      trimmedInput.length === trimmedSecret.length && safeCompare(trimmedInput, trimmedSecret);

    return {
      success: isValid,
      error: isValid ? undefined : "Invalid secret key provided.",
    };
  }

  async function verifyAdminSecret(secret: string) {
    return verifySecret(secret, deps.adminSecret, "Admin secret is not configured.");
  }

  async function getDashboardStats() {
    const now = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [[userTotals], [purchaseTotals], [transactionTotals]] = await Promise.all([
      deps.db
        .select({
          totalUsers: count(),
          thisMonthUsers: sql<number>`COUNT(*) FILTER (WHERE ${user.createdAt} >= ${sql.param(startOfThisMonth, user.createdAt)})::int`,
          lastMonthUsers: sql<number>`COUNT(*) FILTER (WHERE ${user.createdAt} < ${sql.param(endOfLastMonth, user.createdAt)})::int`,
          totalBannedUsers: sql<number>`COUNT(*) FILTER (WHERE ${user.banned} = true)::int`,
        })
        .from(user),
      deps.db
        .select({
          totalCompletedPurchases: sql<number>`COUNT(*) FILTER (WHERE ${creditPurchases.paymentStatus} = 'completed')::int`,
          lastMonthCompletedPurchases: sql<number>`COUNT(*) FILTER (WHERE ${creditPurchases.paymentStatus} = 'completed' AND ${creditPurchases.createdAt} < ${sql.param(endOfLastMonth, creditPurchases.createdAt)})::int`,
          totalPendingPurchases: sql<number>`COUNT(*) FILTER (WHERE ${creditPurchases.paymentStatus} = 'pending')::int`,
          totalFailedPurchases: sql<number>`COUNT(*) FILTER (WHERE ${creditPurchases.paymentStatus} = 'failed')::int`,
          totalRefundedPurchases: sql<number>`COUNT(*) FILTER (WHERE ${creditPurchases.paymentStatus} = 'refunded')::int`,
        })
        .from(creditPurchases),
      deps.db
        .select({
          totalUsageTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'usage')::int`,
          lastMonthUsageTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'usage' AND ${creditTransactions.createdAt} < ${sql.param(endOfLastMonth, creditTransactions.createdAt)})::int`,
          totalBonusTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'bonus')::int`,
          totalPurchaseTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'purchase')::int`,
          lastMonthPurchaseTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'purchase' AND ${creditTransactions.createdAt} < ${sql.param(endOfLastMonth, creditTransactions.createdAt)})::int`,
          totalRefundTransactions: sql<number>`COUNT(*) FILTER (WHERE ${creditTransactions.type} = 'refund')::int`,
        })
        .from(creditTransactions),
    ]);

    return {
      totalUsers: Number(userTotals?.totalUsers ?? 0),
      thisMonthUsers: Number(userTotals?.thisMonthUsers ?? 0),
      lastMonthUsers: Number(userTotals?.lastMonthUsers ?? 0),
      totalBannedUsers: Number(userTotals?.totalBannedUsers ?? 0),
      totalCompletedPurchases: Number(purchaseTotals?.totalCompletedPurchases ?? 0),
      lastMonthCompletedPurchases: Number(purchaseTotals?.lastMonthCompletedPurchases ?? 0),
      totalPendingPurchases: Number(purchaseTotals?.totalPendingPurchases ?? 0),
      totalFailedPurchases: Number(purchaseTotals?.totalFailedPurchases ?? 0),
      totalRefundedPurchases: Number(purchaseTotals?.totalRefundedPurchases ?? 0),
      totalUsageTransactions: Number(transactionTotals?.totalUsageTransactions ?? 0),
      lastMonthUsageTransactions: Number(transactionTotals?.lastMonthUsageTransactions ?? 0),
      totalBonusTransactions: Number(transactionTotals?.totalBonusTransactions ?? 0),
      totalPurchaseTransactions: Number(transactionTotals?.totalPurchaseTransactions ?? 0),
      lastMonthPurchaseTransactions: Number(transactionTotals?.lastMonthPurchaseTransactions ?? 0),
      totalRefundTransactions: Number(transactionTotals?.totalRefundTransactions ?? 0),
    };
  }

  async function getVoucherStats() {
    const [voucherTotals] = await deps.db
      .select({
        totalVouchers: count(),
        activeVouchers: sql<number>`COALESCE(SUM(CASE WHEN ${vouchers.status} = 'active' THEN 1 ELSE 0 END), 0)`,
        redeemedVouchers: sql<number>`COALESCE(SUM(CASE WHEN ${vouchers.status} = 'redeemed' THEN 1 ELSE 0 END), 0)`,
        totalVoucherCredits: sql<number>`COALESCE(SUM(${vouchers.creditAmount} * ${vouchers.currentRedemptions}), 0)`,
      })
      .from(vouchers);

    return {
      totalVouchers: voucherTotals?.totalVouchers || 0,
      activeVouchers: voucherTotals?.activeVouchers || 0,
      redeemedVouchers: voucherTotals?.redeemedVouchers || 0,
      totalVoucherCredits: voucherTotals?.totalVoucherCredits || 0,
    };
  }

  async function getUsers(limit = 20, offset = 0, search?: string, role?: "user" | "admin") {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const whereCondition = getUserListCondition(search, role);

    const usersQuery = deps.db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        role: user.role,
        banned: user.banned,
        emailVerified: user.emailVerified,
        fullProductAccess: user.fullProductAccess,
        createdAt: user.createdAt,
      })
      .from(user);

    const countQuery = deps.db.select({ count: count() }).from(user);

    const [users, totalResult] = await Promise.all([
      (whereCondition ? usersQuery.where(whereCondition) : usersQuery)
        .orderBy(desc(user.createdAt))
        .limit(normalizedLimit)
        .offset(normalizedOffset),
      whereCondition ? countQuery.where(whereCondition) : countQuery,
    ]);

    return {
      users,
      total: totalResult[0]?.count || 0,
    };
  }

  async function searchUsers(query: string, limit = 20) {
    const normalizedQuery = query.trim();
    const normalizedLimit = normalizeLimit(limit, 50);

    if (normalizedQuery.length < 2) {
      return [];
    }

    const pattern = `%${escapeLikePattern(normalizedQuery)}%`;
    return deps.db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
      })
      .from(user)
      .where(or(ilike(user.name, pattern), ilike(user.email, pattern)))
      .limit(normalizedLimit);
  }

  async function getUserStats() {
    const [totalUsers, admins, banned] = await Promise.all([
      deps.db.select({ count: count() }).from(user),
      deps.db
        .select({ count: count() })
        .from(user)
        .where(eq(user.role, "admin")),
      deps.db.select({ count: count() }).from(user).where(eq(user.banned, true)),
    ]);

    return {
      totalUsers: totalUsers[0]?.count || 0,
      totalAdmins: admins[0]?.count || 0,
      totalBanned: banned[0]?.count || 0,
    };
  }

  async function getUserById(userId: string) {
    const rows = await deps.db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        fullProductAccess: user.fullProductAccess,
        image: user.image,
        role: user.role,
        banned: user.banned,
        banReason: user.banReason,
        banExpires: user.banExpires,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    return rows[0] ?? null;
  }

  async function setFullProductAccess(userId: string, enabled: boolean, auditContext: ReturnType<typeof getAuditRequestContext>) {
    return deps.db.transaction(async (tx) => {
      const [previous] = await tx.select({ fullProductAccess: user.fullProductAccess }).from(user).where(eq(user.id, userId)).for("update");
      if (!previous) return { status: "not_found" as const };
      if (await tx.query.accountClosures.findFirst({ where: eq(accountClosures.userId, userId) })) return { status: "account_closing" as const };
      if (previous.fullProductAccess !== enabled) {
        await tx.update(user).set({ fullProductAccess: enabled, updatedAt: new Date() }).where(eq(user.id, userId));
        const audit = await createAuditService({ db: tx }).recordAuditEntry({
          ...auditContext,
          action: "admin.user.full_product_access.update",
          outcome: "success",
          targetType: "user",
          targetId: userId,
          before: previous,
          after: { fullProductAccess: enabled },
        });
        if (!audit.success) throw new Error("Full product access audit failed");
      }
      return { status: "saved" as const, fullProductAccess: enabled };
    });
  }

  async function countActiveAdmins() {
    const [result] = await deps.db
      .select({ count: count() })
      .from(user)
      .where(and(eq(user.role, "admin"), eq(user.banned, false)));

    return Number(result?.count ?? 0);
  }

  async function getUserCreditBalance(userId: string) {
    return getCreditBalanceSummary(deps.db, userId);
  }

  async function getUserCreditHistory(userId: string, limit = 50) {
    const normalizedLimit = normalizeLimit(limit, 100);

    return deps.db.query.creditTransactions.findMany({
      where: eq(creditTransactions.userId, userId),
      orderBy: desc(creditTransactions.createdAt),
      limit: normalizedLimit,
    });
  }

  async function getUserCreditPurchases(userId: string, limit = 50) {
    const normalizedLimit = normalizeLimit(limit, 100);

    return deps.db
      .select({
        id: creditPurchases.id,
        packageKey: creditPurchases.packageKey,
        credits: creditPurchases.credits,
        bonusCredits: creditPurchases.bonusCredits,
        priceExclVat: creditPurchases.priceExclVat,
        priceInclVat: creditPurchases.priceInclVat,
        vatAmount: creditPurchases.vatAmount,
        currency: creditPurchases.currency,
        paymentSnapshot: creditPurchases.paymentSnapshot,
        paymentStatus: creditPurchases.paymentStatus,
        paymentId: creditPurchases.paymentId,
        createdAt: creditPurchases.createdAt,
      })
      .from(creditPurchases)
      .where(eq(creditPurchases.userId, userId))
      .orderBy(desc(creditPurchases.createdAt))
      .limit(normalizedLimit);
  }

  type TimeRange = "daily" | "weekly" | "monthly" | "yearly";
  type DateTruncUnit = "day" | "week" | "month" | "year";
  const TIME_RANGE_CONFIGS: Record<TimeRange, { dateTrunc: DateTruncUnit; daysBack: number }> = {
    daily: { dateTrunc: "day", daysBack: 30 },
    weekly: { dateTrunc: "week", daysBack: 84 },
    monthly: { dateTrunc: "month", daysBack: 365 },
    yearly: { dateTrunc: "year", daysBack: 365 * 5 },
  };

  function getTimeRangeConfig(timeRange: TimeRange) {
    return Object.hasOwn(TIME_RANGE_CONFIGS, timeRange) ? TIME_RANGE_CONFIGS[timeRange] : TIME_RANGE_CONFIGS.daily;
  }

  function dateTruncPeriod(unit: DateTruncUnit, column: typeof creditPurchases.createdAt | typeof creditTransactions.createdAt) {
    if (unit === "day") return sql<string>`DATE_TRUNC('day', ${column})`;
    if (unit === "week") return sql<string>`DATE_TRUNC('week', ${column})`;
    if (unit === "month") return sql<string>`DATE_TRUNC('month', ${column})`;
    return sql<string>`DATE_TRUNC('year', ${column})`;
  }

  function calculateStartDate(daysBack: number): Date {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - daysBack);
    return startDate;
  }

  function centsToEur(cents: number): number {
    return Number(cents) / 100;
  }

  async function getBillingStats() {
    const [
      totalPurchasesResult,
      totalCreditsPurchasedResult,
      totalCreditsConsumedResult,
      totalRevenueResult,
      creditTransactionTotalsResult,
    ] =
      await Promise.all([
        deps.db
          .select({ count: count() })
          .from(creditPurchases)
          .where(eq(creditPurchases.paymentStatus, "completed")),
        deps.db
          .select({
            total: sql<number>`COALESCE(SUM(${creditPurchases.credits} + ${creditPurchases.bonusCredits}), 0)`,
            purchased: sql<number>`COALESCE(SUM(${creditPurchases.credits}), 0)`,
            bonus: sql<number>`COALESCE(SUM(${creditPurchases.bonusCredits}), 0)`,
          })
          .from(creditPurchases)
          .where(eq(creditPurchases.paymentStatus, "completed")),
        deps.db
          .select({
            total: sql<number>`COALESCE(ROUND(SUM(CASE WHEN ${creditTransactions.type} = 'usage' THEN ABS(CAST(${creditTransactions.amount} AS NUMERIC)) ELSE 0 END)), 0)`,
          })
          .from(creditTransactions),
        deps.db
          .select({
            total: sql<number>`COALESCE(SUM(${creditPurchases.priceInclVat}), 0)`,
          })
          .from(creditPurchases)
          .where(eq(creditPurchases.paymentStatus, "completed")),
        deps.db
          .select({
            voucher: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'voucher' THEN CAST(${creditTransactions.amount} AS NUMERIC) ELSE 0 END), 0)`,
            bonus: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'bonus' THEN CAST(${creditTransactions.amount} AS NUMERIC) ELSE 0 END), 0)`,
            refund: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'refund' THEN CAST(${creditTransactions.amount} AS NUMERIC) ELSE 0 END), 0)`,
            adminAdjustment: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'admin_adjustment' THEN CAST(${creditTransactions.amount} AS NUMERIC) ELSE 0 END), 0)`,
          })
          .from(creditTransactions),
      ]);

    const purchasedCredits = Number(totalCreditsPurchasedResult[0]?.purchased ?? 0);
    const purchaseBonusCredits = Number(totalCreditsPurchasedResult[0]?.bonus ?? 0);
    const voucherCredits = Number(creditTransactionTotalsResult[0]?.voucher ?? 0);
    const bonusCredits = Number(creditTransactionTotalsResult[0]?.bonus ?? 0);
    const refundCredits = Number(creditTransactionTotalsResult[0]?.refund ?? 0);
    const adminAdjustmentCredits = Number(creditTransactionTotalsResult[0]?.adminAdjustment ?? 0);

    return {
      totalPurchases: totalPurchasesResult[0]?.count ?? 0,
      totalCreditsPurchased: purchasedCredits + purchaseBonusCredits + voucherCredits + refundCredits + adminAdjustmentCredits,
      purchasedCredits,
      bonusCredits,
      purchaseBonusCredits,
      voucherCredits,
      refundCredits,
      adminAdjustmentCredits,
      totalCreditsConsumed: Number(totalCreditsConsumedResult[0]?.total ?? 0),
      totalRevenue: centsToEur(totalRevenueResult[0]?.total ?? 0),
    };
  }

  async function getRevenueData(timeRange: TimeRange) {
    const { dateTrunc, daysBack } = getTimeRangeConfig(timeRange);
    const startDate = calculateStartDate(daysBack);
    const period = dateTruncPeriod(dateTrunc, creditPurchases.createdAt);
    const result = await deps.db
      .select({
        period,
        revenue: sql<number>`COALESCE(SUM(${creditPurchases.priceInclVat}), 0)`,
        count: count(),
      })
      .from(creditPurchases)
      .where(and(eq(creditPurchases.paymentStatus, "completed"), gte(creditPurchases.createdAt, startDate)))
      .groupBy(period)
      .orderBy(period);

    return result.map((item) => ({
      period: item.period,
      revenue: centsToEur(item.revenue),
      count: Number(item.count),
    }));
  }

  async function getAllTransactions(limit = 20, offset = 0, searchEmail?: string) {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const normalizedSearchEmail = normalizeSearchEmail(searchEmail);
    const whereCondition = normalizedSearchEmail ? ilike(user.email, `%${escapeLikePattern(normalizedSearchEmail)}%`) : undefined;

    const [transactions, totalCountResult] = await Promise.all([
      deps.db
        .select({
          id: creditTransactions.id,
          type: creditTransactions.type,
          amount: creditTransactions.amount,
          description: creditTransactions.description,
          balanceAfter: creditTransactions.balanceAfter,
          createdAt: creditTransactions.createdAt,
          userId: creditTransactions.userId,
          userName: user.name,
          userEmail: user.email,
        })
        .from(creditTransactions)
        .innerJoin(user, eq(creditTransactions.userId, user.id))
        .where(whereCondition)
        .orderBy(desc(creditTransactions.createdAt))
        .limit(normalizedLimit)
        .offset(normalizedOffset),
      deps.db
        .select({ count: count() })
        .from(creditTransactions)
        .innerJoin(user, eq(creditTransactions.userId, user.id))
        .where(whereCondition),
    ]);

    const total = totalCountResult[0]?.count ?? 0;
    return {
      transactions: transactions.map((transaction) => ({
        ...transaction,
        createdAt: transaction.createdAt.toISOString(),
      })),
      total,
      hasMore: normalizedOffset + normalizedLimit < total,
    };
  }

  async function getAllPurchases(limit = 20, offset = 0, searchEmail?: string, paymentStatus?: "pending" | "completed" | "failed" | "refunded") {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const normalizedSearchEmail = normalizeSearchEmail(searchEmail);
    const conditions = [];
    if (normalizedSearchEmail) conditions.push(ilike(user.email, `%${escapeLikePattern(normalizedSearchEmail)}%`));
    if (paymentStatus) conditions.push(eq(creditPurchases.paymentStatus, paymentStatus));
    const whereCondition = conditions.length > 0 ? and(...conditions) : undefined;
    const [purchases, totalCountResult] = await Promise.all([
      deps.db
        .select({
          id: creditPurchases.id,
          packageKey: creditPurchases.packageKey,
          credits: creditPurchases.credits,
          bonusCredits: creditPurchases.bonusCredits,
          priceExclVat: creditPurchases.priceExclVat,
          priceInclVat: creditPurchases.priceInclVat,
          vatAmount: creditPurchases.vatAmount,
          currency: creditPurchases.currency,
          paymentSnapshot: creditPurchases.paymentSnapshot,
          paymentStatus: creditPurchases.paymentStatus,
          paymentId: creditPurchases.paymentId,
          createdAt: creditPurchases.createdAt,
          userId: creditPurchases.userId,
          userName: user.name,
          userEmail: user.email,
        })
        .from(creditPurchases)
        .innerJoin(user, eq(creditPurchases.userId, user.id))
        .where(whereCondition)
        .orderBy(desc(creditPurchases.createdAt))
        .limit(normalizedLimit)
        .offset(normalizedOffset),
      deps.db
        .select({ count: count() })
        .from(creditPurchases)
        .innerJoin(user, eq(creditPurchases.userId, user.id))
        .where(whereCondition),
    ]);

    const total = totalCountResult[0]?.count ?? 0;
    return {
      purchases: purchases.map((purchase) => ({
        ...purchase,
        createdAt: purchase.createdAt.toISOString(),
      })),
      total,
      hasMore: normalizedOffset + normalizedLimit < total,
    };
  }

  async function getTransactionData(timeRange: TimeRange) {
    const { dateTrunc, daysBack } = getTimeRangeConfig(timeRange);
    const startDate = calculateStartDate(daysBack);
    const period = dateTruncPeriod(dateTrunc, creditTransactions.createdAt);
    const result = await deps.db
      .select({
        period,
        count: count(),
      })
      .from(creditTransactions)
      .where(gte(creditTransactions.createdAt, startDate))
      .groupBy(period)
      .orderBy(period);

    return result.map((item) => ({
      period: item.period,
      count: Number(item.count),
    }));
  }

  async function getCreditsConsumedData(timeRange: TimeRange) {
    const { dateTrunc, daysBack } = getTimeRangeConfig(timeRange);
    const startDate = calculateStartDate(daysBack);
    const period = dateTruncPeriod(dateTrunc, creditTransactions.createdAt);
    const result = await deps.db
      .select({
        period,
        consumed: sql<number>`COALESCE(ROUND(SUM(CASE WHEN ${creditTransactions.type} = 'usage' THEN ABS(CAST(${creditTransactions.amount} AS NUMERIC)) ELSE 0 END)), 0)`,
      })
      .from(creditTransactions)
      .where(gte(creditTransactions.createdAt, startDate))
      .groupBy(period)
      .orderBy(period);

    return result.map((item) => ({
      period: item.period,
      consumed: Number(item.consumed),
    }));
  }

  async function withGovernanceLock<T>(action: () => Promise<T>): Promise<T> {
    return deps.db.transaction(async (tx: PlatformDbTransaction) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('admin-governance'))`);
      return action();
    });
  }

  return {
    verifyAdminSecret,
    getDashboardStats,
    getVoucherStats,
    getUsers,
    searchUsers,
    getUserStats,
    getUserById,
    setFullProductAccess,
    countActiveAdmins,
    withGovernanceLock,
    getUserCreditBalance,
    getUserCreditHistory,
    getUserCreditPurchases,
    getBillingStats,
    getRevenueData,
    getAllTransactions,
    getAllPurchases,
    getTransactionData,
    getCreditsConsumedData,
  };
}
