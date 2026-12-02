import { z } from "zod";

export const runtimeApplicationSettingKeys = [
  "ui.notificationsDropdownLimit",
  "ui.notificationsPollingIntervalMs",
  "ui.deleteAccountCountdownSeconds",
] as const;

export const runtimeApplicationSettingKeySchema = z.string().min(3).max(160).regex(/^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)+$/);
