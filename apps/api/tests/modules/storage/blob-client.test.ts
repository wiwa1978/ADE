import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  defaultCredential: vi.fn(function DefaultCredential() {}),
  managedCredential: vi.fn(function ManagedCredential() {}),
  blobConstructor: vi.fn(),
  fromConnectionString: vi.fn(),
  service: { kind: "blob-service" },
}));

vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: mocks.defaultCredential,
  ManagedIdentityCredential: mocks.managedCredential,
}));

vi.mock("@azure/storage-blob", () => ({
  BlobServiceClient: class BlobServiceClient {
    static fromConnectionString = mocks.fromConnectionString;

    constructor(accountUrl: string, credential: unknown) {
      mocks.blobConstructor(accountUrl, credential);
      return mocks.service as never;
    }
  },
}));

import { createAzureBlobServiceClient } from "../../../src/modules/storage/blob-client";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fromConnectionString.mockReturnValue(mocks.service);
});

describe("Azure Blob service client", () => {
  it("uses the selected user-assigned identity for an account URL", () => {
    const client = createAzureBlobServiceClient({
      accountUrl: "https://storage.example.test/",
      managedIdentityClientId: "11111111-1111-4111-8111-111111111111",
    });

    expect(client).toBe(mocks.service);
    expect(mocks.managedCredential).toHaveBeenCalledWith({ clientId: "11111111-1111-4111-8111-111111111111" });
    expect(mocks.defaultCredential).not.toHaveBeenCalled();
    expect(mocks.blobConstructor).toHaveBeenCalledWith("https://storage.example.test/", expect.anything());
  });

  it("retains connection-string support for local Azurite", () => {
    const client = createAzureBlobServiceClient({ connectionString: "UseDevelopmentStorage=true" });

    expect(client).toBe(mocks.service);
    expect(mocks.fromConnectionString).toHaveBeenCalledWith("UseDevelopmentStorage=true", {
      retryOptions: { maxTries: 1 },
    });
    expect(mocks.defaultCredential).not.toHaveBeenCalled();
    expect(mocks.managedCredential).not.toHaveBeenCalled();
  });
});
