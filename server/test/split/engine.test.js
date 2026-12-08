/**
 * Split & Settle engine — example-based unit tests.
 *
 * Every worked example in docs/split-settle/split-settle-financial-rules.md
 * is a named test here (testing strategy §2.1). If the document changes,
 * these tests change with it.
 */
const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../../src/services/split/engine");
const { SplitError } = require("../../src/utils/split/SplitError");

const {
  allocate,
  computeSplit,
  computeExpense,
  validatePayers,
  splitPaymentEqually,
  computeNets,
  assertClientSharesMatch,
  parseMoney,
  formatMoney,
  parseShareUnits,
  parsePercentBps,
  formatShareUnits,
  formatPercentBps,
  getCurrency,
  requireEnabledCurrency,
  listEnabledCurrencies,
  LIMITS,
} = engine;

const INR_MAX = 1_000_000_000;

/** Asserts that fn throws a SplitError with the given code (and status). */
const rejects = (fn, code, status) => {
  let caught;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, `expected ${code}, but nothing was thrown`);
  assert.ok(caught instanceof SplitError, `expected a SplitError, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.equal(caught.code, code, `expected ${code}, got ${caught.code}: ${caught.message}`);
  if (status !== undefined) assert.equal(caught.status, status);
  return caught;
};

const split = (amountMinor, splitMethod, splitInput) =>
  computeSplit({ amountMinor, currency: "INR", splitMethod, splitInput });

const sharesOf = (result) => Object.fromEntries(result.shares.map((s) => [s.memberId, s.shareMinor]));

const ids = (count, prefix = "m") => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(2, "0")}`);

/* ================================================================== */
describe("currency registry (financial rules §1.5)", () => {
  test("only INR is enabled in v1", () => {
    assert.deepEqual(listEnabledCurrencies(), ["INR"]);
    assert.equal(requireEnabledCurrency("INR").exponent, 2);
    assert.equal(requireEnabledCurrency("INR").maxMinor, INR_MAX);
  });

  test("disabled and unknown currencies are rejected for expenses", () => {
    rejects(() => requireEnabledCurrency("JPY"), "CURRENCY_NOT_ENABLED", 422);
    rejects(() => requireEnabledCurrency("KWD"), "CURRENCY_NOT_ENABLED");
    rejects(() => requireEnabledCurrency("USD"), "CURRENCY_NOT_ENABLED");
    rejects(() => requireEnabledCurrency("inr"), "CURRENCY_NOT_ENABLED");
    rejects(() => requireEnabledCurrency(undefined), "CURRENCY_NOT_ENABLED");
    rejects(() => getCurrency("toString"), "CURRENCY_NOT_ENABLED");
    rejects(() => computeSplit({ amountMinor: 100, currency: "JPY", splitMethod: "equal", splitInput: { participants: ["A"] } }), "CURRENCY_NOT_ENABLED");
  });

  test("registry entries are immutable", () => {
    const inr = getCurrency("INR");
    assert.throws(() => {
      "use strict";
      inr.maxMinor = 5;
    });
    assert.equal(getCurrency("INR").maxMinor, INR_MAX);
  });
});

/* ================================================================== */
describe("parseMoney (financial rules §1.3)", () => {
  const table = [
    ["12.5", 1250],
    ["₹1,23,456.78", 12345678],
    ["0.01", 1],
    ["12", 1200],
    ["12.50", 1250],
    ["  ₹ 99.99  ", 9999],
    ["1,234,567.89", 123456789], // Western grouping
    ["10000000", INR_MAX], // ₹1 crore, the maximum
    ["1,00,00,000.00", INR_MAX],
  ];
  for (const [input, expected] of table) {
    test(`"${input}" → ${expected}`, () => assert.equal(parseMoney(input, "INR"), expected));
  }

  const invalidFormat = ["12.345", "-5", "1e3", "", "   ", "abc", "12.", ".5", "012", "00.5", "+5", "1.2.3", "₹", "12,5.5.5", "１２", "0x10", "Infinity", "NaN", "12 .345"];
  for (const input of invalidFormat) {
    test(`"${input}" → INVALID_AMOUNT (never rounded or guessed)`, () => rejects(() => parseMoney(input, "INR"), "INVALID_AMOUNT", 422));
  }

  test('"0.00" and "0" → AMOUNT_OUT_OF_RANGE', () => {
    rejects(() => parseMoney("0.00", "INR"), "AMOUNT_OUT_OF_RANGE");
    rejects(() => parseMoney("0", "INR"), "AMOUNT_OUT_OF_RANGE");
  });

  test("above ₹1 crore → AMOUNT_OUT_OF_RANGE", () => {
    rejects(() => parseMoney("10000000.01", "INR"), "AMOUNT_OUT_OF_RANGE");
    rejects(() => parseMoney("999999999999.99", "INR"), "AMOUNT_OUT_OF_RANGE");
  });

  test("more than 12 whole digits → INVALID_AMOUNT", () => rejects(() => parseMoney("1234567890123", "INR"), "INVALID_AMOUNT"));

  test("non-string input is rejected (numbers would hide float errors)", () => {
    for (const input of [12.5, 1250, null, undefined, {}, ["12"], 1250n]) rejects(() => parseMoney(input, "INR"), "INVALID_AMOUNT");
  });

  test("overlong input is rejected before matching", () => rejects(() => parseMoney("1".repeat(41), "INR"), "INVALID_AMOUNT"));

  test("the currency symbol is accepted only as a prefix", () => rejects(() => parseMoney("12₹", "INR"), "INVALID_AMOUNT"));

  test("works for registered but disabled currencies with exponent 0 and 3", () => {
    assert.equal(parseMoney("¥1,234", "JPY"), 1234);
    rejects(() => parseMoney("12.5", "JPY"), "INVALID_AMOUNT");
    assert.equal(parseMoney("KD 1.234", "KWD"), 1234);
    assert.equal(parseMoney("1.5", "KWD"), 1500);
    rejects(() => parseMoney("1.2345", "KWD"), "INVALID_AMOUNT");
  });
});

/* ================================================================== */
describe("formatMoney (financial rules §1.4)", () => {
  const table = [
    [12345678, "INR", "₹1,23,456.78"],
    [1, "INR", "₹0.01"],
    [0, "INR", "₹0.00"],
    [1250, "INR", "₹12.50"],
    [-50, "INR", "−₹0.50"],
    [-12345678, "INR", "−₹1,23,456.78"],
    [INR_MAX, "INR", "₹1,00,00,000.00"],
    [Number.MAX_SAFE_INTEGER, "INR", "₹9,00,71,99,25,47,409.91"],
    [1234567, "JPY", "¥1,234,567"],
    [1234567, "KWD", "KD1,234.567"],
    [5, "KWD", "KD0.005"],
  ];
  for (const [minor, currency, expected] of table) {
    test(`${minor} ${currency} → ${expected}`, () => assert.equal(formatMoney(minor, currency), expected));
  }

  test("rejects non-integers instead of rounding", () => {
    for (const value of [12.5, NaN, Infinity, "1250", null, 2 ** 53]) rejects(() => formatMoney(value, "INR"), "INVALID_AMOUNT");
  });

  test("round-trips with parseMoney", () => {
    for (const minor of [1, 9, 10, 99, 100, 101, 1250, 99999, 12345678, INR_MAX]) {
      assert.equal(parseMoney(formatMoney(minor, "INR"), "INR"), minor);
    }
  });
});

/* ================================================================== */
describe("share units and percentages (SH-1 … SH-3, §3.3)", () => {
  const shareTable = [
    ["1.5", 150],
    ["0.01", 1],
    ["1", 100],
    ["2.25", 225],
    ["1000", 100000],
    ["0", 0],
    ["0.00", 0],
    [" 3 ", 300],
  ];
  for (const [input, expected] of shareTable) {
    test(`shares "${input}" → ${expected} units`, () => assert.equal(parseShareUnits(input), expected));
  }
  for (const input of ["1.555", "-1", "1e2", "1000.01", "10000", "", "abc", ".5", "01", 1.5]) {
    test(`shares ${JSON.stringify(input)} → INVALID_SHARE_UNITS`, () => rejects(() => parseShareUnits(input), "INVALID_SHARE_UNITS"));
  }

  const percentTable = [
    ["33.33", 3333],
    ["33.33%", 3333],
    ["100", 10000],
    ["0.01", 1],
    ["99.99", 9999],
    ["50 %", 5000],
    ["0", 0],
  ];
  for (const [input, expected] of percentTable) {
    test(`percent "${input}" → ${expected} bps`, () => assert.equal(parsePercentBps(input), expected));
  }
  for (const input of ["33.333", "100.01", "-5", "101", "", "1e2", 50]) {
    test(`percent ${JSON.stringify(input)} → INVALID_PERCENT`, () => rejects(() => parsePercentBps(input), "INVALID_PERCENT"));
  }

  test("display helpers round-trip", () => {
    assert.equal(formatShareUnits(150), "1.5");
    assert.equal(formatShareUnits(100), "1");
    assert.equal(formatShareUnits(1), "0.01");
    assert.equal(formatPercentBps(3333), "33.33%");
    assert.equal(formatPercentBps(10000), "100%");
    for (let units = 0; units <= LIMITS.MAX_SHARE_UNITS; units += 997) assert.equal(parseShareUnits(formatShareUnits(units)), units);
    for (let bps = 0; bps <= LIMITS.BPS_TOTAL; bps += 1) assert.equal(parsePercentBps(formatPercentBps(bps)), bps);
  });
});

