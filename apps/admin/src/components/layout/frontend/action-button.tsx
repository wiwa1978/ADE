"use client";

import { createAuthActionButtons } from "@platform/frontend-shared/auth-action-buttons";

import { Button } from "@/components/ui/button";

export type { ActionButtonProps } from "@platform/frontend-shared/auth-action-buttons";

export const { ActionButton, BetterAuthActionButton } = createAuthActionButtons({ Button });
