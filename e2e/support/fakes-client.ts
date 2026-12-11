/** The tests' side of the fake services (e2e/fakes/server.mjs): inboxes, WhatsApp codes, faults and Paddle state. */
import { expect } from "@playwright/test";

export type FakeEmail = { id: string; to: string; from: string; subject: string; html: string; text: string; replyTo: string | null; at: string };
export type FakeMessage = { id: string; to: string; code: string; template: string; at: string };
export type FakeSubscription = { id: string; status: string; customer_id: string; custom_data: Record<string, unknown> | null; scheduled_change: unknown };
type Fault = { service: "resend" | "paddle" | "whatsapp"; match?: string; status?: number; times?: number; delayMs?: number };

export class FakesClient {
  constructor(
    private readonly url: string,
    private readonly appUrl: string,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.url}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`fakes ${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }

  // ---------- email ----------
  emails(to: string): Promise<FakeEmail[]> {
    return this.call("GET", `/control/emails?to=${encodeURIComponent(to)}`);
  }
  /** How many emails `to` has had so far; pass it as `after` to wait for the next one. */
  async mark(to: string): Promise<number> {
    return (await this.emails(to)).length;
  }
  /** The first email to `to` (after the `after`-th) whose subject matches. Waits for it. */
  async waitForEmail(to: string, opts: { after?: number; subject?: RegExp | string; timeout?: number } = {}): Promise<FakeEmail> {
    let found: FakeEmail | undefined;
    await expect
      .poll(
        async () => {
          const list = (await this.emails(to)).slice(opts.after ?? 0);
          found = list.find((e) => !opts.subject || (typeof opts.subject === "string" ? e.subject.includes(opts.subject) : opts.subject.test(e.subject)));
          return Boolean(found);
        },
        { message: `an email to ${to}${opts.subject ? ` matching ${opts.subject}` : ""}`, timeout: opts.timeout ?? 15_000 },
      )
      .toBe(true);
    return found!;
  }
  /** Emails to `to` whose subject matches, from the `after`-th on. Doesn't wait. */
  async emailsMatching(to: string, subject: RegExp, after = 0): Promise<FakeEmail[]> {
    return (await this.emails(to)).slice(after).filter((e) => subject.test(e.subject));
  }
  /** The app link in an email that starts with `pathPrefix` (e.g. "/auth/verify"). */
  link(email: FakeEmail, pathPrefix: string): string {
    const escaped = `${this.appUrl}${pathPrefix}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = email.text.match(new RegExp(`${escaped}[^\\s"<>)]*`));
    if (!m) throw new Error(`no ${pathPrefix} link in "${email.subject}" to ${email.to}`);
    return m[0];
  }

  // ---------- WhatsApp ----------
  messages(to: string): Promise<FakeMessage[]> {
    return this.call("GET", `/control/messages?to=${encodeURIComponent(to)}`);
  }
  async waitForCode(to: string, after = 0): Promise<string> {
    let code = "";
    await expect
      .poll(async () => {
        const list = (await this.messages(to)).slice(after);
        code = list.at(-1)?.code ?? "";
        return code.length;
      }, { message: `a WhatsApp code for ${to}` })
      .toBe(6);
    return code;
  }

  // ---------- faults ----------
  /** Makes a service fail (only for requests mentioning `match`, when given) until cleared or `times` used. */
  fail(fault: Fault): Promise<unknown> {
    return this.call("POST", "/control/faults", fault);
  }
  heal(match?: string): Promise<unknown> {
    return this.call("DELETE", `/control/faults${match ? `?match=${encodeURIComponent(match)}` : ""}`);
  }

  // ---------- Paddle ----------
  createSubscription(opts: { email: string; userId?: string; status?: string; webhooks?: boolean }) {
    return this.call<{ subscription: FakeSubscription; transaction: { id: string } }>("POST", "/control/paddle/subscriptions", opts);
  }
  subscription(id: string) {
    return this.call<FakeSubscription>("GET", `/control/paddle/subscriptions/${id}`);
  }
  /** Changes a subscription at Paddle and sends the app the matching webhook. */
  changeSubscription(id: string, change: { status?: string; cancelAtPeriodEnd?: boolean; resume?: boolean; periodEndsAt?: string; webhook?: boolean }) {
    return this.call<FakeSubscription>("PATCH", `/control/paddle/subscriptions/${id}`, change);
  }
  /** Sends any Paddle event to the app, correctly signed. */
  webhook(type: string, data: unknown) {
    return this.call<{ status: number }>("POST", "/control/paddle/webhook", { type, data });
  }
}