/* ================================================================== */
describe("allocate — largest remainder (financial rules §2)", () => {
  test("E-1 core: 10000 over three equal weights → 3334/3333/3333", () => {
    assert.deepEqual(allocate(10000, [1, 1, 1], ["A", "B", "C"]), [3334, 3333, 3333]);
  });

  test("tie-break: equal remainders go to the smaller member id, regardless of input order", () => {
    assert.deepEqual(allocate(10000, [1, 1, 1], ["C", "A", "B"]), [3333, 3334, 3333]);
    assert.deepEqual(allocate(2, [1, 1, 1], ["b", "c", "a"]), [1, 0, 1]);
    // ObjectId hex ids: plain code-unit order
    const oids = ["66a0000000000000000000ff", "66a00000000000000000000a", "66a000000000000000000010"];
    assert.deepEqual(allocate(1, [1, 1, 1], oids), [0, 1, 0]);
  });

  test("tie-break is case-sensitive code-unit order, not locale order", () => {
    // "B" (0x42) < "a" (0x61)
    assert.deepEqual(allocate(1, [1, 1], ["a", "B"]), [0, 1]);
  });

  test("larger remainder wins before member id", () => {
    // 10 × 1/3 = 3.33, 10 × 2/3 = 6.67 → remainders 1 and 2 (of 3): "Z" gets the extra unit
    assert.deepEqual(allocate(10, [1, 2], ["A", "Z"]), [3, 7]);
  });

  test("zero weights get exactly 0 and never a leftover unit", () => {
    assert.deepEqual(allocate(5, [0, 1, 0, 1], ["A", "B", "C", "D"]), [0, 3, 0, 2]);
    assert.deepEqual(allocate(1, [0, 1], ["A", "B"]), [0, 1]);
  });

  test("total 0 gives all zeros", () => assert.deepEqual(allocate(0, [1, 2, 3], ["A", "B", "C"]), [0, 0, 0]));

  test("products above 2^53 are exact (BigInt intermediates, R-6)", () => {
    const total = Number.MAX_SAFE_INTEGER;
    const result = allocate(total, [1_000_000_000, 1_000_000_000, 1], ["A", "B", "C"]);
    assert.equal(result.reduce((a, b) => a + b, 0), total);
    // exact: total × 1e9 / 2000000001
    const exact = (BigInt(total) * 1_000_000_000n) / 2_000_000_001n;
    assert.ok(BigInt(result[0]) === exact || BigInt(result[0]) === exact + 1n);
  });

  test("rejects invalid input", () => {
    rejects(() => allocate(-1, [1], ["A"]), "VALIDATION_ERROR", 400);
    rejects(() => allocate(1.5, [1], ["A"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [], []), "VALIDATION_ERROR");
    rejects(() => allocate(10, [1, 1], ["A"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [0, 0], ["A", "B"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [-1, 2], ["A", "B"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [0.5, 2], ["A", "B"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [1, 1], ["A", "A"]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [1, 1], ["A", ""]), "VALIDATION_ERROR");
    rejects(() => allocate(10, [1, 1], ["A", 2]), "VALIDATION_ERROR");
    rejects(() => allocate(2 ** 53, [1], ["A"]), "VALIDATION_ERROR");
  });
});

/* ================================================================== */
describe("equal split (§3.1)", () => {
  test("E-1 — ₹100 among A, B, C → A 3334, B 3333, C 3333", () => {
    assert.deepEqual(split(10000, "equal", { participants: ["A", "B", "C"] }).shares, [
      { memberId: "A", shareMinor: 3334 },
      { memberId: "B", shareMinor: 3333 },
      { memberId: "C", shareMinor: 3333 },
    ]);
  });

  test("E-2 — ₹0.02 among 3 → rejected AMOUNT_TOO_SMALL_FOR_PARTICIPANTS (MS-1, MS-2)", () => {
    const error = rejects(() => split(2, "equal", { participants: ["A", "B", "C"] }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", 422);
    assert.deepEqual(error.details, { amountMinor: 2, participantCount: 3, zeroShareMemberIds: ["C"], minimumAmountMinor: 3 });
  });

  test("E-3 — ₹0.01 between two participants → rejected, nobody dropped, no zero share", () => {
    const error = rejects(() => split(1, "equal", { participants: ["A", "B"] }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", 422);
    assert.deepEqual(error.details, { amountMinor: 1, participantCount: 2, zeroShareMemberIds: ["B"], minimumAmountMinor: 2 });
  });

  test("E-4 — ₹0.03 among 3 → 1 paisa each (smallest accepted amount)", () => {
    assert.deepEqual(split(3, "equal", { participants: ["C", "A", "B"] }), {
      shares: [
        { memberId: "C", shareMinor: 1 },
        { memberId: "A", shareMinor: 1 },
        { memberId: "B", shareMinor: 1 },
      ],
      warnings: [],
    });
  });

  test("one-paisa expense among four → rejected (zero-share ids follow the tie-break)", () => {
    const error = rejects(() => split(1, "equal", { participants: ["D", "B", "C", "A"] }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.deepEqual(error.details.zeroShareMemberIds, ["D", "B", "C"]);
    assert.equal(error.details.participantCount, 4);
  });

  test("more participants (50) than paise (7) → rejected, minimum is 50 paise", () => {
    const error = rejects(() => split(7, "equal", { participants: ids(50) }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.equal(error.details.zeroShareMemberIds.length, 43);
    assert.equal(error.details.minimumAmountMinor, 50);
  });

  test("boundary amount = participants − 1 is rejected; amount = participants gives 1 paisa each", () => {
    for (const count of [2, 3, 10, 49, 50]) {
      const members = ids(count);
      rejects(() => split(count - 1, "equal", { participants: members }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
      const result = split(count, "equal", { participants: members });
      assert.deepEqual(result.shares.map((s) => s.memberId), members);
      assert.ok(result.shares.every((s) => s.shareMinor === 1));
      assert.deepEqual(result.warnings, []);
    }
  });

  test("₹0.01 for a single participant is accepted", () => {
    assert.deepEqual(split(1, "equal", { participants: ["A"] }).shares, [{ memberId: "A", shareMinor: 1 }]);
  });

  test("single participant gets everything", () => {
    assert.deepEqual(split(12345, "equal", { participants: ["A"] }).shares, [{ memberId: "A", shareMinor: 12345 }]);
  });

  test("maximum amount among 50 members", () => {
    const result = split(INR_MAX, "equal", { participants: ids(50) });
    assert.ok(result.shares.every((s) => s.shareMinor === 20_000_000));
  });

  test("maximum amount among 3 members", () => {
    assert.deepEqual(sharesOf(split(INR_MAX, "equal", { participants: ["A", "B", "C"] })), {
      A: 333_333_334,
      B: 333_333_333,
      C: 333_333_333,
    });
  });

  test("shares keep the order of the input", () => {
    assert.deepEqual(split(10, "equal", { participants: ["C", "A", "B"] }).shares.map((s) => s.memberId), ["C", "A", "B"]);
  });

  test("validation", () => {
    rejects(() => split(100, "equal", { participants: [] }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ids(51) }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ["A", "A"] }), "DUPLICATE_MEMBER");
    rejects(() => split(100, "equal", { participants: ["A", ""] }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ["A", "x y"] }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ["A", "a".repeat(65)] }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ["A", 7] }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: "A" }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", {}), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", { participants: ["A"], extra: 1 }), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", null), "VALIDATION_ERROR");
    rejects(() => split(100, "equal", ["A"]), "VALIDATION_ERROR");
  });
});

/* ================================================================== */
describe("exact split (§3.2)", () => {
  test("valid exact amounts are kept as entered", () => {
    assert.deepEqual(
      sharesOf(
        split(100000, "exact", {
          exact: [
            { memberId: "A", amountMinor: 40000 },
            { memberId: "B", amountMinor: 35000 },
            { memberId: "C", amountMinor: 25000 },
          ],
        })
      ),
      { A: 40000, B: 35000, C: 25000 }
    );
  });

  test("X-1 — ₹1,000 as 400.00 + 350.00 + 249.99 → rejected, 1 paisa short", () => {
    const error = rejects(
      () =>
        split(100000, "exact", {
          exact: [
            { memberId: "A", amountMinor: 40000 },
            { memberId: "B", amountMinor: 35000 },
            { memberId: "C", amountMinor: 24999 },
          ],
        }),
      "SPLIT_TOTAL_MISMATCH",
      422
    );
    assert.deepEqual(error.details, { expectedMinor: 100000, actualMinor: 99999, differenceMinor: -1 });
  });

  test("over by one paisa is rejected too", () => {
    const error = rejects(
      () => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 51 }, { memberId: "B", amountMinor: 50 }] }),
      "SPLIT_TOTAL_MISMATCH"
    );
    assert.equal(error.details.differenceMinor, 1);
  });

  test("a 0 share is rejected (edge case #4: deselect the member instead)", () => {
    rejects(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 100 }, { memberId: "B", amountMinor: 0 }] }), "INVALID_AMOUNT");
  });

  test("negative, fractional and oversized amounts are rejected", () => {
    for (const bad of [-1, 0.5, 1e10, NaN, "50", null]) {
      rejects(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: bad }] }), "INVALID_AMOUNT");
    }
  });

  test("one-paisa exact split", () => {
    assert.deepEqual(split(1, "exact", { exact: [{ memberId: "A", amountMinor: 1 }] }).shares, [{ memberId: "A", shareMinor: 1 }]);
  });

  test("maximum amount split exactly between 50 members", () => {
    const exact = ids(50).map((memberId) => ({ memberId, amountMinor: 20_000_000 }));
    assert.equal(split(INR_MAX, "exact", { exact }).shares.length, 50);
  });

  test("validation", () => {
    rejects(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 50 }, { memberId: "A", amountMinor: 50 }] }), "DUPLICATE_MEMBER");
    rejects(() => split(100, "exact", { exact: [{ memberId: "A" }] }), "VALIDATION_ERROR");
    rejects(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 100, shareMinor: 1 }] }), "VALIDATION_ERROR");
    rejects(() => split(100, "exact", { exact: [] }), "VALIDATION_ERROR");
  });
});

