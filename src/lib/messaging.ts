import "server-only";
import { serviceUrl } from "./config";
import { whatsappCodeMessage } from "./identity-rules";

/**
 * Messages to phones, through WhatsApp's Cloud API (Meta). Only one-time sign-in codes are sent, with an approved
 * "authentication" template (see SETUP.md → "Sign-in by phone"). Without WhatsApp settings, codes are printed to
 * the server log in development, and phone sign-in is switched off in production.
 */
export type MessagingProvider = "whatsapp" | "console" | "off";

function settings() {
  return {
    token: process.env.WHATSAPP_TOKEN ?? "",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    template: process.env.WHATSAPP_CODE_TEMPLATE || "login_code",
    language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en",
    apiVersion: process.env.WHATSAPP_API_VERSION || "v23.0",
  };
}

export function messagingProvider(): MessagingProvider {
  const s = settings();
  if (s.token && s.phoneNumberId) return "whatsapp";
  return process.env.VERCEL_ENV === "production" ? "off" : "console";
}

/** Whether people can add a phone and sign in with it. */
export function phoneSignInAvailable(): boolean {
  return messagingProvider() !== "off";
}

/** Sends a one-time code to a phone. Throws when it couldn't be sent. */
export async function sendPhoneCode(phone: string, code: string): Promise<void> {
  const provider = messagingProvider();
  if (provider === "off") throw new Error("Phone sign-in is not set up (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID).");
  if (provider === "console") {
    console.log(`\n💬 [dev whatsapp] to=${phone} code=${code}\n`);
    return;
  }
  const s = settings();
  const res = await fetch(`${serviceUrl("WHATSAPP", "https://graph.facebook.com")}/${s.apiVersion}/${encodeURIComponent(s.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(whatsappCodeMessage({ phone, code, template: s.template, language: s.language })),
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new Error(`WhatsApp error ${res.status}: ${body?.error?.code ?? ""} ${body?.error?.message ?? ""}`.trim());
  }
}
