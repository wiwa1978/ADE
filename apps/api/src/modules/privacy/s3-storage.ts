import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrivacyExportStorage } from "./storage";

export function createS3PrivacyExportStorage(options: {
  client: S3Client;
  bucket: string;
}): PrivacyExportStorage {
  return {
    async put(key, contents) {
      await options.client.send(new PutObjectCommand({
        Bucket: options.bucket,
        Key: key,
        Body: contents,
        ContentType: "application/json; charset=utf-8",
      }));
    },
    async get(key) {
      try {
        const result = await options.client.send(new GetObjectCommand({ Bucket: options.bucket, Key: key }));
        if (!result.Body) throw new Error("S3 returned an empty export response");
        return await result.Body.transformToString("utf-8");
      } catch (error) {
        if (error instanceof Error && (error.name === "NoSuchKey" || error.name === "NotFound")) return null;
        throw error;
      }
    },
    async delete(key) {
      await options.client.send(new DeleteObjectCommand({ Bucket: options.bucket, Key: key }));
    },
  };
}
