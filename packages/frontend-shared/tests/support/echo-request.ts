import { vi, type Mock } from "vitest";

import type { ApiRequest } from "../../src/credits";

export type RequestSpy = Mock<(path: string, init?: RequestInit) => Promise<unknown>>;

/** An `ApiRequest` that is also a vitest mock, so callers keep `toHaveBeenCalledWith`. */
export type EchoRequest = ApiRequest & RequestSpy;

/**
 * `ApiRequest` resolves to a caller-chosen `T`. A concrete function can never be assignable to
 * that signature without one assertion, and `vi.fn` erases the type parameter besides - so the
 * assertion is made exactly once, here, instead of in each test. The value returned is the mock
 * itself, so callers keep `toHaveBeenCalledWith`.
 */
export function echoRequest(
  respond: (path: string, init?: RequestInit) => unknown = (path, init) => ({ path, init }),
): EchoRequest {
  const request: RequestSpy = vi.fn(async (path: string, init?: RequestInit) => respond(path, init));
  return request as EchoRequest;
}
