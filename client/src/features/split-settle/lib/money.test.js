/**
 * Differential test (testing strategy §3, ADR-011 revised): the client's
 * money/share/percent parsing and formatting must agree with the server
 * engine (server/src/services/split/engine/money.js) on every input of a
 * generated corpus — same accepted values, same refusals.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  formatMoney,
  formatPercentBps,
  formatShareUnits,
  minorToInput,
  parseMoney,
  parseOptionalMoney,
  parsePercentBps,
  parseShareUnits,
} from "./money.js";

const require = createRequire(import.meta.url);
const server = require("../../../../../server/src/services/split/engine/money.js");

/** Server function → { ok, value } | { ok: false, code } (same shape as the client). */
const serverResult = (fn, ...args) => {
  try {
    return { ok: true, value: fn(...args) };
  } catch (error) {
    return { ok: false, code: error.code };
  }
};
const clientResult = (result) => (result.ok ? { ok: true, value: result.value } : { ok: false, code: result.code });

// deterministic pseudo-random generator (no Math.random)
const makeRandom = (seed) => {
  let state = seed;
  return (n) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % n;
  };
};

const CHARS = ["0", "1", "2", "5", "9", ".", ",", " ", "₹", "%", "-", "e", "+", "a", "00", "1000", "99999999"];

const corpus = (() => {
  const fixed = [
    "", " ", "0", "00", "0.0", "0.00", "0.01", "0.001", ".5", "5.", "1", "1.5", "1.50", "1.555", "12.345",
    "₹1,23,456.78", "₹ 1,000", "1,000.00", "10000000", "10000000.00", "10000000.01", "999999999999", "1e2", "-1",
    "+1", "1.2.3", "١٢٣", "１２", "100", "100.00", "100.01", "33.33", "33.333", "33.33%", "33.33 %", "1000", "1000.01",
    "0.25", "007", "0x10", "Infinity", "NaN", " 42 ", "4 2", "₹", "₹0", "₹0.01", "x".repeat(41), "1".repeat(13),
  ];
  const random = makeRandom(20261208);
  const generated = [];
  for (let i = 0; i < 4000; i += 1) {
    let text = "";
    const length = 1 + random(6);
    for (let j = 0; j < length; j += 1) text += CHARS[random(CHARS.length)];
    generated.push(text);
  }
  for (let i = 0; i < 2000; i += 1) {
    const whole = String(random(100000000));
    const fraction = String(random(1000)).padStart(1 + random(3), "0");
    generated.push(`${whole}.${fraction}`, whole);
  }
  return [...fixed, ...generated];
})();

describe("client money library = server engine (differential)", () => {
  test("parseMoney", () => {
    for (const text of corpus) {
      assert.deepEqual(clientResult(parseMoney(text, "INR")), serverResult(server.parseMoney, text, "INR"), JSON.stringify(text));
    }
  });

  test("parseShareUnits", () => {
    for (const text of corpus) {
      assert.deepEqual(clientResult(parseShareUnits(text)), serverResult(server.parseShareUnits, text), JSON.stringify(text));
    }
  });

  test("parsePercentBps", () => {
    for (const text of corpus) {
      assert.deepEqual(clientResult(parsePercentBps(text)), serverResult(server.parsePercentBps, text), JSON.stringify(text));
    }
  });

  test("formatMoney / formatShareUnits / formatPercentBps", () => {
    const random = makeRandom(7);
    const values = [0, 1, 9, 10, 99, 100, 101, 12345678, 1_000_000_000, -1, -50, -12345678, Number.MAX_SAFE_INTEGER];
    for (let i = 0; i < 3000; i += 1) values.push(random(2000000000) - 1000000000);
    for (const value of values) {
      assert.equal(formatMoney(value, "INR"), server.formatMoney(value, "INR"), String(value));
      if (value >= 0) {
        assert.equal(formatShareUnits(value), server.formatShareUnits(value));
        assert.equal(formatPercentBps(value), server.formatPercentBps(value));
      }
    }
  });

  test("format → parse round-trips", () => {
    for (const minor of [1, 5, 99, 100, 12345, 1_000_000_000]) {
      assert.equal(parseMoney(formatMoney(minor)).value, minor);
      assert.equal(parseMoney(minorToInput(minor)).value, minor);
    }
    assert.equal(minorToInput(12340), "123.40");
  });

  test("optional money: empty and zero are 0, the rest like parseMoney", () => {
    assert.deepEqual(parseOptionalMoney(""), { ok: true, value: 0 });
    assert.deepEqual(parseOptionalMoney("0.00"), { ok: true, value: 0 });
    assert.deepEqual(parseOptionalMoney("12.5"), { ok: true, value: 1250 });
    assert.equal(parseOptionalMoney("1.234").ok, false);
  });
});
