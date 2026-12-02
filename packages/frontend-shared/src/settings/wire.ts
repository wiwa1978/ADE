"use client";

import { z } from "zod";

/**
 * Better-auth's client hands back JSON it has already revived, so a timestamp arrives either as
 * the wire string or as a `Date`. Both normalise to the wire string the cards format.
 */
const wireDate = z
  .union([z.string(), z.date()])
  .transform((value) => (typeof value === "string" ? value : value.toISOString()));

export const sessionSchema = z.object({
  id: z.string(),
  token: z.string(),
  createdAt: wireDate,
  updatedAt: wireDate,
  expiresAt: wireDate,
  ipAddress: z.string().nullish(),
  userAgent: z.string().nullish(),
});

export const sessionListSchema = z.array(sessionSchema);

export type Session = z.infer<typeof sessionSchema>;

export const passkeySchema = z.object({
  id: z.string(),
  name: z.string().nullish(),
  createdAt: wireDate.nullish(),
});

export const passkeyListSchema = z.array(passkeySchema);

export type Passkey = z.infer<typeof passkeySchema>;

export const linkedAccountSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  providerId: z.string(),
});

export const linkedAccountListSchema = z.array(linkedAccountSchema);

export type LinkedAccount = z.infer<typeof linkedAccountSchema>;
