"use client";

import type {
  ButtonHTMLAttributes,
  ComponentType,
  ElementType,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
} from "react";
import type { ControllerProps, FieldPath, FieldValues, FormProvider } from "react-hook-form";

import type { Country } from "@platform/contracts";
import type { DateFormat, TimeFormat } from "@platform/auth-shared";

type DivProps = HTMLAttributes<HTMLDivElement>;

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
};

type InputProps = InputHTMLAttributes<HTMLInputElement>;

/**
 * Matches the `FormField` wrapper both apps build on top of react-hook-form's `Controller`, so
 * the shared cards keep per-form field-name inference instead of collapsing to `FieldValues`.
 */
export type FormFieldComponent = <
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>(
  props: ControllerProps<TFieldValues, TName>,
) => ReactElement;

/**
 * The presentation primitives the settings cards render. Each app owns its own copy of the
 * shadcn layer (they differ: `CardTitle` is an `h3` on web and a `div` on admin), so the cards
 * take them as arguments rather than importing one app's version into the shared package.
 */
export type SettingsUi = {
  Alert: ComponentType<DivProps & { variant?: "default" | "destructive" }>;
  AlertDescription: ComponentType<DivProps>;
  AlertTitle: ComponentType<DivProps>;
  Avatar: ComponentType<{ className?: string; children?: ReactNode }>;
  AvatarFallback: ComponentType<{ className?: string; children?: ReactNode }>;
  AvatarImage: ComponentType<{ className?: string; src?: string | undefined; alt?: string }>;
  Badge: ComponentType<{
    className?: string;
    variant?: "default" | "secondary" | "destructive" | "outline";
    children?: ReactNode;
  }>;
  Button: ComponentType<ButtonProps>;
  Card: ComponentType<DivProps>;
  CardContent: ComponentType<DivProps>;
  CardDescription: ComponentType<DivProps>;
  CardFooter: ComponentType<DivProps>;
  CardHeader: ComponentType<DivProps>;
  CardTitle: ComponentType<{ className?: string; children?: ReactNode }>;
  Command: ComponentType<{ children?: ReactNode }>;
  CommandEmpty: ComponentType<{ children?: ReactNode }>;
  CommandGroup: ComponentType<{ children?: ReactNode }>;
  CommandInput: ComponentType<{ placeholder?: string }>;
  CommandItem: ComponentType<{
    value?: string;
    onSelect?: (value: string) => void;
    children?: ReactNode;
  }>;
  CommandList: ComponentType<{ children?: ReactNode }>;
  Dialog: ComponentType<{ open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }>;
  DialogContent: ComponentType<{ className?: string; children?: ReactNode }>;
  DialogDescription: ComponentType<{ className?: string; children?: ReactNode }>;
  DialogFooter: ComponentType<DivProps>;
  DialogHeader: ComponentType<DivProps>;
  DialogTitle: ComponentType<{ className?: string; children?: ReactNode }>;
  Form: typeof FormProvider;
  FormControl: ComponentType<{ children?: ReactNode }>;
  FormField: FormFieldComponent;
  FormItem: ComponentType<DivProps>;
  FormLabel: ComponentType<{ className?: string; children?: ReactNode }>;
  FormMessage: ComponentType<{ className?: string }>;
  Input: ComponentType<InputProps>;
  Label: ComponentType<{ htmlFor?: string; className?: string; children?: ReactNode }>;
  PasswordInput: ComponentType<InputProps & { enableToggle?: boolean }>;
  Popover: ComponentType<{ open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }>;
  PopoverContent: ComponentType<{
    className?: string;
    align?: "start" | "center" | "end";
    children?: ReactNode;
  }>;
  PopoverTrigger: ComponentType<{ asChild?: boolean; children?: ReactNode }>;
  Separator: ComponentType<{ className?: string }>;
  ValidationMessage: ComponentType<{ id?: string; children?: ReactNode }>;
};

