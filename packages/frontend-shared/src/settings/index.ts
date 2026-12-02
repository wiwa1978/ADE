"use client";

import { createActiveSessionsCard } from "./active-sessions-card";
import { createAppearanceCard } from "./appearance-card";
import { createChangePasswordCard } from "./change-password-card";
import { createDeleteAccountCard } from "./delete-account-card";
import { createEmailChangeCard } from "./email-change-card";
import { createLinkedAccountsCard } from "./linked-accounts-card";
import { createPasskeysCard } from "./passkeys-card";
import { createProfileCard } from "./profile-card";
import { createDateTimeCard } from "./date-time-card";
import { createTwoFactorCard } from "./two-factor-card";
import type { SettingsCardsDeps } from "./deps";

export type {
  AuthCallResult,
  AuthError,
  CountryLocale,
  FormFieldComponent,
  OAuthProviderDetails,
  SettingsAuth,
  SettingsCardsDeps,
  SettingsSessionUser,
  SettingsUi,
} from "./deps";
export type { LinkedAccount, Passkey, Session } from "./wire";
export {
  linkedAccountListSchema,
  linkedAccountSchema,
  passkeyListSchema,
  passkeySchema,
  sessionListSchema,
  sessionSchema,
} from "./wire";

/**
 * Binds the eight account-settings cards to one app's shadcn layer, auth client and routing.
 * Both Next apps render the same cards; only this wiring differs between them.
 */
export function createSettingsCards<Provider extends string>(deps: SettingsCardsDeps<Provider>) {
  return {
    ActiveSessionsCard: createActiveSessionsCard(deps),
    AppearanceCard: createAppearanceCard(deps),
    ChangePasswordCard: createChangePasswordCard(deps),
    DeleteAccountCard: createDeleteAccountCard(deps),
    EmailChangeCard: createEmailChangeCard(deps),
    LinkedAccountsCard: createLinkedAccountsCard(deps),
    PasskeysCard: createPasskeysCard(deps),
    ProfileCard: createProfileCard(deps),
    DateTimeCard: createDateTimeCard(deps),
    TwoFactorCard: createTwoFactorCard(deps),
  };
}
