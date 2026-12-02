import { z } from "zod";

/**
 * The envelope itself lives in `@platform/contracts/wire` so every HTTP surface in the
 * repository - platform routes, product packages, and the frontends' type expectations -
 * shares one implementation. This module re-exports it and adds the API-only parsing
 * helpers, so route code keeps a single import.
 */
export {
  badGateway,
  badRequest,
  conflict,
  errorPayload,
  fail,
  forbidden,
  notFound,
  ok,
  serverError,
  unauthorized,
  validationError,
  type JsonContext,
} from "@platform/contracts/wire";

export function parseJsonBody<T>(schema: z.ZodSchema<T>, body: unknown) {
  return schema.safeParse(body);
}

export function parseQuery<T>(schema: z.ZodSchema<T>, query: Record<string, string | undefined>) {
  return schema.safeParse(query);
}

export function parseParams<T>(schema: z.ZodSchema<T>, params: Record<string, string>) {
  return schema.safeParse(params);
}

export function schemaFromZod(schema: z.ZodTypeAny) {
  return z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any" });
}

export function buildErrorCode(requestId: string) {
  return `API-${requestId}`;
}
