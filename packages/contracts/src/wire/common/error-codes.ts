import { z } from "zod";

/**
 * Closed set of machine-readable error codes returned in `errorCode` of an
 * `errorResultSchema` envelope. Native and non-TS clients switch on these
 * values; never embed user-facing English strings in `errorCode`.
 *
 * Add new codes here before emitting them from the API. Keep generic HTTP/API
 * codes separate from domain-specific auth, billing, and provider codes.
 */
export const errorCode = {
  // generic HTTP/API errors
  badRequest: "BAD_REQUEST",
  validationFailed: "VALIDATION_FAILED",
  unauthorized: "UNAUTHORIZED",
  forbidden: "FORBIDDEN",
  notFound: "NOT_FOUND",
  conflict: "CONFLICT",
  payloadTooLarge: "PAYLOAD_TOO_LARGE",
  rateLimited: "RATE_LIMITED",
  badGateway: "BAD_GATEWAY",
  serviceUnavailable: "SERVICE_UNAVAILABLE",
  internalServerError: "INTERNAL_SERVER_ERROR",
  networkError: "NETWORK_ERROR",
  operationFailed: "OPERATION_FAILED",
  unexpectedError: "UNEXPECTED_ERROR",
  requestAborted: "REQUEST_ABORTED",
  // auth
  invalidCredentials: "INVALID_CREDENTIALS",
  emailNotVerified: "EMAIL_NOT_VERIFIED",
  twoFactorRequired: "TWO_FACTOR_REQUIRED",
  accountBanned: "ACCOUNT_BANNED",
  invalidToken: "INVALID_TOKEN",
  passwordCompromised: "PASSWORD_COMPROMISED",
  userAlreadyExists: "USER_ALREADY_EXISTS",
  invalidRefreshToken: "INVALID_REFRESH_TOKEN",
  refreshTokenReused: "REFRESH_TOKEN_REUSED",
  // entitlements
  paymentRequired: "PAYMENT_REQUIRED",
  creditConfirmationRequired: "CREDIT_CONFIRMATION_REQUIRED",
  creditOperationRefused: "CREDIT_OPERATION_REFUSED",
  idempotencyKeyRequired: "IDEMPOTENCY_KEY_REQUIRED",
  // payments
  webhookSignatureMissing: "WEBHOOK_SIGNATURE_MISSING",
  webhookSignatureInvalid: "WEBHOOK_SIGNATURE_INVALID",
  webhookTimestampOutOfWindow: "WEBHOOK_TIMESTAMP_OUT_OF_WINDOW",
  webhookUserMismatch: "WEBHOOK_USER_MISMATCH",
} as const;

export type ErrorCode = (typeof errorCode)[keyof typeof errorCode];

export const errorCodeSchema = z.enum(
  Object.values(errorCode) as [ErrorCode, ...ErrorCode[]],
);

type ErrorReference = { title: string; guidance: string };

