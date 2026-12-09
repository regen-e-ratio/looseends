// Redaction shared by analytics (browser) and the event log (server). No imports, so it is safe on both sides.

const KEEP_PARAMS = /^(from|utm_(source|medium|campaign|content|term))$/;
const UUID = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;

/**
 * Removes anything secret or personal from a URL before it is sent to analytics:
 * access-link and claim-link tokens, check-in / sign-in tokens and record ids. Keeps landing-page
 * attribution (from, utm_*) so the funnel /for/<slug> → /login?from=<slug> → /onboarding is visible.
 */
export function redactUrl(raw: string): string {
  const url = new URL(raw);
  url.pathname = url.pathname.replace(/^\/(access|claim)\/[^/]+/, "/$1/[token]").replace(UUID, "/[id]");
  for (const key of [...url.searchParams.keys()]) {
    if (!KEEP_PARAMS.test(key)) url.searchParams.delete(key);
  }
  url.hash = "";
  return url.toString();
}

/** Like redactUrl, for a path or URL that may be relative or malformed. */
export function redactPath(raw: string): string {
  try {
    const url = new URL(raw, "http://x");
    const out = redactUrl(url.toString());
    return raw.startsWith("http") ? out : out.replace(/^http:\/\/x/, "");
  } catch {
    return "[unparseable url]";
  }
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Long random-looking strings (tokens, keys), but not UUIDs, which are just ids. */
const SECRETISH = /(?<![A-Za-z0-9_-])(?![0-9a-f]{8}-[0-9a-f]{4}-)[A-Za-z0-9_-]{32,}/g;

/**
 * Removes what must never be stored in logs from free text: email addresses, secret links, bearer tokens and other
 * long random strings. Stack traces and messages stay readable.
 */
export function scrubText(s: string): string {
  return s
    .replace(/(\/(?:access|claim)\/)[A-Za-z0-9_~.%-]+/g, "$1[redacted]")
    .replace(/([?&](?:token|t|code|key|secret|state|code_verifier|refresh_token)=)[^&\s"'<]+/gi, "$1[redacted]")
    .replace(/(bearer\s+)[^\s"']+/gi, "$1[redacted]")
    .replace(/\ble_(at|rt|code)_[A-Za-z0-9_-]+/g, "le_$1_[redacted]")
    .replace(EMAIL, "[email]")
    .replace(SECRETISH, "[redacted]");
}
