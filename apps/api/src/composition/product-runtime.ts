import { Hono } from "hono";
import { z } from "zod";
import type { PlatformApiModule } from "@platform/module-contracts";
import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { createMeteredRouteHandler } from "./metered-route";
import { OperationRefused } from "../modules/billing/metered-operations";
import { productCatalog } from "./product-definition";
import { createAdeProxyRouter } from "./ade-proxy";

const noteSchema = z.object({ text: z.string().trim().min(1).max(10_000) }).strict();
function note(body: unknown) {
  const parsed = noteSchema.safeParse(body);
  if (!parsed.success) throw new OperationRefused("Supply text between 1 and 10000 characters", 400);
  return parsed.data;
}
export function createProductRuntime(services: PlatformServices): readonly PlatformApiModule[] {
  const router = new Hono<AppEnv>()
    .get("/", c => c.json({ success: true, data: { message: "Replace this Notes feature with your product." } }))
    .post("/preview", createMeteredRouteHandler(services.meteredOperationService, "notes.preview", async (_tx, { body }) => {
      const { text } = note(body);
      return { preview: text.slice(0, 120), characters: text.length };
    }))
    .post("/export", createMeteredRouteHandler(services.meteredOperationService, "notes.export", async (_tx, { body }) => {
      const { text } = note(body);
      return { filename: "note.txt", text };
    }));
  const adeProxyRouter = createAdeProxyRouter();
  // For persistent product work use the supplied transaction; external calls need an outbox.
  return [
    {
      id: "notes",
      capabilities: productCatalog.capabilities,
      resolveCapabilities: services.capabilityService.resolveForUser,
      routes: [
        { id: "notes", mountPath: "/api/v1/notes", access: "user", router, entitlements: productCatalog.entitlements },
        { id: "ade", mountPath: "/api/ade", access: "user", router: adeProxyRouter, entitlements: productCatalog.entitlements },
      ],
    },
  ];
}
