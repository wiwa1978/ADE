import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { errorCode, errorCodeReference, errorCodeAliases, resolveErrorCode } from "@platform/contracts/wire";
import { errorContent, formatErrorMessage, getAuthErrorMessage, getErrorCode } from "../src/errors";
import { createTranslator } from "next-intl";

describe("support error presentation", () => {
  it("shows friendly translated sign-in errors without technical codes or raw server details", () => {
    const messages: Record<string, string> = {
      INVALID_EMAIL_OR_PASSWORD: "Invalid email or password.",
      NETWORK_ERROR: "Unable to reach the server. Please try again in a moment.",
      EMAIL_NOT_VERIFIED: "Please verify your email address.",
      default: "An error occurred. Please try again.",
    };
    const translate = createTranslator({ locale: "en", messages });
    for (const code of ["INVALID_CREDENTIALS", "INVALID_EMAIL_OR_PASSWORD"]) {
      expect(getAuthErrorMessage({ code, message: "Invalid email or password. [INVALID_CREDENTIALS]" }, translate))
        .toBe("Invalid email or password.");
    }
    expect(getAuthErrorMessage(new TypeError("Failed to fetch"), translate))
      .toBe("Unable to reach the server. Please try again in a moment.");
    expect(getAuthErrorMessage({ code: "EMAIL_NOT_VERIFIED" }, translate)).toBe("Please verify your email address.");
    expect(getAuthErrorMessage({ code: "UNKNOWN_AUTH_ERROR", message: "Internal database failure" }, translate))
      .toBe("An error occurred. Please try again.");
    expect(getAuthErrorMessage(new Error("Internal database failure"), translate)).toBe("An error occurred. Please try again.");
  });

  it("documents every published code and alias without inventing a cause for unknown errors", () => {
    expect(Object.keys(errorCodeReference).sort()).toEqual(Object.values(errorCode).sort());
    for (const code of Object.values(errorCodeAliases)) expect(errorCodeReference[code].guidance).toBeTruthy();
    expect(resolveErrorCode("NOT_A_KNOWN_PROVIDER_CODE")).toBe("OPERATION_FAILED");
    expect(resolveErrorCode("__proto__")).toBe("OPERATION_FAILED");
  });
  it("classifies network, cancellation and auth failures", () => {
    expect(getErrorCode(new TypeError("Failed to fetch"))).toBe("NETWORK_ERROR");
    expect(getErrorCode(new DOMException("Cancelled", "AbortError"))).toBe("REQUEST_ABORTED");
    expect(getErrorCode({ code: "INVALID_EMAIL_OR_PASSWORD" })).toBe("INVALID_CREDENTIALS");
    expect(getErrorCode({ errorCode: "FORBIDDEN" })).toBe("FORBIDDEN");
  });
  it("adds one bracketed code and preserves localized messages and diagnostic references", () => {
    expect(formatErrorMessage("Kan de server niet bereiken.", new TypeError("Failed to fetch")))
      .toBe("Kan de server niet bereiken. [NETWORK_ERROR]");
    expect(formatErrorMessage("Denied [FORBIDDEN]")).toBe("Denied [FORBIDDEN]");
    expect(formatErrorMessage("Failure [API-1234-abcd]")).toBe("Failure [API-1234-abcd]");
    expect(formatErrorMessage("Unknown")).toBe("Unknown [OPERATION_FAILED]");
    expect(formatErrorMessage("Private value [REDACTED]")).toBe("Private value [REDACTED] [OPERATION_FAILED]");
    expect(formatErrorMessage("Failure [API-request-id]")).toBe("Failure [API-request-id]");
  });
  it("codes rich inline content without duplicating an existing nested code", () => {
    const render = (value: ReturnType<typeof errorContent>) => renderToStaticMarkup(createElement("div", null, value));
    expect(render(errorContent(createElement("p", null, "Failed")))).toContain("[OPERATION_FAILED]");
    const html = render(errorContent(createElement("p", null, "Denied [FORBIDDEN]")));
    expect(html).toContain("[FORBIDDEN]");
    expect(html).not.toContain("OPERATION_FAILED");
  });
});
