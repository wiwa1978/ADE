import { sql } from "drizzle-orm";
import type { PlatformDb } from "@platform/platform-db";

export type OperationalCheck = { key: string; count: number };

/** Counts only; no identities, payloads or financial amounts leave the database. */
export async function platformOperationalChecks(db: PlatformDb, now = new Date()): Promise<OperationalCheck[]> {
  const stale = new Date(now.getTime() - 30 * 60_000).toISOString();
  const abandoned = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
  const rows = await db.execute(sql<{ key: string; count: number }>`
    select 'webhooks' as key, count(*)::int as count from payment_webhook_events
      where processing_status = 'dead_lettered' or (processing_status in ('failed', 'processing') and updated_at < ${stale})
    union all select 'refunds', count(*)::int from subscription_payments
      where refund_status in ('requested', 'pending', 'uncertain') and updated_at < ${stale}
    union all select 'checkout_outcomes', count(*)::int from checkout_intents
      where status in ('pending', 'failed') and created_at < ${abandoned}
      and (checkout_url is not null or metadata->>'providerAttempted' = 'true')
    union all select 'billing_drift', count(*)::int from billing_reconciliation_issues
      where status in ('open', 'acknowledged') and first_seen_at < ${stale}
    union all select 'account_closures', count(*)::int from account_closure
      where status = 'closing' and updated_at < ${abandoned}
    union all select 'background_events', count(*)::int from background_events
      where status <> 'published' and created_at < ${stale}
    union all select 'background_jobs', count(*)::int from pgboss.job
      where (name = 'platform-dead-letter' and state = 'created')
        or (name <> 'platform-dead-letter' and left(name, 10) <> '__pgboss__'
          and state in ('created', 'retry') and start_after < ${stale})
    union all select 'transaction_refunds', count(*)::int from transaction_orders
      where status = 'refund_pending' and updated_at < ${stale}
    union all select 'credit_refunds', count(*)::int from credit_purchases
      where payment_status='completed' and payment_snapshot->'adminRefund'->>'status' in ('requested','pending','uncertain') and updated_at < ${stale}
  `);
  return Array.from(rows).map(row => ({ key: String(row.key), count: Number(row.count) }));
}

export function createOperationalHealthCheck(deps: {
  db: PlatformDb;
  productChecks?: () => Promise<OperationalCheck[]>;
  report: (record: { event: "platform.operational_health"; healthy: boolean; checks: OperationalCheck[] }) => void;
}) {
  return async () => {
    const checks = [...await platformOperationalChecks(deps.db), ...await deps.productChecks?.() ?? []];
    if (checks.some(check => !Number.isSafeInteger(check.count) || check.count < 0)) throw new Error("Invalid operational check count");
    const healthy = checks.every(check => check.count === 0);
    deps.report({ event: "platform.operational_health", healthy, checks });
    return { healthy, checks };
  };
}
