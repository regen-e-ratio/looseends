"use client";

import { useEffect } from "react";
import { reportError } from "./telemetry";
import { Button, LinkButton } from "./ui";

/** What people see when a page fails. The error is reported (once) so it shows up in the back office. */
export function ErrorView({ error, retry, kind }: { error: unknown; retry?: () => void; kind: "boundary" | "global-boundary" }) {
  useEffect(() => reportError(error, kind), [error, kind]);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <div className="flex flex-1 flex-col items-center px-4 py-16 text-center">
      <h1 className="text-xl font-semibold text-stone-900">Something went wrong</h1>
      <p className="mt-2 max-w-md text-sm text-stone-600">
        Sorry about that. We&apos;ve been told about it automatically. Your information is safe; nothing was lost.
      </p>
      <div className="mt-6 flex gap-3">
        {retry && <Button onClick={() => retry()}>Try again</Button>}
        <LinkButton href="/" variant="secondary">
          Go to the home page
        </LinkButton>
      </div>
      {digest && <p className="mt-6 font-mono text-xs text-stone-400">Reference: {digest}</p>}
    </div>
  );
}
