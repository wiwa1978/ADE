export const authConfig = {
  allowChangeEmail: true,
  allowDeleteUser: true,
  allowAccountLinking: true,
  allowDifferentEmailsOnLink: false,
  requireEmailVerification: true,
  sendVerificationEmailOnSignup: true,
  autoSignInAfterVerification: true,
  verificationTokenExpiresInHours: 24,
  passwordResetTokenExpiresInHours: 1,
  sendPasswordResetConfirmationEmail: true,
  sessionExpiresIn: 60 * 60 * 24 * 7,
  sessionUpdateAge: 60 * 60 * 24,
  sessionFreshAge: 60 * 60 * 24,
  enableTwoFactor: true,
  twoFactorIssuer: "SingleTenant Hono",
  allowBackupCodeRegeneration: true,
  enablePasskeys: true,
  enableMagicLink: false,
  magicLinkOnly: false,
  magicLinkTokenExpiresInMinutes: 5,
  enableSocialAuth: true,
  enableHaveIBeenPwned: true,
  adminPaginationLimit: 10,
  notificationsDropdownLimit: 5,
  notificationsPollingInterval: 30000,
  deleteAccountCountdownSeconds: 10,
  rememberMeEnabled: true,
  confirmPasswordEnabled: true,
  passwordValidation: {
    minLength: 8,
    maxLength: 128,
    regex: undefined as RegExp | undefined,
  },
} as const;

export type AuthConfig = typeof authConfig;
export type PasswordValidation = typeof authConfig.passwordValidation;

export function getAuthCookiePrefix(apiUrl: string | undefined, realm: "public" | "admin" = "public") {
  const prefix = realm === "admin" ? "better-auth-admin" : "better-auth";
  if (!apiUrl) return prefix;

  const hostname = new URL(apiUrl).hostname;
  // Preserve the existing localhost convention; deployed apps share a parent domain.
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return prefix;

  return `${prefix}-${hostname.replace(/[^a-z0-9.-]/gi, "-")}`;
}
