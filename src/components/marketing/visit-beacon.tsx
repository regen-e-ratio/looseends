"use client";

import { useEffect } from "react";

/**
 * Counts this landing-page view once per browser tab session (see /api/visit). Sends only the page, the design and
 * the link's utm values: nothing about the visitor.
 */
export function VisitBeacon({ audience, variant }: { audience: string; variant: string }) {
  useEffect(() => {
    try {
      const q = new URLSearchParams(location.search);
      const body = {
        audience,
        variant,
        source: q.get("utm_source") ?? undefined,
        medium: q.get("utm_medium") ?? undefined,
        campaign: q.get("utm_campaign") ?? undefined,
        content: q.get("utm_content") ?? undefined,
      };
      const key = `visit:${audience}/${variant}:${body.campaign ?? ""}:${body.content ?? ""}`;
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, "1");
      } catch {
        // storage blocked: count anyway
      }
      const json = JSON.stringify(body);
      if (!navigator.sendBeacon?.("/api/visit", new Blob([json], { type: "application/json" }))) {
        fetch("/api/visit", { method: "POST", body: json, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
      }
    } catch {
      // never break the page
    }
  }, [audience, variant]);
  return null;
}