/** Better-auth surfaces failures as an object carrying an optional message. */
export type AuthError = { message?: string } | null | undefined;

export type AuthCallResult = { error: AuthError };

export type SettingsSessionUser = {
  id: string;
  name?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  image?: string | null;
  phone?: string | null;
  street?: string | null;
  number?: string | null;
  zipcode?: string | null;
  town?: string | null;
  countryId?: string | null;
  twoFactorEnabled?: boolean | null;
  dateFormat?: DateFormat | null;
  timeFormat?: TimeFormat | null;
};

/**
 * Better-auth actions the settings cards drive. Payload shapes are narrowed to what the cards
 * actually send, so each app's fully-typed client stays assignable to them.
 */
export type SettingsAuth = {
  useSession: () => { data?: { user?: SettingsSessionUser | null } | null; isPending: boolean };
  getSession: () => Promise<{ data?: { session?: { token: string } | null } | null }>;
  updateUser: (values: {
    name?: string;
    dateFormat?: DateFormat;
    timeFormat?: TimeFormat;
    image?: string;
    phone?: string;
    street?: string;
    number?: string;
    zipcode?: string;
    town?: string;
    countryId?: string;
  }) => Promise<AuthCallResult>;
  changeEmail: (values: { newEmail: string; callbackURL: string }) => Promise<AuthCallResult>;
  changePassword: (values: {
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions: boolean;
  }) => Promise<AuthCallResult>;
  deleteUser: (values: { callbackURL: string }) => Promise<AuthCallResult>;
  listSessions: () => Promise<{ data?: unknown; error: AuthError }>;
  revokeSession: (values: { token: string }) => Promise<AuthCallResult>;
  revokeSessions: () => Promise<AuthCallResult>;
  listAccounts: () => Promise<{ data?: unknown; error: AuthError }>;
  linkSocial: (values: { provider: string; callbackURL: string }) => Promise<unknown>;
  unlinkAccount: (values: { accountId: string }) => Promise<AuthCallResult>;
  passkey: {
    listUserPasskeys: () => Promise<{ data?: unknown; error: AuthError }>;
    addPasskey: (values: { name: string | undefined }) => Promise<AuthCallResult | undefined>;
    deletePasskey: (values: { id: string }) => Promise<AuthCallResult>;
  };
  twoFactor: {
    enable: (values: { password: string }) => Promise<{
      data?: { totpURI: string; backupCodes: string[] } | null;
      error: AuthError;
    }>;
    verifyTotp: (values: { code: string }) => Promise<AuthCallResult>;
    disable: (values: { password: string }) => Promise<AuthCallResult>;
    generateBackupCodes: (values: { password: string }) => Promise<{
      data?: { backupCodes: string[] } | null;
      error: AuthError;
    }>;
  };
};

export type CountryLocale = "en" | "fr" | "nl";

export type OAuthProviderDetails = {
  name: string;
  Icon: ElementType<{ className?: string }>;
};

/**
 * Everything the eight shared settings cards need from their host app. `createSettingsCards`
 * binds this once per app; the cards themselves close over it and stay ordinary components.
 */
export type SettingsCardsDeps<Provider extends string = string> = {
  ui: SettingsUi;
  auth: SettingsAuth;
  cn: (...classes: Array<string | false | null | undefined>) => string;
  /** The locale-aware router; the cards only ever ask it to refresh server data. */
  useRouter: () => { refresh: () => void };
  getCountries: (locale: CountryLocale) => Promise<readonly Country[]>;
  getApplicationConfig: () => Promise<{ ui: { deleteAccountCountdownSeconds: number } }>;
  queryKeys: {
    applicationConfig: readonly unknown[];
    countries: (locale: string) => readonly unknown[];
  };
  oauthProviders: readonly Provider[];
  oauthProviderDetails: Record<Provider, OAuthProviderDetails>;
  /** Optional side effect after a successful profile save (admin raises an in-app notification). */
  onProfileUpdated?: (userId: string) => void | Promise<unknown>;
};