/* ================================================================== */
describe("percentage split (§3.3)", () => {
  const pct = (pairs) => ({ percent: pairs.map(([memberId, bps]) => ({ memberId, bps })) });

  test("P-1 — ₹99.99 at 50/50 → A 5000, B 4999", () => {
    assert.deepEqual(sharesOf(split(9999, "percentage", pct([["A", 5000], ["B", 5000]]))), { A: 5000, B: 4999 });
  });

  test("P-2 — ₹1,000 at 33.33/33.33/33.34 → 33330/33330/33340", () => {
    assert.deepEqual(sharesOf(split(100000, "percentage", pct([["A", 3333], ["B", 3333], ["C", 3334]]))), {
      A: 33330,
      B: 33330,
      C: 33340,
    });
  });

  test("percentage rounding: ₹100 at 33.33/33.33/33.34 → 3333/3333/3334", () => {
    assert.deepEqual(sharesOf(split(10000, "percentage", pct([["A", 3333], ["B", 3333], ["C", 3334]]))), {
      A: 3333,
      B: 3333,
      C: 3334,
    });
  });

  test("percentage rounding: ₹0.10 at 33.33/33.33/33.34 → remainders decide, then member id", () => {
    // exact: 3.333, 3.333, 3.334 → floors 3,3,3, leftover 1 → largest remainder is C
    assert.deepEqual(sharesOf(split(10, "percentage", pct([["A", 3333], ["B", 3333], ["C", 3334]]))), { A: 3, B: 3, C: 4 });
  });

  test("boundary basis points 1 and 9999", () => {
    assert.deepEqual(sharesOf(split(INR_MAX, "percentage", pct([["A", 1], ["B", 9999]]))), { A: 100_000, B: 999_900_000 });
    // 0.01% of ₹1 is 0.01 paisa → rejected (MS-1), never dropped
    const error = rejects(() => split(100, "percentage", pct([["A", 1], ["B", 9999]])), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", 422);
    assert.deepEqual(error.details, { amountMinor: 100, participantCount: 2, zeroShareMemberIds: ["A"] });
    // 0.01% needs at least ₹50 (exact 0.5 paisa, largest remainder) → A 1
    assert.deepEqual(sharesOf(split(5000, "percentage", pct([["A", 1], ["B", 9999]]))), { A: 1, B: 4999 });
    rejects(() => split(4999, "percentage", pct([["A", 1], ["B", 9999]])), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
  });

  test("0% means not participating (no warning)", () => {
    const result = split(1000, "percentage", pct([["A", 0], ["B", 10000]]));
    assert.deepEqual(sharesOf(result), { B: 1000 });
    assert.deepEqual(result.warnings, []);
  });

  test("totals other than exactly 100% are rejected, never normalised", () => {
    const short = rejects(() => split(1000, "percentage", pct([["A", 3333], ["B", 3333], ["C", 3333]])), "PERCENT_TOTAL_MISMATCH", 422);
    assert.deepEqual(short.details, { expectedBps: 10000, actualBps: 9999, differenceBps: -1 });
    rejects(() => split(1000, "percentage", pct([["A", 5000], ["B", 5001]])), "PERCENT_TOTAL_MISMATCH");
    rejects(() => split(1000, "percentage", pct([["A", 0], ["B", 0]])), "PERCENT_TOTAL_MISMATCH");
  });

  test("invalid basis points are rejected", () => {
    for (const bad of [-1, 10001, 33.33, "5000", null]) {
      rejects(() => split(1000, "percentage", pct([["A", bad], ["B", 5000]])), "INVALID_PERCENT");
    }
  });
});

/* ================================================================== */
describe("shares split — fractional shares to 0.01 (§3.4)", () => {
  const sh = (pairs) => ({ shares: pairs.map(([memberId, shareUnits]) => ({ memberId, shareUnits })) });

  test("S-1 — ₹1,000 rent, shares 2:1:1 → 50000/25000/25000", () => {
    assert.deepEqual(sharesOf(split(100000, "shares", sh([["A", 200], ["B", 100], ["C", 100]]))), { A: 50000, B: 25000, C: 25000 });
  });

  test("S-2 — ₹500, shares 1:1:1:4 → 7143/7143/7143/28571", () => {
    assert.deepEqual(sharesOf(split(50000, "shares", sh([["A", 100], ["B", 100], ["C", 100], ["D", 400]]))), {
      A: 7143,
      B: 7143,
      C: 7143,
      D: 28571,
    });
  });

  test("S-3 — ₹1,000, shares 1.5 / 1 / 0.5 → 50000/33333/16667", () => {
    assert.deepEqual(sharesOf(split(100000, "shares", sh([["A", 150], ["B", 100], ["C", 50]]))), { A: 50000, B: 33333, C: 16667 });
  });

  test("S-4 — ₹1,200, shares 1.5 : 1 : 1 : 0.5 → 45000/30000/30000/15000", () => {
    assert.deepEqual(sharesOf(split(120000, "shares", sh([["A", 150], ["B", 100], ["C", 100], ["D", 50]]))), {
      A: 45000,
      B: 30000,
      C: 30000,
      D: 15000,
    });
  });

  test("scaling all shares by 100 changes nothing (SH-4)", () => {
    const whole = split(50000, "shares", sh([["A", 1], ["B", 1], ["C", 1], ["D", 4]]));
    const scaled = split(50000, "shares", sh([["A", 100], ["B", 100], ["C", 100], ["D", 400]]));
    assert.deepEqual(whole.shares, scaled.shares);
  });

  test("boundary share units 1 (0.01 share) and 100000 (1000 shares)", () => {
    // W = 100001; 100001 × 1 / 100001 = 1 exactly; the rest is exact too
    assert.deepEqual(sharesOf(split(100001, "shares", sh([["A", 1], ["B", 100000]]))), { A: 1, B: 100000 });
    // ₹10 with 0.01 : 1000 shares → A's exact share is ≈ 0.01 paisa → rejected, not dropped
    const error = rejects(() => split(1000, "shares", sh([["A", 1], ["B", 100000]])), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.deepEqual(error.details, { amountMinor: 1000, participantCount: 2, zeroShareMemberIds: ["A"] });
  });

  test("weighted split rejected even though the amount exceeds the number of people (MS-3)", () => {
    // ₹1 among A 0.01 share, B 1, C 1: A's exact share 0.4975 paisa; the leftover paisa goes to a larger remainder
    const error = rejects(() => split(100, "shares", sh([["A", 1], ["B", 100], ["C", 100]])), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.deepEqual(error.details.zeroShareMemberIds, ["A"]);
    // ₹2 is enough: A 1, B 100, C 99 (or similar), all ≥ 1
    const ok = split(200, "shares", sh([["A", 1], ["B", 100], ["C", 100]]));
    assert.equal(ok.shares.length, 3);
    assert.ok(ok.shares.every((s) => s.shareMinor >= 1));
  });

  test("50 members with the maximum shares and the maximum amount", () => {
    const result = split(INR_MAX, "shares", { shares: ids(50).map((memberId) => ({ memberId, shareUnits: 100000 })) });
    assert.ok(result.shares.every((s) => s.shareMinor === 20_000_000));
  });

  test("0 shares means not participating", () => {
    const result = split(900, "shares", sh([["A", 0], ["B", 100], ["C", 200]]));
    assert.deepEqual(sharesOf(result), { B: 300, C: 600 });
    assert.deepEqual(result.warnings, []);
  });

  test("invalid share units are rejected", () => {
    for (const bad of [-1, 100001, 1.5, "100", null]) rejects(() => split(900, "shares", sh([["A", bad], ["B", 100]])), "INVALID_SHARE_UNITS");
    rejects(() => split(900, "shares", sh([["A", 0], ["B", 0]])), "INVALID_SHARE_UNITS");
  });
});

/* ================================================================== */
describe("itemized split with tax, service, tip and discount (§3.5)", () => {
  const dinner = {
    items: [
      { label: "Pizza", amountMinor: 60000, consumers: [{ memberId: "A" }, { memberId: "B" }] },
      { label: "Pasta", amountMinor: 35000, consumers: [{ memberId: "C" }] },
      { label: "Drinks", amountMinor: 30000, consumers: [{ memberId: "A" }, { memberId: "B" }, { memberId: "C" }] },
    ],
    adjustments: { taxMinor: 6250, serviceMinor: 0, tipMinor: 10000, discountMinor: 0 },
  };

  test("I-1 — dinner ₹1,412.50 → A 45200, B 45200, C 50850", () => {
    const result = split(141250, "itemized", dinner);
    assert.deepEqual(sharesOf(result), { A: 45200, B: 45200, C: 50850 });
    assert.equal(result.details.itemsMinor, 125000);
    assert.equal(result.details.adjustmentMinor, 16250);
    assert.deepEqual(
      result.details.members.map((m) => [m.memberId, m.subtotalMinor, m.adjustmentMinor]),
      [["A", 40000, 5200], ["B", 40000, 5200], ["C", 45000, 5850]]
    );
  });

  test("no adjustments → shares equal item subtotals", () => {
    const result = split(125000, "itemized", { items: dinner.items });
    assert.deepEqual(sharesOf(result), { A: 40000, B: 40000, C: 45000 });
  });

  test("tax and tip are distributed in proportion to subtotals", () => {
    // subtotals 100 / 200; tax 10, tip 20 → extra 30 split 10 / 20
    const result = split(330, "itemized", {
      items: [
        { label: "Tea", amountMinor: 100, consumers: [{ memberId: "A" }] },
        { label: "Cake", amountMinor: 200, consumers: [{ memberId: "B" }] },
      ],
      adjustments: { taxMinor: 10, tipMinor: 20 },
    });
    assert.deepEqual(sharesOf(result), { A: 110, B: 220 });
  });

  test("rounding of tax uses largest remainder and member-id tie-break", () => {
    // subtotals 1/1/1, tax 2 → A 1, B 1, C 0 extra
    const result = split(5, "itemized", {
      items: [{ label: "Sweets", amountMinor: 3, consumers: [{ memberId: "C" }, { memberId: "B" }, { memberId: "A" }] }],
      adjustments: { taxMinor: 2 },
    });
    assert.deepEqual(sharesOf(result), { A: 2, B: 2, C: 1 });
  });

  test("discount reduces shares proportionally and never below 0", () => {
    const result = split(250, "itemized", {
      items: [
        { label: "Main", amountMinor: 300, consumers: [{ memberId: "A" }] },
        { label: "Side", amountMinor: 100, consumers: [{ memberId: "B" }] },
      ],
      adjustments: { discountMinor: 150 },
    });
    assert.deepEqual(sharesOf(result), { A: 187, B: 63 });
    assert.deepEqual(result.details.members.map((m) => m.adjustmentMinor), [-113, -37]);
  });

  test("discount leaving one paisa for two people → rejected, nobody dropped", () => {
    // subtotals 50/50, E = −99 → deductions 50/49 (tie: the extra paisa goes to A) → A would be 0
    const error = rejects(
      () =>
        split(1, "itemized", {
          items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }, { memberId: "B" }] }],
          adjustments: { taxMinor: 10, discountMinor: 109 },
        }),
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS"
    );
    assert.deepEqual(error.details, { amountMinor: 1, participantCount: 2, zeroShareMemberIds: ["A"] });
  });

  test("discount leaving one paisa per person is accepted", () => {
    const result = split(2, "itemized", {
      items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }, { memberId: "B" }] }],
      adjustments: { discountMinor: 98 },
    });
    assert.deepEqual(sharesOf(result), { A: 1, B: 1 });
  });

  test("a 1-paisa item shared by two → rejected even when the bill is large (MS-3)", () => {
    const error = rejects(
      () =>
        split(50001, "itemized", {
          items: [
            { label: "Pizza", amountMinor: 50000, consumers: [{ memberId: "A" }] },
            { label: "Chutney", amountMinor: 1, consumers: [{ memberId: "A" }, { memberId: "B" }] },
          ],
        }),
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS"
    );
    assert.deepEqual(error.details.zeroShareMemberIds, ["B"]);
    // Tax is proportional to item subtotals, so a 0 subtotal also gets 0 tax: adding tax does not help
    const withTax = rejects(
      () =>
        split(55001, "itemized", {
          items: [
            { label: "Pizza", amountMinor: 50000, consumers: [{ memberId: "A" }] },
            { label: "Chutney", amountMinor: 1, consumers: [{ memberId: "B" }, { memberId: "A" }] },
          ],
          adjustments: { taxMinor: 5000 },
        }),
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS"
    );
    assert.deepEqual(withTax.details.zeroShareMemberIds, ["B"]);
    // a 2-paisa item shared by two gives each 1 paisa → accepted
    assert.deepEqual(
      sharesOf(
        split(50002, "itemized", {
          items: [
            { label: "Pizza", amountMinor: 50000, consumers: [{ memberId: "A" }] },
            { label: "Chutney", amountMinor: 2, consumers: [{ memberId: "A" }, { memberId: "B" }] },
          ],
        })
      ),
      { A: 50001, B: 1 }
    );
  });

  test("minimum share with each adjustment kind: tax, service, tip never rescue a 0 subtotal; discount can cause a 0 share", () => {
    // Chutney ₹0.01 shared by A and B → A 1, B 0 subtotal (tie-break). Charges are proportional to subtotals.
    const items = [
      { label: "Pizza", amountMinor: 50000, consumers: [{ memberId: "A" }] },
      { label: "Chutney", amountMinor: 1, consumers: [{ memberId: "A" }, { memberId: "B" }] },
    ];
    for (const key of ["taxMinor", "serviceMinor", "tipMinor"]) {
      const error = rejects(() => split(50001 + 5000, "itemized", { items, adjustments: { [key]: 5000 } }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
      assert.deepEqual(error.details.zeroShareMemberIds, ["B"], key);
    }
    const all = rejects(
      () => split(50001 + 6000 - 500, "itemized", { items, adjustments: { taxMinor: 2500, serviceMinor: 1000, tipMinor: 2500, discountMinor: 500 } }),
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS"
    );
    assert.deepEqual(all.details, { amountMinor: 55501, participantCount: 2, zeroShareMemberIds: ["B"] });

    // Subtotals A 1, B 999 (₹10 bill). Each charge alone keeps both ≥ 1; a discount of 1 removes A's only paisa.
    const twoPeople = [
      { label: "Tea", amountMinor: 1, consumers: [{ memberId: "A" }] },
      { label: "Meal", amountMinor: 999, consumers: [{ memberId: "B" }] },
    ];
    for (const key of ["taxMinor", "serviceMinor", "tipMinor"]) {
      const result = split(1100, "itemized", { items: twoPeople, adjustments: { [key]: 100 } });
      assert.deepEqual(sharesOf(result), { A: 1, B: 1099 }, key); // A's 0.1 paisa of the charge rounds to 0
      assert.deepEqual(result.details.members.map((m) => m.adjustmentMinor), [0, 100], key);
    }
    // discount 1: exact deductions A 0.001, B 0.999 → B's larger remainder takes it → A keeps 1
    assert.deepEqual(sharesOf(split(999, "itemized", { items: twoPeople, adjustments: { discountMinor: 1 } })), { A: 1, B: 998 });
    // discount 999: A's exact deduction 0.999 → A would be 0 → rejected
    const discount = rejects(() => split(1, "itemized", { items: twoPeople, adjustments: { discountMinor: 999 } }), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.deepEqual(discount.details.zeroShareMemberIds, ["A"]);
    // charges and discount combined into one adjustment (IP-2): tax 300 + service 100 + tip 100 − discount 500 = 0
    const netZero = split(1000, "itemized", { items: twoPeople, adjustments: { taxMinor: 300, serviceMinor: 100, tipMinor: 100, discountMinor: 500 } });
    assert.deepEqual(sharesOf(netZero), { A: 1, B: 999 });
    assert.deepEqual(netZero.details.members.map((m) => m.adjustmentMinor), [0, 0]);
  });

  test("a consumer with 0 share units on every item is not a participant", () => {
    const result = split(100, "itemized", {
      items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }, { memberId: "B", shareUnits: 0 }] }],
    });
    assert.deepEqual(sharesOf(result), { A: 100 });
    assert.deepEqual(result.details.members.map((m) => m.memberId), ["A"]);
  });

  test("weighted consumers inside an item (fractional shares)", () => {
    const result = split(1000, "itemized", {
      items: [{ label: "Bottle", amountMinor: 1000, consumers: [{ memberId: "A", shareUnits: 150 }, { memberId: "B", shareUnits: 50 }] }],
    });
    assert.deepEqual(sharesOf(result), { A: 750, B: 250 });
  });

  test("100 items (maximum)", () => {
    const items = Array.from({ length: 100 }, (_, i) => ({
      label: `Item ${i + 1}`,
      amountMinor: 101 + i,
      consumers: [{ memberId: "A" }, { memberId: "B" }, { memberId: "C" }],
    }));
    const total = items.reduce((sum, item) => sum + item.amountMinor, 0) + 999;
    const result = split(total, "itemized", { items, adjustments: { tipMinor: 999 } });
    assert.equal(result.shares.reduce((sum, s) => sum + s.shareMinor, 0), total);
    rejects(() => split(total, "itemized", { items: [...items, items[0]], adjustments: { tipMinor: 999 } }), "VALIDATION_ERROR");
  });

  test("ITEMIZED_TOTAL_MISMATCH when items + adjustments ≠ amount", () => {
    const error = rejects(() => split(141251, "itemized", dinner), "ITEMIZED_TOTAL_MISMATCH", 422);
    assert.equal(error.details.expectedMinor, 141251);
    assert.equal(error.details.actualMinor, 141250);
    assert.equal(error.details.differenceMinor, -1);
  });

  test("DISCOUNT_TOO_LARGE when the discount exceeds items plus charges", () => {
    rejects(
      () =>
        split(1, "itemized", {
          items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }] }],
          adjustments: { taxMinor: 5, discountMinor: 106 },
        }),
      "DISCOUNT_TOO_LARGE"
    );
  });

  test("ITEM_WITHOUT_CONSUMER", () => {
    rejects(() => split(100, "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [] }] }), "ITEM_WITHOUT_CONSUMER");
    rejects(
      () => split(100, "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A", shareUnits: 0 }] }] }),
      "ITEM_WITHOUT_CONSUMER"
    );
  });

  test("item and adjustment validation", () => {
    const item = (overrides) => ({ items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }], ...overrides }] });
    rejects(() => split(100, "itemized", item({ amountMinor: 0 })), "INVALID_AMOUNT");
    rejects(() => split(100, "itemized", item({ amountMinor: 99.5 })), "INVALID_AMOUNT");
    rejects(() => split(100, "itemized", item({ label: "" })), "VALIDATION_ERROR");
    rejects(() => split(100, "itemized", item({ label: "   " })), "VALIDATION_ERROR");
    rejects(() => split(100, "itemized", item({ label: "x".repeat(101) })), "VALIDATION_ERROR");
    rejects(() => split(100, "itemized", item({ consumers: [{ memberId: "A" }, { memberId: "A" }] })), "DUPLICATE_MEMBER");
    rejects(() => split(100, "itemized", item({ consumers: [{ memberId: "A", shareUnits: 100001 }] })), "INVALID_SHARE_UNITS");
    rejects(() => split(100, "itemized", item({ price: 1 })), "VALIDATION_ERROR");
    rejects(() => split(100, "itemized", { ...item({}), adjustments: { taxMinor: -1 } }), "INVALID_AMOUNT");
    rejects(() => split(100, "itemized", { ...item({}), adjustments: { taxMinor: 0.5 } }), "INVALID_AMOUNT");
    rejects(() => split(100, "itemized", { ...item({}), adjustments: { vatMinor: 1 } }), "VALIDATION_ERROR");
    rejects(() => split(100, "itemized", { items: [] }), "VALIDATION_ERROR");
  });

  test("at most 50 distinct people across items", () => {
    const people = ids(51);
    const items = [
      { label: "A", amountMinor: 1000, consumers: people.slice(0, 50).map((memberId) => ({ memberId })) },
      { label: "B", amountMinor: 1000, consumers: [{ memberId: people[50] }] },
    ];
    rejects(() => split(2000, "itemized", { items }), "VALIDATION_ERROR");
  });
});

