import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const calls = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), calls) }));
import { toast } from "../src/toast";

describe("coded error toasts", () => {
  it("formats string errors and preserves options", () => {
    toast.error("Could not save", { duration: 5000 });
    expect(calls.error).toHaveBeenLastCalledWith("Could not save [OPERATION_FAILED]", { duration: 5000 });
  });
  it("preserves specific codes and success messages", () => {
    toast.error("Denied [FORBIDDEN]");
    expect(calls.error).toHaveBeenLastCalledWith("Denied [FORBIDDEN]");
    toast.success("Saved");
    expect(calls.success).toHaveBeenLastCalledWith("Saved");
  });
  it("formats lazy and rich messages without removing their content", () => {
    toast.error(() => createElement("strong", null, "Failure"));
    const message = calls.error.mock.calls.at(-1)?.[0];
    const html = renderToStaticMarkup(message());
    expect(html).toContain("<strong>Failure</strong>");
    expect(html).toContain("[OPERATION_FAILED]");
  });
});