export const errorCodeReference: Record<ErrorCode, ErrorReference> = {
  BAD_REQUEST: { title: "Invalid request", guidance: "Check request parameters and the action being submitted." },
  VALIDATION_FAILED: { title: "Input validation failed", guidance: "Correct the highlighted fields. Check client/server schema versions if valid input is rejected." },
  UNAUTHORIZED: { title: "Authentication required", guidance: "Sign in again. Check cookie domain, expiration and the correct customer/admin portal." },
  FORBIDDEN: { title: "Access denied", guidance: "Check role, capabilities, impersonation restrictions and the correct portal. Do not bypass authorization." },
  NOT_FOUND: { title: "Record or route not found", guidance: "Check the requested URL or record; it may have been removed or may not be accessible." },
  CONFLICT: { title: "Conflicting state", guidance: "Refresh and inspect the current record before retrying. Do not repeat financial operations blindly." },
  PAYLOAD_TOO_LARGE: { title: "Request too large", guidance: "Reduce the upload or request size." },
  RATE_LIMITED: { title: "Too many requests", guidance: "Wait for Retry-After before trying again. Check repeated requests or automation." },
  BAD_GATEWAY: { title: "Upstream provider failure", guidance: "Check provider health and matching API logs. Verify business outcome before repeating an action." },
  SERVICE_UNAVAILABLE: { title: "Service unavailable", guidance: "Check API/database readiness, deployment state and provider connectivity." },
  INTERNAL_SERVER_ERROR: { title: "Server failure", guidance: "Find the request ID in API logs; inspect the server exception without exposing internal details to the user." },
  NETWORK_ERROR: { title: "Browser could not reach the API", guidance: "Check connectivity, DNS/TLS, CORS, CSP and API URL. Use the canonical application URL. A blocked browser request may have no API request ID." },
  OPERATION_FAILED: { title: "Operation failed without a more specific code", guidance: "This is a fallback, not an exact diagnosis. Ask for the action, time and page URL, then inspect app/client logs." },
  UNEXPECTED_ERROR: { title: "Unexpected application failure", guidance: "Capture the page URL, time and any Next.js digest or API request ID. Inspect application logs." },
  REQUEST_ABORTED: { title: "Request interrupted", guidance: "The request was cancelled or timed out. Check current business state before retrying." },
  INVALID_CREDENTIALS: { title: "Sign-in rejected", guidance: "Check credentials or use password recovery. Never ask the user to send a password." },
  EMAIL_NOT_VERIFIED: { title: "Email verification required", guidance: "Request a new verification email; inspect email work items/delivery if it does not arrive." },
  TWO_FACTOR_REQUIRED: { title: "Additional authentication required", guidance: "Complete the configured second factor. Check the admin TOTP policy." },
  ACCOUNT_BANNED: { title: "Account restricted", guidance: "An authorized administrator must inspect the account restriction and audit trail." },
  INVALID_TOKEN: { title: "Invalid or expired authentication link", guidance: "Request a new verification or password-reset link. Never share the link or token with support." },
  PASSWORD_COMPROMISED: { title: "Password found in a known breach", guidance: "Choose a different, unique password. Never send a password to support." },
  USER_ALREADY_EXISTS: { title: "Account already exists", guidance: "Use sign-in or password recovery instead of creating the account again." },
  INVALID_REFRESH_TOKEN: { title: "Expired or invalid session refresh", guidance: "Sign in again. Check session expiry and cookie settings if it repeats." },
  REFRESH_TOKEN_REUSED: { title: "Session refresh token reused", guidance: "Sign in again and inspect session-security events. Do not keep reusing the rejected token." },
  PAYMENT_REQUIRED: { title: "Billing entitlement required", guidance: "Check the account's active offer, balance and capabilities before retrying." },
  CREDIT_CONFIRMATION_REQUIRED: { title: "Credit spending confirmation required", guidance: "Confirm the displayed credit cost before running the action. This is an approval step, not a service outage." },
  CREDIT_OPERATION_REFUSED: { title: "Credit operation refused", guidance: "Check the account balance, capability and current operation state. Do not bypass the credit guard or repeat a charged action without checking its outcome." },
  IDEMPOTENCY_KEY_REQUIRED: { title: "Missing idempotency key", guidance: "The caller must provide the required idempotency key for this operation." },
  WEBHOOK_SIGNATURE_MISSING: { title: "Missing webhook signature", guidance: "Check provider webhook configuration. Do not disable signature verification." },
  WEBHOOK_SIGNATURE_INVALID: { title: "Invalid webhook signature", guidance: "Check the signing secret, endpoint and unmodified raw request body." },
  WEBHOOK_TIMESTAMP_OUT_OF_WINDOW: { title: "Webhook timestamp rejected", guidance: "Check clock synchronization and provider replay timing." },
  WEBHOOK_USER_MISMATCH: { title: "Webhook identity mismatch", guidance: "Inspect provider/customer mapping and audit records before replaying." },
};

export const errorCodeAliases: Record<string, ErrorCode> = {
  INVALID_EMAIL_OR_PASSWORD: "INVALID_CREDENTIALS",
  TOO_MANY_REQUESTS: "RATE_LIMITED",
  BANNED_USER: "ACCOUNT_BANNED",
  WEB_LOGIN_FORBIDDEN: "FORBIDDEN",
  ADMIN_ACCESS_REQUIRED: "FORBIDDEN",
  VALIDATION_ERROR: "VALIDATION_FAILED",
};

export function resolveErrorCode(value: unknown, fallback: ErrorCode = "OPERATION_FAILED"): ErrorCode {
  if (typeof value !== "string") return fallback;
  if (Object.hasOwn(errorCodeReference, value)) return value as ErrorCode;
  return Object.hasOwn(errorCodeAliases, value) ? errorCodeAliases[value] : fallback;
}

export function errorCodeForStatus(status: number): ErrorCode {
  const codes: Record<number, ErrorCode> = {
    400: "BAD_REQUEST", 401: "UNAUTHORIZED", 402: "PAYMENT_REQUIRED", 403: "FORBIDDEN",
    404: "NOT_FOUND", 409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE", 422: "VALIDATION_FAILED",
    429: "RATE_LIMITED", 502: "BAD_GATEWAY", 503: "SERVICE_UNAVAILABLE",
  };
  return codes[status] ?? (status >= 500 ? "INTERNAL_SERVER_ERROR" : "OPERATION_FAILED");
}