/* ================================================================== */
describe("payers and nets (§4, §5.1)", () => {
  test("M-1 — ₹3,000 hotel; A paid 2,000, B 1,000; equal A/B/C → A +100000, B 0, C −100000", () => {
    const result = computeExpense({
      amountMinor: 300000,
      currency: "INR",
      payers: [
        { memberId: "A", paidMinor: 200000 },
        { memberId: "B", paidMinor: 100000 },
      ],
      splitMethod: "equal",
      splitInput: { participants: ["A", "B", "C"] },
    });
    assert.deepEqual(
      result.nets.map((n) => [n.memberId, n.netMinor]),
      [["A", 100000], ["B", 0], ["C", -100000]]
    );
  });

  test("payer who isn't a participant (edge case #2)", () => {
    const result = computeExpense({
      amountMinor: 1000,
      currency: "INR",
      payers: [{ memberId: "P", paidMinor: 1000 }],
      splitMethod: "equal",
      splitInput: { participants: ["A", "B"] },
    });
    assert.deepEqual(result.nets.map((n) => [n.memberId, n.netMinor]), [["A", -500], ["B", -500], ["P", 1000]]);
  });

  test("payer is the only participant → net 0 and a warning (edge case #1)", () => {
    const result = computeExpense({
      amountMinor: 1000,
      currency: "INR",
      payers: [{ memberId: "A", paidMinor: 1000 }],
      splitMethod: "equal",
      splitInput: { participants: ["A"] },
    });
    assert.deepEqual(result.nets, [{ memberId: "A", paidMinor: 1000, shareMinor: 1000, netMinor: 0 }]);
    assert.equal(result.warnings[0].code, "ONLY_PAYER_PARTICIPATES");
  });

  test("ten payers (maximum) with an itemized split", () => {
    const payers = ids(10, "p").map((memberId) => ({ memberId, paidMinor: 14125 }));
    const result = computeExpense({
      amountMinor: 141250,
      currency: "INR",
      payers,
      splitMethod: "itemized",
      splitInput: {
        items: [{ label: "All", amountMinor: 125000, consumers: [{ memberId: "A" }, { memberId: "B" }, { memberId: "C" }] }],
        adjustments: { taxMinor: 6250, tipMinor: 10000 },
      },
    });
    assert.equal(result.nets.reduce((sum, n) => sum + n.netMinor, 0), 0);
    assert.equal(result.nets.length, 13);
  });

  test("PAYER_TOTAL_MISMATCH", () => {
    const error = rejects(
      () => validatePayers([{ memberId: "A", paidMinor: 600 }, { memberId: "B", paidMinor: 399 }], 1000, "INR"),
      "PAYER_TOTAL_MISMATCH",
      422
    );
    assert.deepEqual(error.details, { expectedMinor: 1000, actualMinor: 999, differenceMinor: -1 });
  });

  test("payer validation", () => {
    rejects(() => validatePayers([], 1000, "INR"), "VALIDATION_ERROR");
    rejects(() => validatePayers(ids(11).map((memberId) => ({ memberId, paidMinor: 1 })), 11, "INR"), "VALIDATION_ERROR");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 500 }, { memberId: "A", paidMinor: 500 }], 1000, "INR"), "DUPLICATE_MEMBER");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 0 }, { memberId: "B", paidMinor: 1000 }], 1000, "INR"), "INVALID_AMOUNT");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 1000.5 }], 1000, "INR"), "INVALID_AMOUNT");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 1000, note: "x" }], 1000, "INR"), "VALIDATION_ERROR");
    rejects(() => validatePayers({ memberId: "A", paidMinor: 1000 }, 1000, "INR"), "VALIDATION_ERROR");
  });

  test("split payment equally between payers", () => {
    assert.deepEqual(splitPaymentEqually(1000, ["B", "A", "C"], "INR").payers, [
      { memberId: "B", paidMinor: 333 },
      { memberId: "A", paidMinor: 334 },
      { memberId: "C", paidMinor: 333 },
    ]);
    rejects(() => splitPaymentEqually(1000, ["A", "A"], "INR"), "DUPLICATE_MEMBER");
  });

  test("equal payer split: ₹0.01 between two payers → rejected, no payer dropped (PY-3)", () => {
    const error = rejects(() => splitPaymentEqually(1, ["B", "A"], "INR"), "AMOUNT_TOO_SMALL_FOR_PAYERS", 422);
    assert.deepEqual(error.details, { amountMinor: 1, payerCount: 2, minimumAmountMinor: 2 });
  });

  test("equal payer split boundaries: amount = payers − 1 rejected, amount = payers gives 1 paisa each", () => {
    for (const count of [2, 3, 10]) {
      const payerIds = ids(count, "p");
      rejects(() => splitPaymentEqually(count - 1, payerIds, "INR"), "AMOUNT_TOO_SMALL_FOR_PAYERS");
      const { payers, warnings } = splitPaymentEqually(count, payerIds, "INR");
      assert.deepEqual(payers, payerIds.map((memberId) => ({ memberId, paidMinor: 1 })));
      assert.deepEqual(warnings, []);
      assert.deepEqual(validatePayers(payers, count, "INR"), payers);
    }
    rejects(() => splitPaymentEqually(1000, ids(11, "p"), "INR"), "VALIDATION_ERROR");
  });

  test("explicit unequal payer contributions: accepted only when each ≥ 1 paisa and Σ = amount (PY-4)", () => {
    assert.deepEqual(validatePayers([{ memberId: "A", paidMinor: 1 }, { memberId: "B", paidMinor: 999 }], 1000, "INR"), [
      { memberId: "A", paidMinor: 1 },
      { memberId: "B", paidMinor: 999 },
    ]);
    // ₹0.02 paid as 1 + 1 by two people is fine; ₹0.01 can't be paid by two people at all
    assert.equal(validatePayers([{ memberId: "A", paidMinor: 1 }, { memberId: "B", paidMinor: 1 }], 2, "INR").length, 2);
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 1 }, { memberId: "B", paidMinor: 0 }], 1, "INR"), "INVALID_AMOUNT");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 2 }, { memberId: "B", paidMinor: -1 }], 1, "INR"), "INVALID_AMOUNT");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 1 }, { memberId: "B", paidMinor: 1 }], 1, "INR"), "PAYER_TOTAL_MISMATCH");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 500 }, { memberId: "B", paidMinor: 499 }], 1000, "INR"), "PAYER_TOTAL_MISMATCH");
    rejects(() => validatePayers([{ memberId: "A", paidMinor: 500.5 }, { memberId: "B", paidMinor: 499.5 }], 1000, "INR"), "INVALID_AMOUNT");
  });

  test("computeNets merges a member who paid and participated", () => {
    assert.deepEqual(
      computeNets([{ memberId: "A", paidMinor: 900 }], [{ memberId: "A", shareMinor: 300 }, { memberId: "B", shareMinor: 600 }]),
      [
        { memberId: "A", paidMinor: 900, shareMinor: 300, netMinor: 600 },
        { memberId: "B", paidMinor: 0, shareMinor: 600, netMinor: -600 },
      ]
    );
  });
});

