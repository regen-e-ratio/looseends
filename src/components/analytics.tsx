"use client";

import { Analytics as VercelAnalytics, type BeforeSendEvent } from "@vercel/analytics/next";

import { redactUrl } from "@/lib/redact";

export { redactUrl };

function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  return { ...event, url: redactUrl(event.url) };
}

/** Vercel Web Analytics: cookieless page views. Only sends data on Vercel deployments. */
export function Analytics() {
  return <VercelAnalytics beforeSend={beforeSend} />;
}
