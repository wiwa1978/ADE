import { errorCode } from "@platform/contracts/wire";
import { ApiRequestError } from "@platform/frontend-shared";

export type AdminAccessCheck =
  | { allowed: true }
  | { allowed: false; reason: "totp-enrollment-required" | "two-factor-required" | "forbidden" };

export async function checkAdminAccess(loadStatus: () => Promise<unknown>): Promise<AdminAccessCheck> {
  try {
    const status = await loadStatus();
    if (typeof status !== "object" || status === null || !("data" in status)) {
      return { allowed: false, reason: "forbidden" };
    }
    const data = status.data;
    if (typeof data !== "object" || data === null
      || !("totpRequired" in data) || typeof data.totpRequired !== "boolean"
      || !("twoFactorEnabled" in data) || typeof data.twoFactorEnabled !== "boolean"
      || !("canEnrollTotp" in data) || typeof data.canEnrollTotp !== "boolean") {
      return { allowed: false, reason: "forbidden" };
    }

    if (data.totpRequired && !data.twoFactorEnabled) {
      return data.canEnrollTotp
        ? { allowed: false, reason: "totp-enrollment-required" }
        : { allowed: false, reason: "forbidden" };
    }

    return { allowed: true };
  } catch (error) {
    const reason = error instanceof ApiRequestError && error.errorCode === errorCode.twoFactorRequired
      ? "two-factor-required"
      : "forbidden";
    return { allowed: false, reason };
  }
}
