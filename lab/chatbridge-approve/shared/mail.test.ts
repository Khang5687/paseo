import assert from "node:assert/strict";
import { test } from "node:test";
import { addressFault, addressesIn, isAddress, joinMail, splitMail, subjectOf } from "./mail";

test("a subject is one line, and the words after it come back as they were", () => {
  const mail = { subject: "The price list", body: "\nHi Mai,\n\nSubject: not this one\n" };
  assert.deepEqual(splitMail(joinMail(mail)), mail);
  assert.equal(subjectOf(joinMail({ subject: "two\r\nlines\u2028more", body: "" })), "two lines more");
  assert.deepEqual(splitMail("Subject: only"), { subject: "only", body: "" });
  for (const text of ["Hi Mai", "Subject: a\nno empty line", "subject: a\n\nb", "Subject: a\u2028b\n\nc", " Subject: a\n\nb"]) assert.equal(splitMail(text), null, text);
});

test("addresses are taken as he types or pastes them, and a wrong one stays to be seen", () => {
  assert.deepEqual(addressesIn("mai@example.com, an@example.com;b@example.com\nc@example.com  d@example.com\n"), ["mai@example.com", "an@example.com", "b@example.com", "c@example.com", "d@example.com"]);
  assert.deepEqual(addressesIn('"Tran, Mai" <mai@example.com>\nAn Le <an@example.com>'), ['"Tran', "mai@example.com", "an@example.com"]);
  assert.deepEqual(addressesIn("Mai@example.com\nmai@example.com"), ["Mai@example.com"]);
  assert.deepEqual(addressesIn("mia@"), ["mia@"]);
});

test("only a plain address is one", () => {
  for (const good of ["mai@example.com", "a.b+c@mail.example.co.uk", "o'neil@example.vn"]) assert.ok(isAddress(good), good);
  for (const bad of ["mai@", "@example.com", "mai@example", "mai @example.com", "m\u0430i@example.com", "mai@example.com\n", "a..b@example.com", "Mai <mai@example.com>", "a@b.com,c@d.com", `${"a".repeat(250)}@example.com`]) {
    assert.ok(!isAddress(bad), bad);
  }
  assert.equal(addressFault(["mai@example.com"], []), null);
  assert.match(addressFault([], ["mai@example.com"]) ?? "", /no address in To/);
  assert.match(addressFault(["mai@example.com"], ["mia@"]) ?? "", /mia@ is not/);
  assert.match(addressFault(Array.from({ length: 51 }, (_, i) => `a${i}@example.com`), []) ?? "", /51 addresses/);
});
