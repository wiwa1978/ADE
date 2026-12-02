import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
describe("starter branding", () => {
  it.each(["en", "nl", "fr"])("uses neutral copy in %s", locale => {
    const messages = JSON.parse(readFileSync(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
    expect(messages.metadata.title).toBe("Notes");
    expect(messages).not.toHaveProperty("wattsinsight");
  });
});
