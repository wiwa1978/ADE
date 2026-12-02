"use client";

import { createSettingsCards } from "@platform/frontend-shared/settings";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { FormMessage as ValidationMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { useRouter } from "@/i18n/navigation";
import { getCountries, getMyApplicationConfig } from "@/lib/api/me";
import {
  changeEmail,
  changePassword,
  deleteUser,
  getSession,
  linkSocial,
  listAccounts,
  listSessions,
  passkey,
  revokeSession,
  revokeSessions,
  twoFactor,
  unlinkAccount,
  updateUser,
  useHydratedSession,
} from "@/lib/auth-client";
import {
  SUPPORTED_OAUTH_PROVIDER_DETAILS,
  SUPPORTED_OAUTH_PROVIDERS,
} from "@/lib/auth-providers";
import { notify } from "@/lib/notifications";
import { adminQueryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";

export const {
  ActiveSessionsCard,
  AppearanceCard,
  ChangePasswordCard,
  DeleteAccountCard,
  EmailChangeCard,
  LinkedAccountsCard,
  PasskeysCard,
  ProfileCard,
  DateTimeCard,
  TwoFactorCard,
} = createSettingsCards({
  ui: {
    Alert,
    AlertDescription,
    AlertTitle,
    Avatar,
    AvatarFallback,
    AvatarImage,
    Badge,
    Button,
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
    Input,
    Label,
    PasswordInput,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Separator,
    ValidationMessage,
  },
  auth: {
    useSession: useHydratedSession,
    getSession,
    updateUser,
    changeEmail,
    changePassword,
    deleteUser,
    listSessions,
    revokeSession,
    revokeSessions,
    listAccounts,
    linkSocial,
    unlinkAccount,
    passkey,
    twoFactor: {
      ...twoFactor,
      enable: async (values: { password: string }) => {
        const result = await twoFactor.enable({ ...values, method: "totp" });
        const data = result.data && "totpURI" in result.data ? result.data : null;
        return { data, error: result.error };
      },
    },
  },
  cn,
  useRouter,
  getCountries,
  getApplicationConfig: getMyApplicationConfig,
  queryKeys: {
    applicationConfig: adminQueryKeys.applicationConfig,
    countries: adminQueryKeys.countries,
  },
  oauthProviders: SUPPORTED_OAUTH_PROVIDERS,
  oauthProviderDetails: SUPPORTED_OAUTH_PROVIDER_DETAILS,
  // Admin raises an in-app notification on profile changes; web does not.
  onProfileUpdated: notify.profileUpdated,
});
