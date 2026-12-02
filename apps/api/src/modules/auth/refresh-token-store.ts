import { and, eq, gt, isNull, lte } from "drizzle-orm";

import type { AuthModuleOptions } from "@platform/auth-core";
import { mobileRefreshToken, type PlatformDb } from "@platform/platform-db";

export function createMobileRefreshTokenStore(db: PlatformDb): AuthModuleOptions["refreshTokens"] {
  return {
    async create({ tokenHash, userId, expiresAt }) {
      await db.insert(mobileRefreshToken).values({
        tokenHash,
        userId,
        expiresAt,
      });
    },
    async findActiveByHash(tokenHash) {
      const [record] = await db
        .select({ userId: mobileRefreshToken.userId })
        .from(mobileRefreshToken)
        .where(and(
          eq(mobileRefreshToken.tokenHash, tokenHash),
          isNull(mobileRefreshToken.revokedAt),
          gt(mobileRefreshToken.expiresAt, new Date()),
        ));

      return record ?? null;
    },
    async findByHash(tokenHash) {
      const [record] = await db
        .select({
          userId: mobileRefreshToken.userId,
          expiresAt: mobileRefreshToken.expiresAt,
          revokedAt: mobileRefreshToken.revokedAt,
          replacedByTokenHash: mobileRefreshToken.replacedByTokenHash,
        })
        .from(mobileRefreshToken)
        .where(eq(mobileRefreshToken.tokenHash, tokenHash))
        .limit(1);

      return record ?? null;
    },
    async rotate({ currentTokenHash, nextTokenHash, userId, nextExpiresAt }) {
      return db.transaction(async (tx) => {
        const now = new Date();
        const updatedRows = await tx
          .update(mobileRefreshToken)
          .set({ revokedAt: now, replacedByTokenHash: nextTokenHash })
          .where(and(
            eq(mobileRefreshToken.tokenHash, currentTokenHash),
            eq(mobileRefreshToken.userId, userId),
            isNull(mobileRefreshToken.revokedAt),
            gt(mobileRefreshToken.expiresAt, now),
          ))
          .returning({ id: mobileRefreshToken.id });

        if (updatedRows.length === 0) return false;

        await tx.insert(mobileRefreshToken).values({
          tokenHash: nextTokenHash,
          userId,
          expiresAt: nextExpiresAt,
        });
        return true;
      });
    },
    async revokeByHash(tokenHash) {
      await db
        .update(mobileRefreshToken)
        .set({ revokedAt: new Date() })
        .where(and(eq(mobileRefreshToken.tokenHash, tokenHash), isNull(mobileRefreshToken.revokedAt)));
    },
    async revokeAllForUser(userId) {
      await db
        .update(mobileRefreshToken)
        .set({ revokedAt: new Date() })
        .where(and(eq(mobileRefreshToken.userId, userId), isNull(mobileRefreshToken.revokedAt)));
    },
    async cleanupExpired() {
      await db
        .delete(mobileRefreshToken)
        .where(lte(mobileRefreshToken.expiresAt, new Date()));
    },
  };
}
