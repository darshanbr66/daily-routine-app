/**
 * Golden vectors (testing strategy §3, ADR-011).
 *
 * 1. The committed fixture equals what the engine produces now, so the
 *    file can't silently drift from the engine.
 * 2. Every vector is re-checked against the financial invariants and the
 *    independent reference implementation, so the expected values are
 *    not just "whatever the engine said".
 *
 * A future client preview engine will run the same fixture.
 */
const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const engine = require("../../src/services/split/engine");
const { buildVectors, serialize, OUTPUT } = require("../../scripts/generate-split-vectors");
const { referenceAllocate, referenceItemized, toMap } = require("./helpers/reference");

const vectors = JSON.parse(fs.readFileSync(OUTPUT, "utf8"));

const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

describe("golden vectors", () => {
  test("the fixture is up to date with the engine (regenerate with npm run split:vectors)", () => {
    // compared as data, so a CRLF checkout on Windows doesn't matter
    assert.deepEqual(vectors, JSON.parse(serialize(buildVectors())));
  });

  test("allocate vectors match the engine and the reference", () => {
    for (const c of vectors.allocate) {
      assert.deepEqual(engine.allocate(c.total, c.weights, c.keys), c.expected);
      assert.deepEqual(referenceAllocate(c.total, c.weights, c.keys), c.expected);
    }
  });

  test("text vectors (parse/format money, shares, percentages)", () => {
    for (const c of vectors.parseMoney) {
      if (c.error) assert.equal(codeOf(() => engine.parseMoney(c.input, c.currency)), c.error, c.input);
      else assert.equal(engine.parseMoney(c.input, c.currency), c.expected, c.input);
    }
    for (const c of vectors.formatMoney) assert.equal(engine.formatMoney(c.minor, c.currency), c.expected);
    for (const c of vectors.parseShareUnits) {
      if (c.error) assert.equal(codeOf(() => engine.parseShareUnits(c.input)), c.error);
      else assert.equal(engine.parseShareUnits(c.input), c.expected);
    }
    for (const c of vectors.parsePercentBps) {
      if (c.error) assert.equal(codeOf(() => engine.parsePercentBps(c.input)), c.error);
      else assert.equal(engine.parsePercentBps(c.input), c.expected);
    }
  });

  test("expense vectors: engine output, invariants and independent reference", () => {
    assert.ok(vectors.expenses.length >= 100);
    for (const v of vectors.expenses) {
      const result = engine.computeExpense(v.input);
      assert.deepEqual(result.shares, v.expected.shares, v.name);
      assert.deepEqual(result.nets, v.expected.nets, v.name);
      assert.deepEqual(result.payers, v.expected.payers, v.name);
      assert.deepEqual(result.details, v.expected.details, v.name);
      assert.deepEqual(result.warnings.map(({ code, memberIds }) => ({ code, memberIds })), v.expected.warnings, v.name);

      // invariants
      const shareTotal = v.expected.shares.reduce((t, s) => t + BigInt(s.shareMinor), 0n);
      assert.equal(shareTotal, BigInt(v.input.amountMinor), `${v.name}: Σ shares`);
      assert.ok(v.expected.shares.every((s) => Number.isSafeInteger(s.shareMinor) && s.shareMinor >= 1), `${v.name}: shares ≥ 1`);
      assert.equal(v.expected.nets.reduce((t, n) => t + BigInt(n.netMinor), 0n), 0n, `${v.name}: Σ nets`);

      // independent reference
      const { splitMethod, splitInput, amountMinor } = v.input;
      const map = toMap(v.expected.shares);
      let reference;
      if (splitMethod === "equal") {
        const r = referenceAllocate(amountMinor, splitInput.participants.map(() => 1), splitInput.participants);
        reference = new Map(splitInput.participants.map((id, i) => [id, r[i]]));
      } else if (splitMethod === "exact") {
        reference = new Map(splitInput.exact.map((e) => [e.memberId, e.amountMinor]));
      } else if (splitMethod === "percentage" || splitMethod === "shares") {
        const entries = splitMethod === "percentage" ? splitInput.percent : splitInput.shares;
        const weights = entries.map((e) => (splitMethod === "percentage" ? e.bps : e.shareUnits));
        const r = referenceAllocate(amountMinor, weights, entries.map((e) => e.memberId));
        reference = new Map(entries.map((e, i) => [e.memberId, r[i]]));
      } else {
        reference = referenceItemized(splitInput.items, splitInput.adjustments).shares;
      }
      for (const [memberId, share] of reference) assert.equal(map.get(memberId) || 0, share, `${v.name}: ${memberId}`);
    }
  });

  test("error vectors produce their codes", () => {
    for (const v of vectors.errors) assert.equal(codeOf(() => engine.computeExpense(v.input)), v.expectedCode, v.name);
  });
});
