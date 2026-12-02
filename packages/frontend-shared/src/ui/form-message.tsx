import * as React from "react";
import { errorContent } from "@platform/frontend-shared/errors";
import { cn } from "../cn";

interface FormMessageProps extends React.HTMLAttributes<HTMLParagraphElement> {
  children?: React.ReactNode;
}

/** Displays an accessible inline field or form validation error. */
export function FormMessage({
  className,
  children,
  ...props
}: FormMessageProps) {
  if (!children) return null;

  return (
    <p
      className={cn("text-sm font-medium text-destructive", className)}
      role="alert"
      {...props}
    >
      {errorContent(children, "VALIDATION_FAILED")}
    </p>
  );
}
