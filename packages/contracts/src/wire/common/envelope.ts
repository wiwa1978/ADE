import { errorCode, type ErrorCode } from "./error-codes";

/**
 * The canonical API error/success envelope, shared by every HTTP surface in the repository.
 *
 * `JsonContext` is deliberately structural: it names only the two things an envelope needs from
 * a request context, so this module stays free of any web-framework dependency and a Hono
 * `Context` satisfies it without adaptation.
 */
export type JsonContext = {
  get(key: "requestId"): string | undefined;
  json(body: unknown, status?: number): Response;
};

export function errorPayload(code: string, message: string, details?: unknown) {
  return {
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export function ok<T>(c: JsonContext, data: T, status = 200) {
  return c.json({ success: true, data }, status);
}

/**
 * `TCode` is generic but constrained and closed on both sides: it defaults to the platform
 * `ErrorCode` enum, and a product instantiates it with its own closed union. There is
 * deliberately no `string` escape hatch - a union that accepts any string is not a union, and
 * would silently un-do the enum on the first typo.
 */
export function fail<TCode extends string = ErrorCode>(
  c: JsonContext,
  error: string,
  status = 400,
  extra?: Record<string, unknown> & { errorCode?: TCode },
) {
  const requestId = c.get("requestId");
  const code = extra?.errorCode ?? errorCode.badRequest;
  const { errorCode: _errorCode, details, ...rest } = extra ?? {};
  const response = c.json({ ...errorPayload(code, error, details), ...rest, ...(requestId ? { requestId } : {}) }, status);

  if (requestId) {
    response.headers.set("x-request-id", requestId);
  }

  if (extra?.errorCode) {
    response.headers.set("x-error-code", extra.errorCode);
  }

  return response;
}

export function validationError(c: JsonContext, message: string) {
  return fail(c, message, 400, { errorCode: errorCode.validationFailed });
}

export function badRequest(c: JsonContext, error: string, extra?: Record<string, unknown>) {
  return fail(c, error, 400, { ...(extra ?? {}), errorCode: errorCode.badRequest });
}

export function unauthorized(c: JsonContext, error = "Unauthorized", extra?: Record<string, unknown>) {
  return fail(c, error, 401, { ...(extra ?? {}), errorCode: errorCode.unauthorized });
}

export function forbidden(c: JsonContext, error = "Forbidden", extra?: Record<string, unknown>) {
  return fail(c, error, 403, { ...(extra ?? {}), errorCode: errorCode.forbidden });
}

export function notFound(c: JsonContext, error = "Not found", extra?: Record<string, unknown>) {
  return fail(c, error, 404, { ...(extra ?? {}), errorCode: errorCode.notFound });
}

export function conflict(c: JsonContext, error = "Conflict", extra?: Record<string, unknown>) {
  return fail(c, error, 409, { ...(extra ?? {}), errorCode: errorCode.conflict });
}

export function badGateway(c: JsonContext, error = "Bad gateway", extra?: Record<string, unknown>) {
  return fail(c, error, 502, { ...(extra ?? {}), errorCode: errorCode.badGateway });
}

export function serverError(c: JsonContext, error = "Internal server error", extra?: Record<string, unknown>) {
  return fail(c, error, 500, { ...(extra ?? {}), errorCode: errorCode.internalServerError });
}
