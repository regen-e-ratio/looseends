"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser, normalizeEmail, requireUser } from "@/lib/auth";
import {
  confirmEmailVerification,
  confirmPhoneVerification,
  makePrimary,
  removeIdentity,
  startEmailVerification,
  startPhoneVerification,
} from "@/lib/identities";
import { maskPhone, normalizeCode, normalizePhone } from "@/lib/identity-rules";
import { phoneSignInAvailable } from "@/lib/messaging";
import { RateLimited } from "@/lib/rate-limit";
import { log } from "@/lib/log";

export type IdentityState = { error?: string; message?: string; phone?: string; masked?: string };

export async function addEmailAction(_prev: IdentityState, formData: FormData): Promise<IdentityState> {
  const user = await requireUser();
  const parsed = z.email().safeParse(normalizeEmail(String(formData.get("email") ?? "")));
  if (!parsed.success) return { error: "Please enter a valid email address." };
  try {
    const result = await startEmailVerification(user, parsed.data);
    if (result.error) return { error: result.error };
  } catch (err) {
    if (err instanceof RateLimited) return { error: err.message };
    log({ level: "warn", source: "email", name: "identity.verification_failed", error: err, userId: user.id });
    return { error: "We couldn't send the email right now. Please try again in a moment." };
  }
  return { message: `We sent a confirmation link to ${parsed.data}. Open it on this device while you're signed in. It expires in 24 hours.` };
}

export async function addPhoneAction(_prev: IdentityState, formData: FormData): Promise<IdentityState> {
  const user = await requireUser();
  if (!phoneSignInAvailable()) return { error: "Adding a phone number isn't available yet." };
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: "Please enter the number with its country code, for example +351 912 345 678." };
  const result = await startPhoneVerification(user, phone);
  if (result.error) return { error: result.error };
  return { phone, masked: maskPhone(phone) };
}

export async function confirmPhoneAction(_prev: IdentityState, formData: FormData): Promise<IdentityState> {
  const user = await requireUser();
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: "Please start again." };
  const state = { phone, masked: maskPhone(phone) };
  const code = normalizeCode(String(formData.get("code") ?? ""));
  if (!code) return { ...state, error: "Enter the 6-digit code from WhatsApp." };
  const result = await confirmPhoneVerification(user, phone, code);
  if (result.error) return { ...state, error: result.error };
  revalidatePath("/settings");
  return { message: `${maskPhone(phone)} was added. You can now sign in with a code sent to it on WhatsApp.` };
}

export async function removeIdentityAction(_prev: IdentityState, formData: FormData): Promise<IdentityState> {
  const user = await requireUser();
  const result = await removeIdentity(user, String(formData.get("id") ?? ""));
  if (result.error) return { error: result.error };
  revalidatePath("/settings");
  return { message: "Removed. It can no longer be used to sign in." };
}

export async function makePrimaryAction(_prev: IdentityState, formData: FormData): Promise<IdentityState> {
  const user = await requireUser();
  const result = await makePrimary(user, String(formData.get("id") ?? ""));
  if (result.error) return { error: result.error };
  revalidatePath("/", "layout");
  return { message: "Primary address changed. Receipts and renewal reminders now go there." };
}

/** The button on the confirmation page. The address is only added to the account that is signed in and asked for it. */
export async function confirmEmailAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/auth/confirm-email?token=${token}`)}`);
  const result = await confirmEmailVerification(token, user);
  if (result !== "added") redirect(`/auth/confirm-email?error=${result}`);
  revalidatePath("/settings");
  redirect("/settings?emailAdded=1#sign-in");
}
