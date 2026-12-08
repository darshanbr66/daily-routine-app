/**
 * Generates the shared golden test vectors for Split & Settle:
 *   server/test/split/fixtures/split-vectors.json
 *
 * The vectors (input → expected output) let a future client-side preview
 * engine prove it computes exactly what the server computes (testing
 * strategy §3, ADR-011). They contain:
 *   - every worked example from the financial rules (hand-verified),
 *   - seeded random cases for every split method,
 *   - parser/formatter tables and error cases (input → error code).
 *
 * Deterministic: the same engine always produces the same file. The
 * vectors test fails if the file and the engine disagree; after an
 * intentional, reviewed engine change, regenerate with
 *   npm run split:vectors
 *
 * Messages are left out on purpose: clients must match on codes and
 * numbers, not on wording.
 */
const fs = require("node:fs");
const path = require("node:path");

const engine = require("../src/services/split/engine");
const { createRandom } = require("../test/split/helpers/random");

const OUTPUT = path.join(__dirname, "..", "test", "split", "fixtures", "split-vectors.json");
const SEED = 20261207;
const RANDOM_CASES_PER_METHOD = 20;

/** Error code plus, for the minimum-share errors, the details a client must reproduce. */
const DETAIL_CODES = new Set(["AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", "AMOUNT_TOO_SMALL_FOR_PAYERS"]);
const errorVector = (fn) => {
  try {
    fn();
  } catch (error) {
    if (!error.code) throw error;
    return DETAIL_CODES.has(error.code) ? { expectedCode: error.code, expectedDetails: error.details } : { expectedCode: error.code };
  }
  throw new Error("Expected an error but the call succeeded.");
};

const isRejected = (input) => {
  try {
    engine.computeExpense(input);
    return false;
  } catch (error) {
    if (error.code !== "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS") throw error;
    return true;
  }
};

const stripMessages = (result) => ({
  payers: result.payers,
  shares: result.shares,
  nets: result.nets,
  warnings: result.warnings.map(({ code, memberIds }) => ({ code, memberIds })),
  details: result.details,
});

const expense = (amountMinor, payers, splitMethod, splitInput) => ({
  amountMinor,
  currency: "INR",
  payers,
  splitMethod,
  splitInput,
});

const paidBy = (memberId, amountMinor) => [{ memberId, paidMinor: amountMinor }];

/* -------------------------------------------------------------- */
/* Named examples (financial rules §2–§5)                          */
/* -------------------------------------------------------------- */