/* ================================================================== */
describe("computeExpense — whole-expense validation", () => {
  const base = {
    amountMinor: 1000,
    currency: "INR",
    payers: [{ memberId: "A", paidMinor: 1000 }],
    splitMethod: "equal",
    splitInput: { participants: ["A", "B"] },
  };

  test("amount limits: 1 paisa and ₹1 crore accepted; 0, negatives, fractions and above max rejected", () => {
    assert.equal(
      computeExpense({ ...base, amountMinor: 1, payers: [{ memberId: "A", paidMinor: 1 }], splitInput: { participants: ["A"] } }).shares.length,
      1
    );
    assert.equal(computeExpense({ ...base, amountMinor: INR_MAX, payers: [{ memberId: "A", paidMinor: INR_MAX }] }).shares.length, 2);
    for (const bad of [0, -1, 0.5, INR_MAX + 1, Number.MAX_SAFE_INTEGER, NaN, "1000", null, 1000n]) {
      rejects(() => computeExpense({ ...base, amountMinor: bad }), "INVALID_AMOUNT");
    }
  });

  test("unknown split method and unknown fields are rejected", () => {
    rejects(() => computeExpense({ ...base, splitMethod: "random" }), "VALIDATION_ERROR");
    rejects(() => computeExpense({ ...base, splitMethod: "__proto__" }), "VALIDATION_ERROR");
    rejects(() => computeExpense({ ...base, shares: [] }), "VALIDATION_ERROR");
    rejects(() => computeExpense({ ...base, payers: undefined }), "VALIDATION_ERROR");
    rejects(() => computeExpense(null), "VALIDATION_ERROR");
  });

  test("currency must be enabled", () => {
    rejects(() => computeExpense({ ...base, currency: "JPY" }), "CURRENCY_NOT_ENABLED");
  });

  test("₹0.01 split between two participants is rejected for the whole expense (MS-1)", () => {
    const error = rejects(
      () => computeExpense({ ...base, amountMinor: 1, payers: [{ memberId: "A", paidMinor: 1 }] }),
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS",
      422
    );
    assert.deepEqual(error.details.zeroShareMemberIds, ["B"]);
  });

  test("regression: no successful result ever contains a zero share or a dropped participant", () => {
    const cases = [
      { splitMethod: "equal", splitInput: { participants: ["A", "B", "C"] } },
      { splitMethod: "shares", splitInput: { shares: [{ memberId: "A", shareUnits: 1 }, { memberId: "B", shareUnits: 100000 }] } },
      { splitMethod: "percentage", splitInput: { percent: [{ memberId: "A", bps: 1 }, { memberId: "B", bps: 9999 }] } },
    ];
    for (const { splitMethod, splitInput } of cases) {
      for (let amountMinor = 1; amountMinor <= 6000; amountMinor += 1) {
        let result;
        try {
          result = computeExpense({ amountMinor, currency: "INR", payers: [{ memberId: "A", paidMinor: amountMinor }], splitMethod, splitInput });
        } catch (error) {
          assert.equal(error.code, "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", `${splitMethod} ${amountMinor}`);
          continue;
        }
        const included =
          splitMethod === "equal" ? splitInput.participants : (splitInput.shares || splitInput.percent).map((e) => e.memberId);
        assert.deepEqual(result.shares.map((s) => s.memberId), included, `${splitMethod} ${amountMinor}`);
        assert.ok(result.shares.every((s) => s.shareMinor >= 1));
        assert.ok(result.warnings.every((w) => !/^ZERO_/.test(w.code)));
      }
    }
  });

  test("the result is deterministic and does not mutate the input", () => {
    const input = JSON.parse(JSON.stringify(base));
    const first = computeExpense(input);
    assert.deepEqual(input, base);
    for (let i = 0; i < 20; i += 1) assert.deepEqual(computeExpense(input), first);
  });
});

