import { createServer, type Server } from "node:http";
import { S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createS3PrivacyExportStorage } from "../../../src/modules/privacy/s3-storage";

describe("S3-compatible privacy export storage", () => {
  const objects = new Map<string, string>();
  let server: Server;
  let client: S3Client;

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      const path = request.url?.split("?")[0] ?? "";
      if (request.method === "PUT") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        objects.set(path, Buffer.concat(chunks).toString("utf8"));
        response.writeHead(200).end();
      } else if (request.method === "GET") {
        const object = objects.get(path);
        if (path === "/missing-bucket/export.json") {
          response.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchBucket</Code></Error>");
        } else if (object === undefined) {
          response.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
        } else {
          response.writeHead(200, { "content-type": "application/json" }).end(object);
        }
      } else if (request.method === "DELETE") {
        objects.delete(path);
        response.writeHead(204).end();
      } else {
        response.writeHead(500).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test S3 server did not start");
    client = new S3Client({
      endpoint: `http://127.0.0.1:${address.port}`,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
  });

  afterAll(async () => {
    client.destroy();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  it("writes, reads and deletes UTF-8 exports through an S3-compatible endpoint", async () => {
    const storage = createS3PrivacyExportStorage({ client, bucket: "privacy-exports" });
    const key = "exports/example.json";
    const contents = JSON.stringify({ name: "Renée" });
    await storage.put(key, contents);
    await expect(storage.get(key)).resolves.toBe(contents);
    await storage.delete(key);
    await expect(storage.get(key)).resolves.toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it("does not mistake a missing bucket for a missing export", async () => {
    const storage = createS3PrivacyExportStorage({ client, bucket: "missing-bucket" });
    await expect(storage.get("export.json")).rejects.toMatchObject({ name: "NoSuchBucket" });
  });
});
