import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { mobileSignInBackoffMs, type MobileSignInBackoffStore } from "@platform/auth-core";
import { rateLimitBuckets, type PlatformDb } from "@platform/platform-db";

const MOBILE_BACKOFF_RETENTION_MS = 60 * 60_000;

function backoffBucketKey(rawKey: string) {
  return createHash("sha256").update(`mobile-sign-in-backoff:${rawKey}`).digest("hex");
}

/**
 * Postgres-backed progressive backoff for mobile sign-in failures.
 * Shares state across API replicas and restarts without leaking raw credentials into the DB.
 */
export function createPostgresMobileSignInBackoffStore(db: PlatformDb): MobileSignInBackoffStore {
  return {
    async retryAfterSeconds(rawKey, now) {
      const key = backoffBucketKey(rawKey);
      const [bucket] = await db
        .select({ count: rateLimitBuckets.count, resetAt: rateLimitBuckets.resetAt, updatedAt: rateLimitBuckets.updatedAt })
        .from(rateLimitBuckets)
        .where(eq(rateLimitBuckets.key, key))
        .limit(1);

      if (!bucket) return 0;
      const nowDate = new Date(now);
      if (bucket.resetAt <= nowDate) return 0;

      const backoffMs = mobileSignInBackoffMs(bucket.count);
      if (backoffMs <= 0) return 0;

      const blockedUntilMs = bucket.updatedAt.getTime() + backoffMs;
      if (blockedUntilMs <= now) return 0;
      return Math.ceil((blockedUntilMs - now) / 1000);
    },

    async recordFailure(rawKey, now) {
      const key = backoffBucketKey(rawKey);
      const nowDate = new Date(now);
      const nextResetAt = new Date(now + MOBILE_BACKOFF_RETENTION_MS);

      await db
        .insert(rateLimitBuckets)
        .values({ key, count: 1, resetAt: nextResetAt, updatedAt: nowDate })
        .onConflictDoUpdate({
          target: rateLimitBuckets.key,
          set: {
            count: sql<number>`case when ${rateLimitBuckets.resetAt} <= ${sql.param(nowDate, rateLimitBuckets.resetAt)} then 1 else ${rateLimitBuckets.count} + 1 end`,
            resetAt: nextResetAt,
            updatedAt: nowDate,
          },
        });
    },

    async clearFailures(rawKey) {
      const key = backoffBucketKey(rawKey);
      await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
    },
  };
}
