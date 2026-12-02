import { describe, expect, it } from "vitest";

import {
  banUserSchema,
  adminSecretOnlySchema,
  createCreditRefundSchema,
  createDiscountSchema,
  createVoucherSchema,
  createTransactionRefundSchema,
  emailChangeSchema,
  createSubscriptionRefundSchema,
  signInSchema,
  profileSchema,
} from "@platform/contracts";

const id = "11111111-1111-4111-8111-111111111111";

describe("admin form input schemas", () => {
  it.each([
    createCreditRefundSchema,
    createSubscriptionRefundSchema,
  ])("requires a secret and limits refund reasons", (schema) => {
    expect(schema.safeParse({ paymentId: id, reason: "Valid reason", secret: "secret" }).success).toBe(true);
    expect(schema.safeParse({ paymentId: id, reason: "Valid reason", secret: " " }).success).toBe(false);
    expect(schema.safeParse({ paymentId: id, reason: "x".repeat(3_001), secret: "secret" }).success).toBe(false);
  });

  it("validates transaction refunds before submission", () => {
    expect(createTransactionRefundSchema.safeParse({ orderId: id, reason: "Valid reason", secret: "secret" }).success).toBe(true);
    expect(createTransactionRefundSchema.safeParse({ orderId: "not-an-id", reason: "Valid reason", secret: "secret" }).success).toBe(false);
  });

  it("rejects incomplete or invalid account bans", () => {
    expect(banUserSchema.safeParse({ userId: id, banReason: "Abuse", secret: "secret" }).success).toBe(true);
    expect(banUserSchema.safeParse({ userId: id, banReason: " ", secret: "secret" }).success).toBe(false);
    expect(banUserSchema.safeParse({ userId: id, banReason: "Abuse", banExpiresIn: 0, secret: "secret" }).success).toBe(false);
  });

  it("enforces profile field length boundaries", () => {
    const validProfile = {
      name: "Ada",
      image: "",
      phone: "+32 123 456",
      street: "Main Street",
      number: "42",
      zipcode: "1000",
      town: "Brussels",
      countryId: id,
    };
    expect(profileSchema.safeParse(validProfile).success).toBe(true);
    expect(profileSchema.safeParse({ ...validProfile, phone: "x".repeat(65) }).success).toBe(false);
    expect(profileSchema.safeParse({ ...validProfile, street: "x".repeat(256) }).success).toBe(false);
  });

  it("accepts a bounded new email without requiring an absent password field", () => {
    expect(emailChangeSchema.safeParse({ newEmail: "ada@example.com" }).success).toBe(true);
    expect(emailChangeSchema.safeParse({ newEmail: `${"x".repeat(310)}@example.com` }).success).toBe(false);
  });

  it("enforces shared login email and password boundaries", () => {
    expect(signInSchema.safeParse({ email: "ada@example.com", password: "correct horse" }).success).toBe(true);
    expect(signInSchema.safeParse({ email: "ada@example.com", password: "x".repeat(129) }).success).toBe(false);
    expect(signInSchema.safeParse({ email: `${"x".repeat(310)}@example.com`, password: "correct horse" }).success).toBe(false);
  });


  it("rejects inverted discount dates and excessive usage limits", () => {
    const discount = {
      code: "DSCT-ABC-1234",
      type: "percentage" as const,
      value: 10,
      startDate: new Date("2026-08-13T00:00:00.000Z"),
      endDate: new Date("2026-08-14T00:00:00.000Z"),
      maxUses: 100,
    };
    expect(createDiscountSchema.safeParse(discount).success).toBe(true);
    expect(createDiscountSchema.safeParse({ ...discount, endDate: new Date("2026-08-12T00:00:00.000Z") }).success).toBe(false);
    expect(createDiscountSchema.safeParse({ ...discount, maxUses: 100_001 }).success).toBe(false);
  });

  it("rejects expired vouchers at the shared contract boundary", () => {
    const voucher = {
      code: "WELCOME-2026",
      creditAmount: 100,
      maxRedemptions: 10,
      assignmentScope: "all" as const,
      userIds: [],
    };
    expect(createVoucherSchema.safeParse({ ...voucher, expiresAt: new Date("2099-01-01T23:59:59.999Z") }).success).toBe(true);
    expect(createVoucherSchema.safeParse({ ...voucher, expiresAt: new Date("2000-01-01T00:00:00.000Z") }).success).toBe(false);
  });
  it("requires admin secrets for privileged actions", () => {
    expect(adminSecretOnlySchema.safeParse({ secret: "secret" }).success).toBe(true);
    expect(adminSecretOnlySchema.safeParse({ secret: " " }).success).toBe(false);
  });

});