/* ================================================================== */
describe("assertClientSharesMatch (SPLIT_RECALCULATION_MISMATCH)", () => {
  const server = [
    { memberId: "A", shareMinor: 3334 },
    { memberId: "B", shareMinor: 3333 },
    { memberId: "C", shareMinor: 3333 },
  ];

  test("matching shares in any order pass; explicit zeros are allowed", () => {
    assert.equal(assertClientSharesMatch(server, [...server].reverse()), true);
    assert.equal(assertClientSharesMatch(server, [...server, { memberId: "D", shareMinor: 0 }]), true);
  });

  test("a one-paisa difference is rejected", () => {
    const error = rejects(
      () => assertClientSharesMatch(server, [
        { memberId: "A", shareMinor: 3333 },
        { memberId: "B", shareMinor: 3334 },
        { memberId: "C", shareMinor: 3333 },
      ]),
      "SPLIT_RECALCULATION_MISMATCH",
      422
    );
    assert.deepEqual(error.details.differences, [
      { memberId: "A", expectedMinor: 3334, clientMinor: 3333 },
      { memberId: "B", expectedMinor: 3333, clientMinor: 3334 },
    ]);
  });

  test("missing members and malformed entries are rejected", () => {
    rejects(() => assertClientSharesMatch(server, server.slice(0, 2)), "SPLIT_RECALCULATION_MISMATCH");
    rejects(() => assertClientSharesMatch(server, [{ memberId: "A", shareMinor: 33.34 }]), "VALIDATION_ERROR");
    rejects(() => assertClientSharesMatch(server, [...server, server[0]]), "DUPLICATE_MEMBER");
  });
});

