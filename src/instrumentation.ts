import type { Instrumentation } from "next";

export function register() {
  // Stack traces through the server source maps (see next.config.ts).
  if (process.env.NEXT_RUNTIME === "nodejs") process.setSourceMapsEnabled(true);
}

/**
 * Every server error Next.js catches (pages, server components, route handlers, server actions, proxy) goes to our
 * event log with its route and request id. The digest is the same value the browser's error page shows, so a report
 * from the user's side can be matched to this one.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { record } = await import("@/lib/log");
  const { userIdFromCookieHeader } = await import("@/lib/auth");
  const header = (name: string) => {
    const v = request.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  await record({
    level: "error",
    source: "server",
    name: `request.error`,
    error: err,
    route: request.path,
    method: request.method,
    status: 500,
    requestId: header("x-vercel-id") ?? null,
    userId: await userIdFromCookieHeader(header("cookie")),
    details: { routePath: context.routePath, routeType: context.routeType, renderSource: context.renderSource },
  });
};
