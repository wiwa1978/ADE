export class CapabilityDomainError extends Error {
  constructor(
    message: string,
    readonly kind: "conflict" | "rejected",
  ) {
    super(message);
    this.name = "CapabilityDomainError";
  }
}