const NAMED_EXPENSES = [
  ["E-1 equal ₹100 among A, B, C", expense(10000, paidBy("A", 10000), "equal", { participants: ["A", "B", "C"] })],
  ["E-4 equal ₹0.03 among 3 (1 paisa each)", expense(3, paidBy("A", 3), "equal", { participants: ["A", "B", "C"] })],
  ["P-1 ₹99.99 at 50/50", expense(9999, paidBy("A", 9999), "percentage", { percent: [{ memberId: "A", bps: 5000 }, { memberId: "B", bps: 5000 }] })],
  ["P-2 ₹1,000 at 33.33/33.33/33.34", expense(100000, paidBy("A", 100000), "percentage", { percent: [{ memberId: "A", bps: 3333 }, { memberId: "B", bps: 3333 }, { memberId: "C", bps: 3334 }] })],
  ["S-1 ₹1,000 shares 2:1:1", expense(100000, paidBy("A", 100000), "shares", { shares: [{ memberId: "A", shareUnits: 200 }, { memberId: "B", shareUnits: 100 }, { memberId: "C", shareUnits: 100 }] })],
  ["S-2 ₹500 shares 1:1:1:4", expense(50000, paidBy("A", 50000), "shares", { shares: [{ memberId: "A", shareUnits: 100 }, { memberId: "B", shareUnits: 100 }, { memberId: "C", shareUnits: 100 }, { memberId: "D", shareUnits: 400 }] })],
  ["S-3 ₹1,000 shares 1.5/1/0.5", expense(100000, paidBy("A", 100000), "shares", { shares: [{ memberId: "A", shareUnits: 150 }, { memberId: "B", shareUnits: 100 }, { memberId: "C", shareUnits: 50 }] })],
  ["S-4 ₹1,200 shares 1.5:1:1:0.5", expense(120000, paidBy("A", 120000), "shares", { shares: [{ memberId: "A", shareUnits: 150 }, { memberId: "B", shareUnits: 100 }, { memberId: "C", shareUnits: 100 }, { memberId: "D", shareUnits: 50 }] })],
  [
    "I-1 itemized dinner ₹1,412.50",
    expense(141250, paidBy("A", 141250), "itemized", {
      items: [
        { label: "Pizza", amountMinor: 60000, consumers: [{ memberId: "A" }, { memberId: "B" }] },
        { label: "Pasta", amountMinor: 35000, consumers: [{ memberId: "C" }] },
        { label: "Drinks", amountMinor: 30000, consumers: [{ memberId: "A" }, { memberId: "B" }, { memberId: "C" }] },
      ],
      adjustments: { taxMinor: 6250, serviceMinor: 0, tipMinor: 10000, discountMinor: 0 },
    }),
  ],
  ["M-1 ₹3,000 hotel, two payers", expense(300000, [{ memberId: "A", paidMinor: 200000 }, { memberId: "B", paidMinor: 100000 }], "equal", { participants: ["A", "B", "C"] })],
  ["exact ₹1,000 as 400/350/250", expense(100000, paidBy("B", 100000), "exact", { exact: [{ memberId: "A", amountMinor: 40000 }, { memberId: "B", amountMinor: 35000 }, { memberId: "C", amountMinor: 25000 }] })],
  ["one paisa, one participant", expense(1, paidBy("D", 1), "equal", { participants: ["D"] })],
  ["percentage 0.01% at the smallest accepted amount", expense(5000, paidBy("A", 5000), "percentage", { percent: [{ memberId: "A", bps: 1 }, { memberId: "B", bps: 9999 }] })],
  ["maximum amount among three", expense(1_000_000_000, paidBy("A", 1_000_000_000), "equal", { participants: ["A", "B", "C"] })],
  [
    "itemized with discount",
    expense(250, paidBy("A", 250), "itemized", {
      items: [
        { label: "Main", amountMinor: 300, consumers: [{ memberId: "A" }] },
        { label: "Side", amountMinor: 100, consumers: [{ memberId: "B" }] },
      ],
      adjustments: { discountMinor: 150 },
    }),
  ],
  ["payer is the only participant", expense(1000, paidBy("A", 1000), "equal", { participants: ["A"] })],
];

