import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
describe("ADE branding", () => {
  it.each(["en", "nl", "fr"])("uses ADE metadata in %s", locale => {
    const messages = JSON.parse(readFileSync(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
    expect(messages.metadata.title).toBe("ADE");
    expect(messages).not.toHaveProperty("notes");
  });
});
