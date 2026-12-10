"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { log } from "@/lib/log";
import { consumeLoginToken, createLoginToken, endSession, normalizeEmail, startSession, startPage } from "@/lib/auth";
import { requestPhoneSignIn, signInWithEmail, TooManyCodes, verifyPhoneSignIn } from "@/lib/identities";
import { maskPhone, normalizeCode, normalizePhone } from "@/lib/identity-rules";
import { phoneSignInAvailable } from "@/lib/messaging";
import { appUrl } from "@/lib/config";
import { loginEmail, sendEmail } from "@/lib/email";
import { recordActivity } from "@/lib/switch";
import { isLandingSlug } from "@/marketing";
import { safeNextPath } from "@/lib/oauth";
import { LIMITS, RateLimited, allow, clientKey } from "@/lib/rate-limit";
import { DAY_SECONDS, KEYS, PERSONAL } from "@/lib/budget-rules";

export type LoginState = { error?: string; sentTo?: string };

export async function requestLoginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = z.email().safeParse(normalizeEmail(String(formData.get("email") ?? "")));
  if (!parsed.success) return { error: "Please enter a valid email address." };
  const email = parsed.data;

  // Every request sends a real email: limit per address, per client and site-wide (the daily sign-in budget, checked
  // when sending), otherwise anyone could script sign-ups to many addresses and exhaust our sending quota.
  const ip = await clientKey();
  const busy = "Too many sign-in requests right now. Please wait a little and try again.";
  if (ip && !(await allow(`login:ip:${ip}`, LIMITS.loginPerIp.limit, LIMITS.loginPerIp.window))) return { error: busy };
  if (ip && !(await allow(KEYS.signinIpDay(ip), PERSONAL.signinPerIp, DAY_SECONDS))) return { error: "Too many sign-in requests from your network today. Please try again tomorrow." };
  if (!(await allow(KEYS.signinAddress(email), PERSONAL.signinPerAddress, DAY_SECONDS))) {
    return { error: "We've sent this address a lot of sign-in emails today. Please use the latest one, or try again tomorrow." };
  }

  // e.g. back to the consent page when an app (Claude) asked for back-office access.
  const token = await createLoginToken(email, attributionFrom(formData), safeNextPath(formData.get("next")));
  if (!token) return { error: "Too many sign-in emails were requested. Please wait 15 minutes and try again." };

  try {
    await sendEmail(loginEmail(email, `${appUrl()}/auth/verify?token=${encodeURIComponent(token)}`));
  } catch (err) {
    if (err instanceof RateLimited) return { error: err.message };
    console.error("login email failed", err);
    return { error: "We couldn't send the email right now. Please try again in a moment." };
  }
  return { sentTo: email };
}

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

/** Landing page + ad parameters forwarded by the login form; validated so only known values are stored. */
function attributionFrom(formData: FormData) {
  const from = formData.get("from");
  const campaign = new URLSearchParams();
  for (const key of UTM_KEYS) {
    const v = String(formData.get(key) ?? "").trim();
    if (v) campaign.set(key, v.slice(0, 100));
  }
  return { signupSource: isLandingSlug(from) ? from : null, signupCampaign: campaign.toString() || null };
}

export async function verifyLoginAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const login = token ? await consumeLoginToken(token) : null;
  if (!login) {
    log({ level: "warn", source: "auth", name: "auth.bad_link", message: token ? "Sign-in link expired, used or unknown" : "Sign-in without a token", route: "/auth/verify", method: "POST" });
    redirect("/auth/verify?error=expired");
  }
  const { email, signupSource, signupCampaign, nextPath } = login;

  // The account this address belongs to (any of its verified addresses), or a new one. Attribution is only
  // recorded when the account is created, never overwritten on later sign-ins.
  const user = await signInWithEmail(email, { signupSource, signupCampaign });
  if (user.suspendedAt) redirect("/login?suspended=1");

  // Signing in proves you're alive (check-in mode). It never cancels a pending claim or a release.
  await recordActivity(user);
  await startSession(user.id);
  redirect(safeNextPath(nextPath) ?? startPage(user));
}

// ---------- signing in with a phone (code sent by WhatsApp) ----------

export type PhoneLoginState = { error?: string; phone?: string; masked?: string };

const PHONE_HINT = "Please enter your number with its country code, for example +351 912 345 678.";

export async function requestPhoneLoginAction(_prev: PhoneLoginState, formData: FormData): Promise<PhoneLoginState> {
  if (!phoneSignInAvailable()) return { error: "Signing in with a phone number isn't available right now. Please use your email address." };
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: PHONE_HINT };
  try {
    // Same answer whether or not the number is on an account, so the form can't reveal who uses Loose Ends.
    if ((await requestPhoneSignIn(phone)) === "limited") return { error: "We can't send a code to this number right now. Please try again later, or use your email address." };
  } catch {
    return { error: "We couldn't send the code right now. Please try again in a moment, or use your email address." };
  }
  return { phone, masked: maskPhone(phone) };
}

export async function verifyPhoneLoginAction(_prev: PhoneLoginState, formData: FormData): Promise<PhoneLoginState> {
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: PHONE_HINT };
  const state = { phone, masked: maskPhone(phone) };
  const code = normalizeCode(String(formData.get("code") ?? ""));
  if (!code) return { ...state, error: "Enter the 6-digit code from WhatsApp." };
  let user;
  try {
    user = await verifyPhoneSignIn(phone, code);
  } catch (err) {
    if (err instanceof TooManyCodes) return { ...state, error: "Too many tries. Please wait a while, or sign in with your email address." };
    throw err;
  }
  if (!user) {
    log({ level: "warn", source: "auth", name: "auth.bad_code", message: "Wrong or expired phone sign-in code", route: "/login", method: "POST" });
    return { ...state, error: "That code is wrong or has expired. Check the latest WhatsApp message, or ask for a new code." };
  }
  if (user.suspendedAt) redirect("/login?suspended=1");
  await recordActivity(user);
  await startSession(user.id);
  redirect(safeNextPath(formData.get("next")) ?? startPage(user));
}

export async function logoutAction() {
  await endSession();
  redirect("/");
}
