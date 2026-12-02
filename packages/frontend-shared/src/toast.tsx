"use client";

import { toast as sonnerToast } from "sonner";
import { errorContent } from "./errors";

export const toast: typeof sonnerToast = Object.assign(
  (...args: Parameters<typeof sonnerToast>) => sonnerToast(...args),
  sonnerToast,
  {
    error(message: Parameters<typeof sonnerToast.error>[0], options?: Parameters<typeof sonnerToast.error>[1]) {
      const content = typeof message === "function" ? () => errorContent(message()) : errorContent(message);
      return options === undefined ? sonnerToast.error(content) : sonnerToast.error(content, options);
    },
  },
);
