import assert from "node:assert/strict";
import { describeError, fingerprintOf, normalizeMessage, scrubValue, tidyStack, topFrame } from "./log-rules";
import { scrubText } from "./redact";

// Where an error was thrown: stable across builds (no line numbers, no minified names).
const frames: [string, string][] = [
  ["Error: x\n    at <anonymous> (../../../../src/app/admin/system/test-error/page.tsx:11:13)\n    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)", "anonymous@src/app/admin/system/test-error/page.tsx"],
  ["Error: x\n    at async sendEmail (src/lib/email.ts:70:5)", "sendEmail@src/lib/email.ts"],
  ["Error: x\n    at Object.run (/app/node_modules/pkg/index.js:1:1)\n    at deliverReminder (src/lib/switch.ts:96:5)", "deliverReminder@src/lib/switch.ts"],
  ["Error: x\n    at a (https://x/_next/static/chunks/abc.js:1:2)\n    at handleClick (https://x/_next/static/chunks/abc.js:1:9)", "handleClick"],
  ["Error: x\nhandleClick@https://x/_next/static/chunks/abc.js:1:2", "handleClick"],
  ["Error: x\n    at e (https://x/c.js:1:2)", ""],
  ["", ""],
];
for (const [stack, expected] of frames) assert.equal(topFrame(stack), expected, stack);

assert.equal(normalizeMessage('No user "bob" 123 abcdef0123 3f1c2b9e-1111-2222-3333-444455556666'), 'No user "…" N [hex] [id]');

// Same error, different ids and line numbers → same group; different message → different group.
const fp = (message: string, line: number) => fingerprintOf({ source: "server", name: "request.error", message, stack: `Error\n    at load (src/app/page.tsx:${line}:1)` });
assert.equal(fp("User 3f1c2b9e-1111-2222-3333-444455556666 not found", 10), fp("User 9a1c2b9e-1111-2222-3333-444455556666 not found", 42));
assert.notEqual(fp("User not found", 10), fp("Timeout", 10));
assert.match(fp("x", 1), /^[0-9a-f]{16}$/);

// Scrubbing: emails, secret links, bearer and app tokens, long random strings; UUIDs and stack paths survive.
const scrubbed = scrubText(
  "mail bob@example.com /access/AbCdEf123 /claim/xyz ?token=abc&x=1 Bearer eyJhbGciOi le_rt_abcdef QWxhZGRpbjpvcGVuIHNlc2FtZQQWxhZGRpbjpvcGVu 3f1c2b9e-1111-2222-3333-444455556666 src/lib/email.ts:70:5",
);
assert.equal(
  scrubbed,
  "mail [email] /access/[redacted] /claim/[redacted] ?token=[redacted]&x=1 Bearer [redacted] le_rt_[redacted] [redacted] 3f1c2b9e-1111-2222-3333-444455556666 src/lib/email.ts:70:5",
);
assert.deepEqual(scrubValue({ email: "a@b.co", nested: { apiKey: "k", note: "hi c@d.io" }, list: [1, "token=zz"], when: new Date(0) }), {
  email: "[redacted]",
  nested: { apiKey: "[redacted]", note: "hi [email]" },
  list: [1, "token=zz"],
  when: "1970-01-01T00:00:00.000Z",
});
assert.equal(tidyStack("at x (../../../src/lib/a.ts:1:1)"), "at x (src/lib/a.ts:1:1)");

// Errors of every shape.
const withDigest = Object.assign(new Error("boom", { cause: new TypeError("inner") }), { digest: "123" });
assert.deepEqual({ ...describeError(withDigest), stack: null }, { message: "boom", type: "Error", stack: null, digest: "123", cause: "TypeError: inner" });
assert.equal(describeError("plain").message, "plain");
assert.equal(describeError({ a: 1 }).message, '{"a":1}');
console.log("log-rules: all tests passed");
