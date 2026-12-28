/** Email inputs shared by the address, registration, reset and mailer tests. */
const VALID = [
  "asha@example.com",
  "asha.k+savings@mail.example.co.in",
  "o'brien_1-x@ex-ample.org",
  "a@b.io",
  "123@example.museum",
  "user@xn--bcher-kva.example",
];

const INVALID = [
  "",
  "plain",
  "@example.com",
  "asha@",
  "asha@localhost",
  "asha@example",
  "asha@example.c",
  "asha@example..com",
  "asha@-example.com",
  ".asha@example.com",
  "asha.@example.com",
  "as..ha@example.com",
  "as ha@example.com",
  "asha@exam ple.com",
  "asha@[127.0.0.1]",
  '"asha k"@example.com',
  `${"a".repeat(65)}@example.com`,
  `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.example.com`,
];

const MULTIPLE = [
  "victim@example.com,me@example.com",
  "victim@example.com, me@example.com",
  "victim@example.com;me@example.com",
  "victim@example.com me@example.com",
  "victim@example.com\nme@example.com",
  "victim@example.com\r\nBcc: me@example.com",
  "me@example.com%0d%0aBcc:victim@example.com",
  "me <victim@example.com>",
  "me<victim@example.com>",
  "<victim@example.com>",
  "me@example.com <victim@example.com>",
  "team:victim@example.com,me@example.com;",
  "victim@example.com(me@example.com)",
  "x,victim@example.com",
  "victim@example.com,example.org",
  "victim@example.com@me.example.com",
];

module.exports = { VALID, INVALID, MULTIPLE };
