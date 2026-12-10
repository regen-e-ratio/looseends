import assert from "node:assert/strict";
import { maskPhone, normalizeCode, normalizePhone, whatsappCodeMessage } from "./identity-rules";

// Phone numbers: international form only, separators ignored, 00 prefix accepted.
assert.equal(normalizePhone("+44 7700 900123"), "+447700900123");
assert.equal(normalizePhone("+1 (415) 555-0100"), "+14155550100");
assert.equal(normalizePhone("00351 912 345 678"), "+351912345678");
assert.equal(normalizePhone("+351.912.345.678"), "+351912345678");
assert.equal(normalizePhone("07700 900123"), null, "no country code");
assert.equal(normalizePhone("+0 123 456 789"), null, "country codes don't start with 0");
assert.equal(normalizePhone("+1234567"), null, "too short");
assert.equal(normalizePhone("+1234567890123456"), null, "too long");
assert.equal(normalizePhone("+44 7700 abc"), null);
assert.equal(normalizePhone(""), null);

assert.equal(maskPhone("+447700900123"), "+44 ••• ••• 0123");

// Codes: 6 digits, whatever the person typed around them.
assert.equal(normalizeCode("123 456"), "123456");
assert.equal(normalizeCode(" 123-456 "), "123456");
assert.equal(normalizeCode("12345"), null);
assert.equal(normalizeCode("1234567"), null);

// WhatsApp authentication template: the code in the body and in the copy-code button; number without "+".
const msg = whatsappCodeMessage({ phone: "+447700900123", code: "042137", template: "login_code", language: "en" });
assert.equal(msg.to, "447700900123");
assert.equal(msg.template.name, "login_code");
assert.deepEqual(msg.template.components[0], { type: "body", parameters: [{ type: "text", text: "042137" }] });
assert.deepEqual(msg.template.components[1], { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "042137" }] });

console.log("identity-rules: ok");