/* ================================================================== */
describe("errors", () => {
  test("SplitError carries status, code and details; financial errors are 422, shape errors 400", () => {
    const shape = rejects(() => split(100, "equal", { participants: "A" }), "VALIDATION_ERROR", 400);
    assert.equal(shape.details.fields[0].field, "splitInput.participants");
    const financial = rejects(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 99 }] }), "SPLIT_TOTAL_MISMATCH", 422);
    assert.ok(financial instanceof Error);
    assert.equal(financial.name, "SplitError");
  });

  test("every financial validation code the engine owns is reachable", () => {
    // MEMBER_NOT_IN_GROUP, MEMBER_INACTIVE, CURRENCY_MISMATCH and INVALID_DATE need group
    // data and are checked by the expense service in a later phase.
    const reached = new Set();
    const tryCode = (fn) => {
      try {
        fn();
      } catch (error) {
        reached.add(error.code);
      }
    };
    tryCode(() => parseMoney("x"));
    tryCode(() => parseMoney("0"));
    tryCode(() => split(100, "exact", { exact: [{ memberId: "A", amountMinor: 99 }] }));
    tryCode(() => validatePayers([{ memberId: "A", paidMinor: 99 }], 100, "INR"));
    tryCode(() => split(100, "percentage", { percent: [{ memberId: "A", bps: 9999 }] }));
    tryCode(() => split(100, "percentage", { percent: [{ memberId: "A", bps: 10001 }] }));
    tryCode(() => split(100, "itemized", { items: [{ label: "X", amountMinor: 99, consumers: [{ memberId: "A" }] }] }));
    tryCode(() => split(100, "shares", { shares: [{ memberId: "A", shareUnits: 0 }] }));
    tryCode(() => split(1, "itemized", { items: [{ label: "X", amountMinor: 99, consumers: [{ memberId: "A" }] }], adjustments: { discountMinor: 100 } }));
    tryCode(() => split(100, "equal", { participants: ["A", "A"] }));
    tryCode(() => split(100, "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [] }] }));
    tryCode(() => requireEnabledCurrency("JPY"));
    tryCode(() => assertClientSharesMatch([{ memberId: "A", shareMinor: 1 }], []));
    tryCode(() => split(100, "equal", {}));
    tryCode(() => split(1, "equal", { participants: ["A", "B"] }));
    tryCode(() => splitPaymentEqually(1, ["A", "B"], "INR"));
    for (const code of [
      "INVALID_AMOUNT",
      "AMOUNT_OUT_OF_RANGE",
      "SPLIT_TOTAL_MISMATCH",
      "PAYER_TOTAL_MISMATCH",
      "PERCENT_TOTAL_MISMATCH",
      "INVALID_PERCENT",
      "ITEMIZED_TOTAL_MISMATCH",
      "INVALID_SHARE_UNITS",
      "DISCOUNT_TOO_LARGE",
      "DUPLICATE_MEMBER",
      "ITEM_WITHOUT_CONSUMER",
      "CURRENCY_NOT_ENABLED",
      "SPLIT_RECALCULATION_MISMATCH",
      "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS",
      "AMOUNT_TOO_SMALL_FOR_PAYERS",
      "VALIDATION_ERROR",
    ]) {
      assert.ok(reached.has(code), `${code} was not produced`);
    }
  });
});

/* ================================================================== */
/* Phase 4 — pairwise balance breakdown and suggested payments         */
/* (financial rules §5.4, §6; phase-4 plan §2–§3)                      */
/* ================================================================== */

const { simplify, nettedPairs, entryFromNets } = engine;
const simplification = require("../../src/services/split/engine/simplify");

/** Runs expenses through the engine exactly as the ledger posts them: balances + all edges. */
const ledgerOf = (expenses) => {
  const balances = new Map();
  const edges = [];
  for (const input of expenses) {
    const { postings, edges: entryEdges } = entryFromNets(computeExpense({ currency: "INR", ...input }).nets);
    for (const p of postings) balances.set(p.memberId, (balances.get(p.memberId) || 0) + p.deltaMinor);
    edges.push(...entryEdges);
  }
  return { balances: [...balances].map(([memberId, balanceMinor]) => ({ memberId, balanceMinor })), edges };
};

const balanceMap = (balances) => Object.fromEntries(balances.map((b) => [b.memberId, b.balanceMinor]));

/** Σ incoming − Σ outgoing per member (plain object; amounts here are small). */
const flows = (transfers) => {
  const out = {};
  for (const t of transfers) {
    out[t.to] = (out[t.to] || 0) + t.amountMinor;
    out[t.from] = (out[t.from] || 0) - t.amountMinor;
  }
  return out;
};

const nonZero = (object) => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== 0));

