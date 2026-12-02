import { timingSafeEqual } from "node:crypto";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function safeCompare(input: string, secret: string): boolean {
  const inputBuffer = Buffer.from(input);
  const secretBuffer = Buffer.from(secret);

  if (inputBuffer.length !== secretBuffer.length) {
    return false;
  }

  try {
    return timingSafeEqual(inputBuffer, secretBuffer);
  } catch {
    return false;
  }
}

export function normalizeLimit(limit: number, max = 100, fallback = 20): number {
  if (!Number.isFinite(limit)) {
    return Math.min(fallback, max);
  }

  return Math.min(Math.max(Math.trunc(limit), 1), max);
}

export function normalizeOffset(offset: number): number {
  if (!Number.isFinite(offset)) {
    return 0;
  }

  return Math.max(Math.trunc(offset), 0);
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function isoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
