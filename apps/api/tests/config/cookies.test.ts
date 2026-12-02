import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ env: { NODE_ENV: "development", API_URL: "http://localhost:8890" } }));
vi.mock("../../src/env", () => ({ env: mocks.env }));

import { useSecureCookies } from "../../src/config/cookies";

describe("useSecureCookies", () => {
  beforeEach(() => {
    mocks.env.NODE_ENV = "development";
    mocks.env.API_URL = "http://localhost:8890";
  });

  it("is off for plain-http local development", () => {
    expect(useSecureCookies()).toBe(false);
  });

  it("is on for an https API outside production (staging)", () => {
    mocks.env.API_URL = "https://api.staging.example.test";
    expect(useSecureCookies()).toBe(true);
  });

  it("is always on in production", () => {
    mocks.env.NODE_ENV = "production";
    expect(useSecureCookies()).toBe(true);
  });
});