describe("suggested payments — simplify (financial rules §6)", () => {
  test("SIM-1: A owes B ₹100, B owes C ₹100 → A pays C ₹100", () => {
    const balances = [
      { memberId: "A", balanceMinor: -10000 },
      { memberId: "B", balanceMinor: 0 },
      { memberId: "C", balanceMinor: 10000 },
    ];
    assert.deepEqual(simplify(balances), [{ from: "A", to: "C", amountMinor: 10000 }]);
    assert.deepEqual(
      nettedPairs([
        { from: "A", to: "B", amountMinor: 10000 },
        { from: "B", to: "C", amountMinor: 10000 },
      ]),
      [
        { from: "A", to: "B", amountMinor: 10000 },
        { from: "B", to: "C", amountMinor: 10000 },
      ]
    );
  });

  test("WE-1: multiple payers — pairwise breakdown vs suggested payments", () => {
    const { balances, edges } = ledgerOf([
      // Dinner ₹900: A paid 600, B paid 300, equal A/B/C → nets A +300, B 0, C −300
      {
        amountMinor: 90000,
        payers: [
          { memberId: "A", paidMinor: 60000 },
          { memberId: "B", paidMinor: 30000 },
        ],
        splitMethod: "equal",
        splitInput: { participants: ["A", "B", "C"] },
      },
      // Taxi ₹600: C paid, equal B/C → nets C +300, B −300
      { amountMinor: 60000, payers: [{ memberId: "C", paidMinor: 60000 }], splitMethod: "equal", splitInput: { participants: ["B", "C"] } },
    ]);
    assert.deepEqual(nonZero(balanceMap(balances)), { A: 30000, B: -30000 });
    assert.deepEqual(nettedPairs(edges), [
      { from: "B", to: "C", amountMinor: 30000 },
      { from: "C", to: "A", amountMinor: 30000 },
    ]);
    assert.deepEqual(simplify(balances), [{ from: "B", to: "A", amountMinor: 30000 }]);
  });

  test("WE-2: equal amounts — ties are broken by member id, never the other valid outcome", () => {
    const balances = [
      { memberId: "D", balanceMinor: -10000 },
      { memberId: "B", balanceMinor: 10000 },
      { memberId: "C", balanceMinor: -10000 },
      { memberId: "A", balanceMinor: 10000 },
    ];
    const expected = [
      { from: "C", to: "A", amountMinor: 10000 },
      { from: "D", to: "B", amountMinor: 10000 },
    ];
    assert.deepEqual(simplify(balances), expected);
    assert.deepEqual(simplify([...balances].reverse()), expected);
    assert.deepEqual(simplification.loopOnly(balances), expected);
  });

  test("WE-3 / SIM-2: three creditors — exact-match pass gives 3 payments where the loop alone gives 4", () => {
    const balances = [
      { memberId: "A", balanceMinor: 20000 },
      { memberId: "B", balanceMinor: 20000 },
      { memberId: "C", balanceMinor: -30000 },
      { memberId: "D", balanceMinor: -40000 },
      { memberId: "E", balanceMinor: 30000 },
    ];
    assert.deepEqual(simplification.loopOnly(balances), [
      { from: "D", to: "E", amountMinor: 30000 },
      { from: "C", to: "A", amountMinor: 20000 },
      { from: "C", to: "B", amountMinor: 10000 },
      { from: "D", to: "B", amountMinor: 10000 },
    ]);
    assert.deepEqual(simplify(balances), [
      { from: "C", to: "E", amountMinor: 30000 },
      { from: "D", to: "A", amountMinor: 20000 },
      { from: "D", to: "B", amountMinor: 20000 },
    ]);
  });

  test("WE-4: one-paisa boundary — the extra paisa is visible and exact in every view", () => {
    const equalAll = (payer) => ({
      amountMinor: 10000,
      payers: [{ memberId: payer, paidMinor: 10000 }],
      splitMethod: "equal",
      splitInput: { participants: ["A", "B", "C"] },
    });
    // each expense: A 3334, B 3333, C 3333 (extra paisa to the lowest id, E-1)
    const { balances, edges } = ledgerOf([equalAll("A"), equalAll("B")]);
    assert.deepEqual(balanceMap(balances), { A: 3332, B: 3334, C: -6666 });
    const pairs = nettedPairs(edges);
    assert.deepEqual(pairs, [
      { from: "C", to: "A", amountMinor: 3333 },
      { from: "C", to: "B", amountMinor: 3333 },
      { from: "A", to: "B", amountMinor: 1 },
    ]);
    assert.deepEqual(flows(pairs), balanceMap(balances));
    assert.deepEqual(simplify(balances), [
      { from: "C", to: "B", amountMinor: 3334 },
      { from: "C", to: "A", amountMinor: 3332 },
    ]);
  });

  test("WE-5: a zero-balance former member appears in the pairwise breakdown but never in suggested payments", () => {
    const { balances, edges } = ledgerOf([
      { amountMinor: 10000, payers: [{ memberId: "A", paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: "C", amountMinor: 10000 }] } },
      { amountMinor: 10000, payers: [{ memberId: "B", paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: "A", amountMinor: 10000 }] } },
    ]);
    assert.deepEqual(balanceMap(balances), { A: 0, B: 10000, C: -10000 });
    assert.deepEqual(nettedPairs(edges), [
      { from: "A", to: "B", amountMinor: 10000 },
      { from: "C", to: "A", amountMinor: 10000 },
    ]);
    const suggested = simplify(balances);
    assert.deepEqual(suggested, [{ from: "C", to: "B", amountMinor: 10000 }]);
    assert.ok(suggested.every((t) => t.from !== "A" && t.to !== "A"));
  });

  test("all five split methods with multiple payers: breakdown and suggestions both reproduce every balance", () => {
    const { balances, edges } = ledgerOf([
      {
        amountMinor: 141250,
        payers: [
          { memberId: "A", paidMinor: 100000 },
          { memberId: "D", paidMinor: 41250 },
        ],
        splitMethod: "itemized",
        splitInput: {
          items: [
            { label: "Pizza", amountMinor: 60000, consumers: [{ memberId: "A" }, { memberId: "B" }] },
            { label: "Pasta", amountMinor: 35000, consumers: [{ memberId: "C" }] },
            { label: "Drinks", amountMinor: 30000, consumers: [{ memberId: "A" }, { memberId: "B" }, { memberId: "C", shareUnits: 150 }] },
          ],
          adjustments: { taxMinor: 6250, serviceMinor: 0, tipMinor: 12000, discountMinor: 2000 },
        },
      },
      { amountMinor: 9999, payers: [{ memberId: "B", paidMinor: 9999 }], splitMethod: "percentage", splitInput: { percent: [{ memberId: "A", bps: 5000 }, { memberId: "E", bps: 5000 }] } },
      { amountMinor: 100000, payers: [{ memberId: "C", paidMinor: 1 }, { memberId: "E", paidMinor: 99999 }], splitMethod: "shares", splitInput: { shares: [{ memberId: "A", shareUnits: 150 }, { memberId: "B", shareUnits: 100 }, { memberId: "D", shareUnits: 50 }] } },
      { amountMinor: 10000, payers: [{ memberId: "A", paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: "B", amountMinor: 4000 }, { memberId: "C", amountMinor: 3500 }, { memberId: "E", amountMinor: 2500 }] } },
      { amountMinor: 1001, payers: [{ memberId: "D", paidMinor: 500 }, { memberId: "E", paidMinor: 501 }], splitMethod: "equal", splitInput: { participants: ["A", "B", "C", "D", "E"] } },
    ]);
    const expected = nonZero(balanceMap(balances));
    assert.equal(Object.values(balanceMap(balances)).reduce((a, b) => a + b, 0), 0, "B-1");
    assert.deepEqual(nonZero(flows(nettedPairs(edges))), expected, "B-2: pairwise breakdown reconciles");
    const suggested = simplify(balances);
    assert.deepEqual(nonZero(flows(suggested)), expected, "suggestions preserve every balance");
    assert.ok(suggested.length <= Object.keys(expected).length - 1);
    assert.ok(suggested.every((t) => Number.isSafeInteger(t.amountMinor) && t.amountMinor > 0 && t.from !== t.to));
  });

  test("empty and all-zero balances give no suggestions", () => {
    assert.deepEqual(simplify([]), []);
    assert.deepEqual(simplify([{ memberId: "A", balanceMinor: 0 }, { memberId: "B", balanceMinor: 0 }]), []);
    assert.deepEqual(nettedPairs([]), []);
  });

  test("opposite edges cancel; a pair that nets to zero has no row", () => {
    assert.deepEqual(
      nettedPairs([
        { from: "A", to: "B", amountMinor: 500 },
        { from: "B", to: "A", amountMinor: 500 },
        { from: "B", to: "C", amountMinor: 7 },
        { from: "C", to: "B", amountMinor: 10 },
      ]),
      [{ from: "C", to: "B", amountMinor: 3 }]
    );
  });

  test("invalid input is an engine invariant violation, never a silent fix", () => {
    rejects(() => simplify([{ memberId: "A", balanceMinor: 1 }]), "ENGINE_INVARIANT_VIOLATION", 500); // Σ ≠ 0
    rejects(() => simplify([{ memberId: "A", balanceMinor: 1 }, { memberId: "A", balanceMinor: -1 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => simplify([{ memberId: "A", balanceMinor: 0.5 }, { memberId: "B", balanceMinor: -0.5 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => simplify([{ memberId: "A", balanceMinor: "100" }, { memberId: "B", balanceMinor: -100 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => simplify([{ memberId: "", balanceMinor: 0 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => simplify(null), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => nettedPairs([{ from: "A", to: "B", amountMinor: 0 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => nettedPairs([{ from: "A", to: "B", amountMinor: -1 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => nettedPairs([{ from: "A", to: "A", amountMinor: 1 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => nettedPairs([{ from: "A", to: "B", amountMinor: 1.5 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => nettedPairs("A→B"), "ENGINE_INVARIANT_VIOLATION");
  });

  test("assertTransfersSettle refuses suggestions that change a balance", () => {
    const balances = [
      { memberId: "A", balanceMinor: 100 },
      { memberId: "B", balanceMinor: -100 },
    ];
    assert.equal(simplification.assertTransfersSettle(balances, [{ from: "B", to: "A", amountMinor: 100 }]), true);
    rejects(() => simplification.assertTransfersSettle(balances, [{ from: "B", to: "A", amountMinor: 99 }]), "ENGINE_INVARIANT_VIOLATION");
    rejects(() => simplification.assertTransfersSettle(balances, [{ from: "A", to: "B", amountMinor: 100 }]), "ENGINE_INVARIANT_VIOLATION");
  });
});
