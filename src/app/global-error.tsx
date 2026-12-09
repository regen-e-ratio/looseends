"use client"; // Error boundaries must be Client Components

import "./globals.css";
import { ErrorView } from "@/components/error-view";

/** Replaces the root layout when it fails itself. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en" className="h-full">
      <body className="flex min-h-full flex-col">
        <title>Something went wrong</title>
        <ErrorView error={error} retry={retry} kind="global-boundary" />
      </body>
    </html>
  );
}
