import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";

export function createAzureBlobServiceClient(options: {
  accountUrl?: string;
  connectionString?: string;
  managedIdentityClientId?: string;
}): BlobServiceClient {
  if (options.accountUrl) {
    const credential = options.managedIdentityClientId
      ? new ManagedIdentityCredential({ clientId: options.managedIdentityClientId })
      : new DefaultAzureCredential();
    return new BlobServiceClient(options.accountUrl, credential);
  }
  if (options.connectionString) {
    return BlobServiceClient.fromConnectionString(options.connectionString, {
      retryOptions: {
        maxTries: options.connectionString === "UseDevelopmentStorage=true" ? 1 : undefined,
      },
    });
  }
  throw new Error("Azure Blob storage requires AZURE_STORAGE_ACCOUNT_URL or a development connection string");
}
