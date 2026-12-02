import { errorCode } from "@platform/contracts";

/** Apply current account restrictions to every authenticated transport. */
export function enforceAccountAccess(input: {
  banned?: boolean | null;
  banExpires?: Date | null;
  now?: Date;
}) {
  if (input.banned && (!input.banExpires || input.banExpires > (input.now ?? new Date()))) {
    return {
      ok: false as const,
      status: 403 as const,
      errorCode: errorCode.accountBanned,
      error: "Account is banned",
    };
  }
  return { ok: true as const };
}
