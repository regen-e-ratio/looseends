/**
 * Rules for sign-in methods (email addresses and phone numbers). Pure functions, unit-tested in
 * identity-rules.test.ts; src/lib/identities.ts talks to the database, email and messaging.
 */

/** How many of each an account can have. */
export const MAX_EMAILS = 5;
export const MAX_PHONES = 2;

/** Phone codes: 6 digits, valid 10 minutes, 5 tries each. */
export const CODE_DIGITS = 6;
export const CODE_MINUTES = 10;
export const CODE_ATTEMPTS = 5;
/** A link to confirm a new email address is valid 24 hours. */
export const EMAIL_VERIFICATION_HOURS = 24;

/**
 * A phone number in international (E.164) form: "+" and 8 to 15 digits, the first not 0. Spaces, dashes, dots and
 * brackets are ignored, and a leading "00" counts as "+". Numbers without a country code are refused, because a
 * messaging app needs the full international number.
 */
export function normalizePhone(input: string): string | null {
  let s = input.trim().replace(/[\s\-.() ]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  return s;
}

/** A phone number shown without revealing it whole, e.g. "+44 ••• ••• 0123". */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/^\+/, "");
  return `+${digits.slice(0, 2)} ••• ••• ${digits.slice(-4)}`;
}

/** A one-time code entered by a person: digits only, so spaces or dashes they type don't matter. */
export function normalizeCode(input: string): string | null {
  const s = input.replace(/\D/g, "");
  return s.length === CODE_DIGITS ? s : null;
}

/**
 * The request body that sends a one-time code with WhatsApp's Cloud API, as an approved "authentication"
 * template with a copy-code button (WhatsApp requires the code in both the body and the button).
 */
export function whatsappCodeMessage(opts: { phone: string; code: string; template: string; language: string }) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: opts.phone.replace(/^\+/, ""),
    type: "template",
    template: {
      name: opts.template,
      language: { code: opts.language },
      components: [
        { type: "body", parameters: [{ type: "text", text: opts.code }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: opts.code }] },
      ],
    },
  };
}
