"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "./toast";

type ButtonComponent = React.ComponentType<
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
    size?: "default" | "sm" | "lg" | "icon";
  }
>;

export interface ActionButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onError"> {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
  /** Async action that returns success/error state */
  action: () => Promise<{ error: boolean; message?: string }>;
  /** Text to show while loading (optional, shows spinner with children by default) */
  loadingText?: string;
  /** Called on success with the message */
  onSuccess?: (message?: string) => void;
  /** Called on error with the message */
  onError?: (message?: string) => void;
  /** Whether to show toast messages (default: true) */
  showToast?: boolean;
}

export type BetterAuthActionButtonProps = Omit<ActionButtonProps, "action"> & {
  action: () => Promise<{ error: null | { message?: string } }>;
  successMessage?: string;
};

/**
 * Builds the pending-state action buttons on top of one app's `Button`. Both Next apps ship the
 * same behaviour and differ only in which shadcn `Button` they own.
 */
export function createAuthActionButtons(options: { Button: ButtonComponent }) {
  const { Button } = options;

  function ActionButton({
    action,
    loadingText,
    onSuccess,
    onError,
    showToast = true,
    children,
    disabled,
    ...props
  }: ActionButtonProps) {
    const [isPending, setIsPending] = React.useState(false);

    const handleClick = async () => {
      setIsPending(true);
      try {
        const result = await action();
        if (result.error) {
          if (showToast && result.message) {
            toast.error(result.message);
          }
          onError?.(result.message);
        } else {
          if (showToast && result.message) {
            toast.success(result.message);
          }
          onSuccess?.(result.message);
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : "An error occurred";
        if (showToast) {
          toast.error(message);
        }
        onError?.(message);
      } finally {
        setIsPending(false);
      }
    };

    return (
      <Button {...props} disabled={disabled || isPending} onClick={handleClick}>
        {isPending ? (
          <>
            <Loader2 className="animate-spin" />
            {loadingText ?? children}
          </>
        ) : (
          children
        )}
      </Button>
    );
  }

  function BetterAuthActionButton({
    action,
    successMessage,
    ...props
  }: BetterAuthActionButtonProps) {
    return (
      <ActionButton
        {...props}
        action={async () => {
          const res = await action();

          if (res.error) {
            return { error: true, message: res.error.message || "Action failed" };
          } else {
            return { error: false, message: successMessage };
          }
        }}
      />
    );
  }

  return { ActionButton, BetterAuthActionButton };
}