const NAMED_ERRORS = [
  ["E-2 equal ₹0.02 among 3", expense(2, paidBy("A", 2), "equal", { participants: ["A", "B", "C"] })],
  ["E-3 equal ₹0.01 between two", expense(1, paidBy("A", 1), "equal", { participants: ["A", "B"] })],
  ["one paisa among four", expense(1, paidBy("D", 1), "equal", { participants: ["D", "B", "C", "A"] })],
  ["percentage 0.01% of ₹1", expense(100, paidBy("A", 100), "percentage", { percent: [{ memberId: "A", bps: 1 }, { memberId: "B", bps: 9999 }] })],
  ["shares 0.01 : 1000 of ₹10", expense(1000, paidBy("A", 1000), "shares", { shares: [{ memberId: "A", shareUnits: 1 }, { memberId: "B", shareUnits: 100000 }] })],
  ["itemized 1-paisa item shared by two", expense(50001, paidBy("A", 50001), "itemized", { items: [{ label: "Pizza", amountMinor: 50000, consumers: [{ memberId: "A" }] }, { label: "Chutney", amountMinor: 1, consumers: [{ memberId: "A" }, { memberId: "B" }] }] })],
  ["itemized discount leaves one paisa for two", expense(1, paidBy("A", 1), "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }, { memberId: "B" }] }], adjustments: { taxMinor: 10, discountMinor: 109 } })],
  ["X-1 exact one paisa short", expense(100000, paidBy("A", 100000), "exact", { exact: [{ memberId: "A", amountMinor: 40000 }, { memberId: "B", amountMinor: 35000 }, { memberId: "C", amountMinor: 24999 }] })],
  ["exact with a 0 share", expense(100, paidBy("A", 100), "exact", { exact: [{ memberId: "A", amountMinor: 100 }, { memberId: "B", amountMinor: 0 }] })],
  ["percent total 99.99%", expense(1000, paidBy("A", 1000), "percentage", { percent: [{ memberId: "A", bps: 3333 }, { memberId: "B", bps: 3333 }, { memberId: "C", bps: 3333 }] })],
  ["percent above 100% for one member", expense(1000, paidBy("A", 1000), "percentage", { percent: [{ memberId: "A", bps: 10001 }] })],
  ["fractional basis points", expense(1000, paidBy("A", 1000), "percentage", { percent: [{ memberId: "A", bps: 3333.5 }, { memberId: "B", bps: 6666.5 }] })],
  ["share units above 1000 shares", expense(1000, paidBy("A", 1000), "shares", { shares: [{ memberId: "A", shareUnits: 100001 }] })],
  ["all shares 0", expense(1000, paidBy("A", 1000), "shares", { shares: [{ memberId: "A", shareUnits: 0 }, { memberId: "B", shareUnits: 0 }] })],
  ["itemized total mismatch", expense(141251, paidBy("A", 141251), "itemized", { items: [{ label: "X", amountMinor: 141250, consumers: [{ memberId: "A" }] }] })],
  ["discount too large", expense(1, paidBy("A", 1), "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [{ memberId: "A" }] }], adjustments: { discountMinor: 101 } })],
  ["item without consumer", expense(100, paidBy("A", 100), "itemized", { items: [{ label: "X", amountMinor: 100, consumers: [] }] })],
  ["duplicate participant", expense(100, paidBy("A", 100), "equal", { participants: ["A", "A"] })],
  ["payer total mismatch", expense(1000, [{ memberId: "A", paidMinor: 600 }, { memberId: "B", paidMinor: 399 }], "equal", { participants: ["A", "B"] })],
  ["amount 0", expense(0, paidBy("A", 0), "equal", { participants: ["A"] })],
  ["amount above ₹1 crore", expense(1_000_000_001, paidBy("A", 1_000_000_001), "equal", { participants: ["A"] })],
  ["fractional amount", expense(100.5, paidBy("A", 100.5), "equal", { participants: ["A"] })],
  ["disabled currency", { ...expense(100, paidBy("A", 100), "equal", { participants: ["A"] }), currency: "JPY" }],
  ["unknown split method", expense(100, paidBy("A", 100), "random", { participants: ["A"] })],
  ["unknown field in split input", expense(100, paidBy("A", 100), "equal", { participants: ["A"], weights: [1] })],
];

/* -------------------------------------------------------------- */
/* Random cases (small member counts keep the file readable)       */
/* -------------------------------------------------------------- */

const randomSplitInput = (rng, method, amountMinor, people) => {
  switch (method) {
    case "equal":
      return { participants: people };
    case "exact": {
      const count = Math.min(people.length, amountMinor);
      const parts = rng.partition(amountMinor, count);
      return { exact: people.slice(0, count).map((memberId, i) => ({ memberId, amountMinor: parts[i] })) };
    }
    case "percentage": {
      const parts = rng.partition(10000, people.length);
      return { percent: people.map((memberId, i) => ({ memberId, bps: parts[i] })) };
    }
    case "shares":
      return {
        shares: people.map((memberId) => ({
          memberId,
          shareUnits: rng.chance(50) ? rng.pick([0, 1, 50, 100, 150, 200, 250, 333]) : rng.int(1, 100_000),
        })),
      };
    default:
      throw new Error(`no random generator for ${method}`);
  }
};

const randomItemized = (rng, people) => {
  const items = Array.from({ length: rng.int(1, 6) }, (_, i) => ({
    label: `Item ${i + 1}`,
    amountMinor: rng.chance(20) ? rng.int(1, 9) : rng.int(1, 500_000),
    consumers: rng
      .shuffle(people)
      .slice(0, rng.int(1, people.length))
      .map((memberId) => (rng.chance(25) ? { memberId, shareUnits: rng.pick([50, 150, 200, 1]) } : { memberId })),
  }));
  const itemsTotal = items.reduce((total, item) => total + item.amountMinor, 0);
  const adjustments = {
    taxMinor: rng.chance(70) ? rng.int(0, Math.max(1, itemsTotal >> 3)) : 0,
    serviceMinor: rng.chance(30) ? rng.int(0, Math.max(1, itemsTotal >> 4)) : 0,
    tipMinor: rng.chance(50) ? rng.int(0, Math.max(1, itemsTotal >> 3)) : 0,
    discountMinor: 0,
  };
  const ceiling = itemsTotal + adjustments.taxMinor + adjustments.serviceMinor + adjustments.tipMinor - 1;
  if (rng.chance(35)) adjustments.discountMinor = rng.int(0, ceiling);
  const amountMinor = ceiling + 1 - adjustments.discountMinor;
  return { amountMinor, splitInput: { items, adjustments } };
};

const randomPayers = (rng, amountMinor, people) => {
  const count = Math.min(rng.int(1, 3), amountMinor);
  const ids = rng.chance(25) ? [...rng.memberIds(1), ...people].slice(0, count) : people.slice(0, count);
  const unique = [...new Set(ids)];
  const parts = rng.partition(amountMinor, unique.length);
  return unique.map((memberId, i) => ({ memberId, paidMinor: parts[i] }));
};

const buildRandomExpenses = () => {
  const rng = createRandom(SEED);
  const cases = [];
  for (const method of ["equal", "exact", "percentage", "shares", "itemized"]) {
    for (let i = 0; i < RANDOM_CASES_PER_METHOD; i += 1) {
      const people = rng.memberIds(rng.int(1, 6));
      let amountMinor;
      let splitInput;
      if (method === "itemized") {
        ({ amountMinor, splitInput } = randomItemized(rng, people));
      } else {
        amountMinor = rng.chance(25) ? rng.int(1, 12) : rng.amount(1_000_000_000);
        splitInput = randomSplitInput(rng, method, amountMinor, people);
      }
      cases.push([`random ${method} #${i + 1}`, expense(amountMinor, randomPayers(rng, amountMinor, people), method, splitInput)]);
    }
  }
  return cases;
};

/* -------------------------------------------------------------- */

const buildVectors = () => {
  const allocateCases = [
    { total: 10000, weights: [1, 1, 1], keys: ["A", "B", "C"] },
    { total: 10000, weights: [1, 1, 1], keys: ["C", "A", "B"] },
    { total: 2, weights: [1, 1, 1], keys: ["b", "c", "a"] },
    { total: 1, weights: [1, 1], keys: ["a", "B"] },
    { total: 10, weights: [1, 2], keys: ["A", "Z"] },
    { total: 5, weights: [0, 1, 0, 1], keys: ["A", "B", "C", "D"] },
    { total: 0, weights: [1, 2, 3], keys: ["A", "B", "C"] },
    { total: 9007199254740991, weights: [1000000000, 1000000000, 1], keys: ["A", "B", "C"] },
    { total: 1, weights: [1, 1, 1], keys: ["66a0000000000000000000ff", "66a00000000000000000000a", "66a000000000000000000010"] },
  ].map((c) => ({ ...c, expected: engine.allocate(c.total, c.weights, c.keys) }));

  const parseMoneyCases = [
    ["12.5", "INR"], ["₹1,23,456.78", "INR"], ["0.01", "INR"], ["  ₹ 99.99  ", "INR"], ["1,234,567.89", "INR"],
    ["10000000", "INR"], ["12.345", "INR"], ["-5", "INR"], ["1e3", "INR"], ["0.00", "INR"], ["", "INR"],
    ["12.", "INR"], [".5", "INR"], ["012", "INR"], ["10000000.01", "INR"], ["12₹", "INR"],
    ["¥1,234", "JPY"], ["12.5", "JPY"], ["KD 1.234", "KWD"], ["1.2345", "KWD"],
  ].map(([input, currency]) => {
    try {
      return { input, currency, expected: engine.parseMoney(input, currency) };
    } catch (error) {
      return { input, currency, error: error.code };
    }
  });

  const formatMoneyCases = [
    [12345678, "INR"], [1, "INR"], [0, "INR"], [1250, "INR"], [-50, "INR"], [1_000_000_000, "INR"],
    [Number.MAX_SAFE_INTEGER, "INR"], [1234567, "JPY"], [1234567, "KWD"], [5, "KWD"],
  ].map(([minor, currency]) => ({ minor, currency, expected: engine.formatMoney(minor, currency) }));

  const textCases = (fn, inputs) =>
    inputs.map((input) => {
      try {
        return { input, expected: fn(input) };
      } catch (error) {
        return { input, error: error.code };
      }
    });

  const randomExpenses = buildRandomExpenses();

  return {
    // v2: minimum-share rule — AMOUNT_TOO_SMALL_FOR_PARTICIPANTS / _FOR_PAYERS replace the
    // ZERO_SHARE_DROPPED / ZERO_PAYMENT_DROPPED warnings (financial rules §3.0, §4).
    version: 2,
    description:
      "Split & Settle golden vectors. Generated by server/scripts/generate-split-vectors.js from the server engine; " +
      "named cases are the worked examples of docs/split-settle/split-settle-financial-rules.md. Amounts are integer minor units (paise).",
    seed: SEED,
    allocate: allocateCases,
    parseMoney: parseMoneyCases,
    formatMoney: formatMoneyCases,
    parseShareUnits: textCases(engine.parseShareUnits, ["1.5", "0.01", "1", "1000", "0", "1.555", "-1", "1000.01", "1e2"]),
    parsePercentBps: textCases(engine.parsePercentBps, ["33.33", "33.33%", "100", "0.01", "0", "33.333", "100.01", "-5"]),
    // Random cases the minimum-share rule rejects (financial rules §3.0) become error vectors.
    expenses: [...NAMED_EXPENSES, ...randomExpenses.filter(([, input]) => !isRejected(input))].map(([name, input]) => ({
      name,
      input,
      expected: stripMessages(engine.computeExpense(input)),
    })),
    errors: [...NAMED_ERRORS, ...randomExpenses.filter(([, input]) => isRejected(input))].map(([name, input]) => ({
      name,
      input,
      ...errorVector(() => engine.computeExpense(input)),
    })),
    splitPaymentEqually: [
      [1000, ["B", "A", "C"]],
      [3, ["C", "B", "A"]],
      [10, ["p00", "p01", "p02", "p03", "p04", "p05", "p06", "p07", "p08", "p09"]],
      [1, ["B", "A"]],
      [9, ["p00", "p01", "p02", "p03", "p04", "p05", "p06", "p07", "p08", "p09"]],
      [1_000_000_000, ["A", "B", "C"]],
    ].map(([amountMinor, payerIds]) => {
      try {
        return { amountMinor, payerIds, expected: engine.splitPaymentEqually(amountMinor, payerIds, "INR").payers };
      } catch (error) {
        return { amountMinor, payerIds, ...errorVector(() => { throw error; }) };
      }
    }),
  };
};

const serialize = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

if (require.main === module) {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  const vectors = buildVectors();
  fs.writeFileSync(OUTPUT, serialize(vectors));
  console.log(
    `Wrote ${path.relative(process.cwd(), OUTPUT)}: ${vectors.expenses.length} expenses, ${vectors.errors.length} error cases, ` +
      `${vectors.allocate.length} allocations, ${vectors.parseMoney.length + vectors.formatMoney.length} money text cases.`
  );
}

module.exports = { buildVectors, serialize, OUTPUT };
