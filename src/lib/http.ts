import "server-only";

import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";

import { AuthError } from "@/lib/auth/context";

/**
 * Route handler plumbing.
 *
 * Two rules are enforced here rather than remembered:
 *   - No route caches. Every response is derived from a fresh session resolution, so a
 *     cached one would serve a revoked user their old permissions.
 *   - An unexpected error never reaches the client as a stack trace or a database message.
 *     Postgres error text names tables and constraints; that is a map of the schema.
 */

export function json<T>(body: T, init?: ResponseInit): NextResponse {
  const response = NextResponse.json(body, init);
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return response;
}

export function fail(status: number, code: string, message: string): NextResponse {
  return json({ error: code, message }, { status });
}

/**
 * Wrap a route handler so that auth failures, bad payloads and unexpected faults all come
 * out as clean JSON with the right status.
 */
export function route<Args extends unknown[]>(
  handler: (...args: Args) => Promise<NextResponse>,
): (...args: Args) => Promise<NextResponse> {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof AuthError) {
        return fail(error.status, error.code, error.message);
      }
      if (error instanceof ZodError) {
        return fail(400, "BAD_REQUEST", "That request was not in the expected shape.");
      }

      // Logged server-side in full; the client is told nothing that maps the schema.
      console.error("[ivb] unhandled route error", error);
      return fail(500, "INTERNAL_ERROR", "Something went wrong. Try again.");
    }
  };
}

/** Parse and validate a JSON body. A malformed body is a 400, never a 500. */
export async function readBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ZodError([]);
  }
  return schema.parse(raw);
}
