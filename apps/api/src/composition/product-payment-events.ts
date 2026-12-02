import type { NormalizedPaymentEvent } from "@platform/payments-core";
import type { PlatformDb } from "@platform/platform-db";

/** A product hook: react to every verified payment event, for example to record revenue. Must not throw. */
export async function onProductPaymentEvent(_db: PlatformDb, _event: NormalizedPaymentEvent): Promise<void> {}
