import { z } from "zod";

/**
 * Treats an empty or whitespace-only variable as absent.
 *
 * Deployment platforms routinely materialise unset variables as empty strings; without this an
 * empty value would fail a `min(1)` check instead of falling back to the schema's default.
 */
export const emptyToUndefined = <TSchema extends z.ZodTypeAny>(schema: TSchema) =>
  z.preprocess((value) => {
    if (typeof value === "string" && value.trim() === "") {
      return undefined;
    }

    return value;
  }, schema.optional());
