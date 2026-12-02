import * as React from "react";
import { errorCodeAliases, errorCodeForStatus, errorCodeReference, resolveErrorCode, type ErrorCode } from "@platform/contracts/wire";

function hasErrorCode(message: string): boolean {
  return [...message.matchAll(/\[([A-Z][A-Z0-9_]*|API-[a-zA-Z0-9_-]+)\]/g)]
    .some(([, code]) => code.startsWith("API-")
      || Object.hasOwn(errorCodeReference, code) || Object.hasOwn(errorCodeAliases, code));
}

export function getErrorCode(error: unknown, fallback: ErrorCode = "OPERATION_FAILED"): ErrorCode {
  if (typeof error === "string") return resolveErrorCode(error, fallback);
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return "NETWORK_ERROR";
  if (error instanceof Error && error.name === "AbortError") return "REQUEST_ABORTED";
  if (error && typeof error === "object") {
    if ("name" in error && error.name === "AbortError") return "REQUEST_ABORTED";
    if ("name" in error && error.name === "TypeError" && "message" in error
      && typeof error.message === "string" && /fetch|network|load failed/i.test(error.message)) return "NETWORK_ERROR";
    if ("errorCode" in error) return resolveErrorCode(error.errorCode,
      "status" in error && typeof error.status === "number" ? errorCodeForStatus(error.status) : fallback);
    if ("code" in error) return resolveErrorCode(error.code, fallback);
  }
  return fallback;
}

export function getAuthErrorMessage(error: unknown, translate: {
  (key: string): string;
  has(key: string): boolean;
}): string {
  const code = getErrorCode(error);
  const translationKey = code === "INVALID_CREDENTIALS" ? "INVALID_EMAIL_OR_PASSWORD" : code;
  if (translate.has(translationKey)) return translate(translationKey);
  if (error && typeof error === "object" && "code" in error
    && typeof error.code === "string" && translate.has(error.code)) {
    return translate(error.code);
  }
  return translate("default");
}

export function formatErrorMessage(message: string, error?: unknown, fallback: ErrorCode = "OPERATION_FAILED"): string {
  if (hasErrorCode(message)) return message;
  return `${message} [${getErrorCode(error, fallback)}]`;
}

function contentText(value: React.ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(contentText).join(" ");
  if (React.isValidElement<{ children?: React.ReactNode }>(value)) return contentText(value.props.children);
  return "";
}

export function errorContent(content: React.ReactNode, fallback: ErrorCode = "OPERATION_FAILED"): React.ReactNode {
  if (hasErrorCode(contentText(content))) return content;
  if (typeof content === "string") return formatErrorMessage(content, fallback);
  return <>{content} <span className="font-mono text-xs">[{fallback}]</span></>;
}
