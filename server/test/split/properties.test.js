/**
 * Split & Settle engine — randomized property tests (testing strategy §2.2).
 *
 * No library: a seeded PRNG generates cases and every failure reports the
 * seed and the case so it can be reproduced.
 *
 *   SPLIT_PROPERTY_RUNS=20000 node --test test/split/properties.test.js
 *   SPLIT_PROPERTY_SEED=12345 node --test test/split/properties.test.js
 */
const { describe, test, after } = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../../src/services/split/engine");
const { SplitError } = require("../../src/utils/split/SplitError");
const { createRandom } = require("./helpers/random");
const { referenceAllocate, referenceItemized, referenceSplit, exactFloor, toMap } = require("./helpers/reference");

const RUNS = Number.parseInt(process.env.SPLIT_PROPERTY_RUNS || "5000", 10);
const BASE_SEED = Number.parseInt(process.env.SPLIT_PROPERTY_SEED || "20261207", 10);
const INR_MAX = engine.getCurrency("INR").maxMinor;

let totalCases = 0;
const counts = [];

/**
 * Runs `check(generate(rng))` `runs` times. On failure the message names
 * the property, the seed and the case.
 */
const forAll = (t, name, seedOffset, generate, check, runs = RUNS) => {
  const seed = (BASE_SEED + seedOffset) >>> 0;
  const rng = createRandom(seed);
  for (let i = 0; i < runs; i += 1) {
    const input = generate(rng, i);
    try {
      check(input, rng);
    } catch (error) {
      error.message = `${name} failed (seed ${seed}, case ${i}): ${error.message}\ncase: ${JSON.stringify(input).slice(0, 4000)}`;
      throw error;
    }
  }
  totalCases += runs;
  counts.push([name, runs]);
  t.diagnostic(`${name}: ${runs} cases (seed ${seed})`);
};

const rejectsWith = (fn, code) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof SplitError, `expected SplitError ${code}, got ${error.name}: ${error.message}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}, but nothing was thrown`);
};

const sum = (values) => values.reduce((total, value) => total + BigInt(value), 0n);
const sumShares = (shares) => sum(shares.map((s) => s.shareMinor));

/** Invariants every split result must satisfy. */
const assertValidShares = (amountMinor, result) => {
  assert.equal(sumShares(result.shares), BigInt(amountMinor), "Σ shares must equal the amount");
  const seen = new Set();
  for (const share of result.shares) {
    assert.ok(Number.isSafeInteger(share.shareMinor) && share.shareMinor >= 1, `share must be an integer ≥ 1: ${share.shareMinor}`);
    assert.ok(!seen.has(share.memberId), "member listed twice");
    seen.add(share.memberId);
  }
};

/**
 * Minimum-share rule (financial rules §3.0, MS-1): computes the split and
 * checks it against the reference. Either every included participant is
 * in the result with ≥ 1 paisa (returns the result), or the engine
 * rejects with AMOUNT_TOO_SMALL_FOR_PARTICIPANTS naming exactly the
 * members the reference gives 0 (returns null). Never a dropped member,
 * never a zero share, never a ZERO_* warning.
 */
let minimumShareRejections = 0;
const expectSplitOutcome = (input) => {
  const reference = referenceSplit(input.amountMinor, input.splitMethod, input.splitInput);
  if (reference.zeroShareMemberIds.length > 0) {
    const error = rejectsWith(() => engine.computeSplit(input), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
    assert.equal(error.status, 422);
    assert.deepEqual(error.details.zeroShareMemberIds, reference.zeroShareMemberIds);
    assert.equal(error.details.participantCount, reference.participants.length);
    assert.equal(error.details.amountMinor, input.amountMinor);
    minimumShareRejections += 1;
    return null;
  }
  const result = engine.computeSplit(input);
  assertValidShares(input.amountMinor, result);
  assert.deepEqual(result.shares.map((s) => s.memberId), reference.participants, "every included participant is present");
  assert.deepEqual(result.warnings, []);
  return result;
};

const genWeights = (rng) => {
  const count = rng.int(1, 50);
  const style = rng.int(1, 5);
  const weight = () => {
    if (style === 1) return rng.int(0, 3);
    if (style === 2) return rng.int(0, 100_000);
    if (style === 3) return rng.pick([0, 100, 150, 50, 1, 100_000]);
    if (style === 4) return rng.int(0, 100_000_000_000); // itemized subtotals as weights
    return 1;
  };
  const weights = Array.from({ length: count }, weight);
  if (weights.every((w) => w === 0)) weights[rng.int(0, count - 1)] = rng.int(1, 100);
  const totalStyle = rng.int(1, 6);
  const total =
    totalStyle === 1
      ? rng.int(0, count * 2)
      : totalStyle === 6
        ? rng.int(0, Number.MAX_SAFE_INTEGER)
        : rng.amount(INR_MAX);
  return { total, weights, keys: rng.memberIds(count) };
};

/* ================================================================== */
describe("allocate properties (P-1 … P-6, Hamilton rule)", () => {
  test("conservation, bounds, zero weights, Hamilton order, reference match", (t) => {
    forAll(t, "allocate core", 1, genWeights, ({ total, weights, keys }) => {
      const shares = engine.allocate(total, weights, keys);
      const W = sum(weights);
      // P-1
      assert.equal(sum(shares), BigInt(total));
      const bumped = [];
      const notBumped = [];
      shares.forEach((share, i) => {
        const floor = exactFloor(total, weights[i], W);
        // P-2
        assert.ok(BigInt(share) === floor || BigInt(share) === floor + 1n, "share outside floor/floor+1");
        // P-3
        if (weights[i] === 0) assert.equal(share, 0);
        const remainder = (BigInt(total) * BigInt(weights[i])) % W;
        if (weights[i] > 0) (BigInt(share) === floor + 1n ? bumped : notBumped).push({ remainder, key: keys[i] });
      });
      // Hamilton: every bumped member ranks before every non-bumped one (remainder DESC, key ASC)
      for (const b of bumped) {
        for (const n of notBumped) {
          assert.ok(b.remainder > n.remainder || (b.remainder === n.remainder && b.key < n.key), "leftover given out of order");
        }
      }
      // independent reference
      assert.deepEqual(shares, referenceAllocate(total, weights, keys));
    });
  });

  test("P-4 order independence and determinism", (t) => {
    forAll(t, "allocate order independence", 2, genWeights, ({ total, weights, keys }, rng) => {
      const first = engine.allocate(total, weights, keys);
      assert.deepEqual(engine.allocate(total, weights, keys), first, "same input, same output");
      const order = rng.shuffle(weights.map((_, i) => i));
      const shuffled = engine.allocate(total, order.map((i) => weights[i]), order.map((i) => keys[i]));
      order.forEach((originalIndex, position) => assert.equal(shuffled[position], first[originalIndex]));
    });
  });

  test("P-5 equal weights differ by at most 1; P-6 monotonic", (t) => {
    forAll(t, "allocate fairness", 3, genWeights, ({ total, weights, keys }) => {
      const shares = engine.allocate(total, weights, keys);
      for (let i = 0; i < weights.length; i += 1) {
        for (let j = 0; j < weights.length; j += 1) {
          if (weights[i] === weights[j]) assert.ok(Math.abs(shares[i] - shares[j]) <= 1, "equal weights differ by more than 1");
          // strict: equal weights may differ by the 1-unit tie-break (P-5)
          if (weights[i] > weights[j]) assert.ok(shares[i] >= shares[j], "not monotonic");
        }
      }
    });
  });

  test("scaling all weights by an integer factor changes nothing (SH-4)", (t) => {
    forAll(
      t,
      "allocate scale invariance",
      4,
      (rng) => {
        const count = rng.int(1, 20);
        const weights = Array.from({ length: count }, () => rng.int(0, 1000));
        if (weights.every((w) => w === 0)) weights[0] = 1;
        return { total: rng.amount(INR_MAX), weights, keys: rng.memberIds(count), factor: rng.pick([2, 3, 7, 100]) };
      },
      ({ total, weights, keys, factor }) => {
        assert.deepEqual(engine.allocate(total, weights.map((w) => w * factor), keys), engine.allocate(total, weights, keys));
      }
    );
  });
});

/* ================================================================== */
describe("split method properties", () => {
  test("equal: conservation, ≤ 1 paisa apart, rejected exactly when amount < participants", (t) => {
    forAll(
      t,
      "equal split",
      10,
      (rng) => {
        const count = rng.int(1, 50);
        return { amountMinor: rng.amount(INR_MAX), participants: rng.memberIds(count) };
      },
      ({ amountMinor, participants }) => {
        const input = { amountMinor, currency: "INR", splitMethod: "equal", splitInput: { participants } };
        const result = expectSplitOutcome(input);
        assert.equal(result === null, amountMinor < participants.length, "MS-2: rejected iff amount < participants");
        if (result === null) {
          const error = rejectsWith(() => engine.computeSplit(input), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
          assert.equal(error.details.minimumAmountMinor, participants.length);
          assert.equal(error.details.zeroShareMemberIds.length, participants.length - amountMinor);
          return;
        }
        assert.equal(result.shares.length, participants.length);
        const values = result.shares.map((s) => s.shareMinor);
        assert.ok(Math.max(...values) - Math.min(...values) <= 1);
        const expected = referenceAllocate(amountMinor, participants.map(() => 1), participants);
        const map = toMap(result.shares);
        participants.forEach((id, i) => assert.equal(map.get(id), expected[i]));
      }
    );
  });

  test("exact: valid partitions are kept exactly; any 1-paisa error is rejected", (t) => {
    forAll(
      t,
      "exact split",
      11,
      (rng) => {
        const amountMinor = rng.amount(INR_MAX);
        const count = rng.int(1, Math.min(50, amountMinor));
        const parts = rng.partition(amountMinor, count);
        const ids = rng.memberIds(count);
        return { amountMinor, exact: ids.map((memberId, i) => ({ memberId, amountMinor: parts[i] })), tweak: rng.pick([-1, 1]), at: rng.int(0, count - 1) };
      },
      ({ amountMinor, exact, tweak, at }) => {
        const result = engine.computeSplit({ amountMinor, currency: "INR", splitMethod: "exact", splitInput: { exact } });
        assertValidShares(amountMinor, result);
        assert.deepEqual(result.shares, exact.map((e) => ({ memberId: e.memberId, shareMinor: e.amountMinor })));

        const broken = exact.map((e, i) => (i === at ? { ...e, amountMinor: e.amountMinor + tweak } : e));
        const error = rejectsWith(
          () => engine.computeSplit({ amountMinor, currency: "INR", splitMethod: "exact", splitInput: { exact: broken } }),
          broken[at].amountMinor === 0 || broken[at].amountMinor > INR_MAX ? "INVALID_AMOUNT" : "SPLIT_TOTAL_MISMATCH"
        );
        if (error.code === "SPLIT_TOTAL_MISMATCH") assert.equal(error.details.differenceMinor, tweak);
      }
    );
  });

  test("percentage: Σ = amount, each share within 1 paisa of amount × bps / 10000, wrong totals rejected", (t) => {
    forAll(
      t,
      "percentage split",
      12,
      (rng) => {
        const count = rng.int(1, 50);
        const positive = rng.int(1, Math.min(count, 10000));
        const parts = rng.partition(10000, positive);
        const bps = [...parts, ...Array(count - positive).fill(0)];
        const ids = rng.memberIds(count);
        const order = rng.shuffle(ids.map((_, i) => i));
        return { amountMinor: rng.amount(INR_MAX), percent: order.map((i) => ({ memberId: ids[i], bps: bps[i] })) };
      },
      ({ amountMinor, percent }, rng) => {
        const input = { amountMinor, currency: "INR", splitMethod: "percentage", splitInput: { percent } };
        const result = expectSplitOutcome(input);
        if (result === null) return;
        const map = toMap(result.shares);
        const reference = referenceAllocate(amountMinor, percent.map((p) => p.bps), percent.map((p) => p.memberId));
        percent.forEach((p, i) => {
          const share = BigInt(map.get(p.memberId) || 0);
          const floor = exactFloor(amountMinor, p.bps, 10000);
          assert.ok(share === floor || share === floor + 1n);
          assert.equal(Number(share), reference[i]);
          if (p.bps === 0) assert.ok(!map.has(p.memberId));
        });
        // order independence
        const shuffled = engine.computeSplit({ ...input, splitInput: { percent: rng.shuffle(percent) } });
        assert.deepEqual(toMap(shuffled.shares), map);
        // a total that isn't exactly 100% is rejected
        const at = rng.int(0, percent.length - 1);
        const delta = percent[at].bps === 10000 ? -1 : percent[at].bps === 0 ? 1 : rng.pick([-1, 1]);
        const broken = percent.map((p, i) => (i === at ? { ...p, bps: p.bps + delta } : p));
        if (!broken.every((p) => p.bps === 0)) {
          rejectsWith(() => engine.computeSplit({ ...input, splitInput: { percent: broken } }), "PERCENT_TOTAL_MISMATCH");
        }
      }
    );
  });

  test("shares (fractional, 0.01 precision): Σ = amount, proportional within 1 paisa, order independent", (t) => {
    forAll(
      t,
      "shares split",
      13,
      (rng) => {
        const count = rng.int(1, 50);
        const ids = rng.memberIds(count);
        const style = rng.int(1, 3);
        const units = () =>
          style === 1 ? rng.int(0, 100_000) : style === 2 ? rng.pick([0, 1, 25, 50, 100, 150, 200, 333]) : rng.int(1, 5) * 100;
        const shares = ids.map((memberId) => ({ memberId, shareUnits: units() }));
        if (shares.every((s) => s.shareUnits === 0)) shares[0].shareUnits = rng.int(1, 100_000);
        return { amountMinor: rng.amount(INR_MAX), shares };
      },
      ({ amountMinor, shares }, rng) => {
        const input = { amountMinor, currency: "INR", splitMethod: "shares", splitInput: { shares } };
        const result = expectSplitOutcome(input);
        if (result === null) return;
        const W = sum(shares.map((s) => s.shareUnits));
        const map = toMap(result.shares);
        const reference = referenceAllocate(amountMinor, shares.map((s) => s.shareUnits), shares.map((s) => s.memberId));
        shares.forEach((s, i) => {
          const share = BigInt(map.get(s.memberId) || 0);
          const floor = exactFloor(amountMinor, s.shareUnits, W);
          assert.ok(share === floor || share === floor + 1n);
          assert.equal(Number(share), reference[i]);
        });
        assert.deepEqual(toMap(engine.computeSplit({ ...input, splitInput: { shares: rng.shuffle(shares) } }).shares), map);
      }
    );
  });

  test("itemized with tax/service/tip/discount: Σ = amount, no negative share (P-7), matches the formula", (t) => {
    forAll(
      t,
      "itemized split",
      14,
      (rng) => {
        const people = rng.memberIds(rng.int(1, 12));
        const itemCount = rng.chance(5) ? rng.int(50, 100) : rng.int(1, 12);
        const small = rng.chance(30);
        const items = Array.from({ length: itemCount }, (_, i) => {
          const consumers = rng.shuffle(people).slice(0, rng.int(1, people.length));
          return {
            label: `Item ${i + 1}`,
            amountMinor: small ? rng.int(1, 20) : rng.int(1, 5_000_000),
            consumers: consumers.map((memberId) => (rng.chance(30) ? { memberId, shareUnits: rng.int(1, 100_000) } : { memberId })),
          };
        });
        const itemsTotal = items.reduce((total, item) => total + item.amountMinor, 0);
        const taxMinor = rng.chance(60) ? rng.int(0, Math.max(1, itemsTotal >> 3)) : 0;
        const serviceMinor = rng.chance(30) ? rng.int(0, Math.max(1, itemsTotal >> 4)) : 0;
        const tipMinor = rng.chance(40) ? rng.int(0, Math.max(1, itemsTotal >> 3)) : 0;
        const maxDiscount = itemsTotal + taxMinor + serviceMinor + tipMinor - 1; // leave ≥ 1 paisa
        const discountMinor = rng.chance(40) ? (rng.chance(10) ? maxDiscount : rng.int(0, maxDiscount)) : 0;
        const adjustments = { taxMinor, serviceMinor, tipMinor, discountMinor };
        const amountMinor = itemsTotal + taxMinor + serviceMinor + tipMinor - discountMinor;
        return { amountMinor, splitInput: { items, adjustments } };
      },
      ({ amountMinor, splitInput }, rng) => {
        if (amountMinor > INR_MAX) return; // generator can exceed the cap with many large items
        const input = { amountMinor, currency: "INR", splitMethod: "itemized", splitInput };
        const result = expectSplitOutcome(input);
        if (result === null) return;

        const { details } = result;
        const subtotalSum = sum(details.members.map((m) => m.subtotalMinor));
        const adjustmentSum = sum(details.members.map((m) => m.adjustmentMinor));
        assert.equal(subtotalSum, BigInt(details.itemsMinor));
        assert.equal(adjustmentSum, BigInt(details.adjustmentMinor));
        for (const member of details.members) {
          assert.ok(member.shareMinor >= 0, "P-7: share must not be negative");
          assert.equal(member.shareMinor, member.subtotalMinor + member.adjustmentMinor);
        }

        const reference = referenceItemized(splitInput.items, splitInput.adjustments);
        const map = toMap(result.shares);
        for (const [memberId, share] of reference.shares) assert.equal(map.get(memberId) || 0, share);

        // wrong totals and over-large discounts are rejected
        rejectsWith(() => engine.computeSplit({ ...input, amountMinor: amountMinor + 1 }), amountMinor + 1 > INR_MAX ? "INVALID_AMOUNT" : "ITEMIZED_TOTAL_MISMATCH");
        const tooMuch = Number(reference.itemsTotal) + splitInput.adjustments.taxMinor + splitInput.adjustments.serviceMinor + splitInput.adjustments.tipMinor + rng.int(1, 100);
        if (tooMuch <= INR_MAX) {
          rejectsWith(
            () => engine.computeSplit({ ...input, splitInput: { ...splitInput, adjustments: { ...splitInput.adjustments, discountMinor: tooMuch } } }),
            "DISCOUNT_TOO_LARGE"
          );
        }
      }
    );
  });
});

/* ================================================================== */
describe("minimum-share rule (§3.0 MS-1…MS-4)", () => {
  test("tiny amounts, every method: all participants ≥ 1 paisa, or rejected with the exact zero-share ids", (t) => {
    let accepted = 0;
    let rejected = 0;
    forAll(
      t,
      "minimum share (tiny amounts)",
      30,
      (rng) => {
        const method = rng.pick(["equal", "exact", "percentage", "shares", "itemized"]);
        const people = rng.memberIds(rng.int(1, 50));
        let amountMinor = rng.int(1, 120);
        let splitInput;
        if (method === "equal") splitInput = { participants: people };
        else if (method === "exact") {
          const count = Math.min(people.length, amountMinor);
          const parts = rng.partition(amountMinor, count);
          splitInput = { exact: people.slice(0, count).map((memberId, i) => ({ memberId, amountMinor: parts[i] })) };
        } else if (method === "percentage") {
          const positive = rng.int(1, Math.min(people.length, 10000));
          const parts = rng.partition(10000, positive);
          splitInput = { percent: people.map((memberId, i) => ({ memberId, bps: i < positive ? parts[i] : 0 })) };
        } else if (method === "shares") {
          splitInput = { shares: people.map((memberId) => ({ memberId, shareUnits: rng.pick([0, 1, 50, 100, 150, 100_000]) })) };
          if (splitInput.shares.every((e) => e.shareUnits === 0)) splitInput.shares[0].shareUnits = 100;
        } else {
          const few = people.slice(0, rng.int(1, Math.min(8, people.length)));
          const items = Array.from({ length: rng.int(1, 4) }, (_, i) => ({
            label: `Item ${i + 1}`,
            amountMinor: rng.int(1, 30),
            consumers: rng.shuffle(few).slice(0, rng.int(1, few.length)).map((memberId) => ({ memberId })),
          }));
          const itemsTotal = items.reduce((total, item) => total + item.amountMinor, 0);
          const taxMinor = rng.chance(50) ? rng.int(0, 20) : 0;
          const serviceMinor = rng.chance(30) ? rng.int(0, 10) : 0;
          const tipMinor = rng.chance(40) ? rng.int(0, 15) : 0;
          const charges = taxMinor + serviceMinor + tipMinor;
          const discountMinor = rng.chance(50) ? rng.int(0, itemsTotal + charges - 1) : 0;
          amountMinor = itemsTotal + charges - discountMinor;
          splitInput = { items, adjustments: { taxMinor, serviceMinor, tipMinor, discountMinor } };
        }
        return { amountMinor, currency: "INR", splitMethod: method, splitInput };
      },
      (input) => {
        if (expectSplitOutcome(input) === null) rejected += 1;
        else accepted += 1;
      }
    );
    assert.ok(accepted > 0 && rejected > 0, `both outcomes must be exercised (accepted ${accepted}, rejected ${rejected})`);
    t.diagnostic(`accepted ${accepted}, rejected ${rejected}`);
  });
});

/* ================================================================== */
describe("multiple payers and nets (§4, N-1)", () => {
  test("Σ net = 0, net = paid − share, payer totals must match exactly", (t) => {
    forAll(
      t,
      "multi-payer expense",
      20,
      (rng) => {
        const amountMinor = rng.amount(INR_MAX);
        const people = rng.memberIds(rng.int(1, 20));
        const payerCount = rng.int(1, Math.min(10, amountMinor, people.length + 2));
        const payerIds = rng.chance(20) ? rng.memberIds(payerCount) : rng.shuffle(people).slice(0, Math.min(payerCount, people.length));
        const paid = rng.partition(amountMinor, payerIds.length);
        const method = rng.pick(["equal", "shares", "percentage"]);
        const splitInput =
          method === "equal"
            ? { participants: people }
            : method === "shares"
              ? { shares: people.map((memberId) => ({ memberId, shareUnits: rng.int(1, 100_000) })) }
              : { percent: people.map((memberId, i) => ({ memberId, bps: i === 0 ? 10000 : 0 })) };
        return {
          amountMinor,
          currency: "INR",
          payers: payerIds.map((memberId, i) => ({ memberId, paidMinor: paid[i] })),
          splitMethod: method,
          splitInput,
        };
      },
      (input, rng) => {
        if (expectSplitOutcome(input) === null) {
          rejectsWith(() => engine.computeExpense(input), "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS");
          return;
        }
        const result = engine.computeExpense(input);
        assertValidShares(input.amountMinor, result);
        assert.equal(sum(result.nets.map((n) => n.netMinor)), 0n, "N-1");
        const paid = toMap(input.payers.map((p) => ({ memberId: p.memberId, shareMinor: p.paidMinor })));
        const shares = toMap(result.shares);
        for (const net of result.nets) {
          assert.equal(net.paidMinor, paid.get(net.memberId) || 0);
          assert.equal(net.shareMinor, shares.get(net.memberId) || 0);
          assert.equal(net.netMinor, net.paidMinor - net.shareMinor);
        }
        assert.deepEqual(result.nets.map((n) => n.memberId), [...result.nets.map((n) => n.memberId)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
        // determinism
        assert.deepEqual(engine.computeExpense(input), result);
        // payers off by one paisa are rejected
        const at = rng.int(0, input.payers.length - 1);
        const delta = input.payers[at].paidMinor === 1 ? 1 : rng.pick([-1, 1]);
        const broken = input.payers.map((p, i) => (i === at ? { ...p, paidMinor: p.paidMinor + delta } : p));
        rejectsWith(
          () => engine.computeExpense({ ...input, payers: broken }),
          broken[at].paidMinor > INR_MAX ? "INVALID_AMOUNT" : "PAYER_TOTAL_MISMATCH"
        );
      }
    );
  });

  test("split payment equally between payers: conserves the amount, rejected exactly when amount < payers", (t) => {
    forAll(
      t,
      "equal payer split",
      21,
      (rng) => ({ amountMinor: rng.amount(INR_MAX), ids: rng.memberIds(rng.int(1, 10)) }),
      ({ amountMinor, ids }) => {
        if (amountMinor < ids.length) {
          const error = rejectsWith(() => engine.splitPaymentEqually(amountMinor, ids, "INR"), "AMOUNT_TOO_SMALL_FOR_PAYERS");
          assert.deepEqual(error.details, { amountMinor, payerCount: ids.length, minimumAmountMinor: ids.length });
          return;
        }
        const { payers, warnings } = engine.splitPaymentEqually(amountMinor, ids, "INR");
        assert.equal(sum(payers.map((p) => p.paidMinor)), BigInt(amountMinor));
        assert.ok(payers.every((p) => p.paidMinor >= 1));
        assert.deepEqual(payers.map((p) => p.memberId), ids, "no selected payer is dropped");
        assert.deepEqual(warnings, []);
        assert.deepEqual(engine.validatePayers(payers, amountMinor, "INR"), payers);
      }
    );
  });
});

/* ================================================================== */
describe("parsing and formatting properties", () => {
  const currencies = ["INR", "JPY", "KWD"];

  test("parseMoney(formatMoney(x)) = x for every valid amount", (t) => {
    forAll(
      t,
      "money round trip",
      30,
      (rng) => {
        const code = rng.pick(currencies);
        return { code, minor: rng.amount(engine.getCurrency(code).maxMinor) };
      },
      ({ code, minor }) => {
        assert.equal(engine.parseMoney(engine.formatMoney(minor, code), code), minor);
      }
    );
  });

  test("decimal text parses exactly; extra decimals are rejected, never rounded", (t) => {
    forAll(
      t,
      "money parse",
      31,
      (rng) => {
        const whole = rng.int(0, 10_000_000);
        const decimals = rng.int(0, 3);
        let fraction = "";
        for (let i = 0; i < decimals; i += 1) fraction += String(rng.int(0, 9));
        return { whole, fraction, text: decimals ? `${whole}.${fraction}` : String(whole) };
      },
      ({ whole, fraction, text }) => {
        if (fraction.length > 2) {
          rejectsWith(() => engine.parseMoney(text, "INR"), "INVALID_AMOUNT");
          return;
        }
        const expected = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
        if (expected < 1n || expected > BigInt(INR_MAX)) {
          rejectsWith(() => engine.parseMoney(text, "INR"), "AMOUNT_OUT_OF_RANGE");
        } else {
          assert.equal(engine.parseMoney(text, "INR"), Number(expected));
        }
      }
    );
  });

  test("random text never parses to anything but a valid amount", (t) => {
    const alphabet = "0123456789.,-+e ₹x%";
    forAll(
      t,
      "money fuzz",
      32,
      (rng) => {
        let text = "";
        const length = rng.int(0, 16);
        for (let i = 0; i < length; i += 1) text += alphabet[rng.int(0, alphabet.length - 1)];
        return { text };
      },
      ({ text }) => {
        let value;
        try {
          value = engine.parseMoney(text, "INR");
        } catch (error) {
          assert.ok(error instanceof SplitError);
          assert.ok(["INVALID_AMOUNT", "AMOUNT_OUT_OF_RANGE"].includes(error.code));
          return;
        }
        assert.ok(Number.isSafeInteger(value) && value >= 1 && value <= INR_MAX);
        assert.equal(engine.parseMoney(engine.formatMoney(value, "INR"), "INR"), value);
      }
    );
  });

  test("share units and basis points round-trip through text", (t) => {
    forAll(
      t,
      "share/percent round trip",
      33,
      (rng) => ({ units: rng.int(0, 100_000), bps: rng.int(0, 10_000) }),
      ({ units, bps }) => {
        assert.equal(engine.parseShareUnits(engine.formatShareUnits(units)), units);
        assert.equal(engine.parsePercentBps(engine.formatPercentBps(bps)), bps);
      }
    );
  });
});

/* ================================================================== */
/* Phase 4 — pairwise balance breakdown and suggested payments         */
/* (financial rules §5.4, §6; phase-4 plan §2.3, §10)                  */
/* ================================================================== */
const simplification = require("../../src/services/split/engine/simplify");
const {
  referenceLoop,
  referenceExactFirst,
  referenceSimplify,
  minimumTransfers,
  referenceNettedPairs,
  flowsOf,
} = require("./helpers/reference");

/** Balances with Σ = 0: small spans make ties and exact matches common; large ones test magnitude. */
const genBalances = (rng) => {
  const n = rng.int(0, 14);
  const ids = rng.memberIds(n);
  if (n === 0) return [];
  const span = rng.pick([1, 3, 6, 12, 50, 10_000, 1_000_000_000]);
  const values = [];
  for (let i = 0; i < n - 1; i += 1) values.push(rng.chance(15) ? 0 : rng.int(-span, span));
  if (rng.chance(30) && n >= 3) values[1] = -values[0]; // force an exact pair
  values.push(-values.reduce((a, b) => a + b, 0));
  return ids.map((memberId, i) => ({ memberId, balanceMinor: values[i] }));
};

const asMap = (balances) => new Map(balances.map((b) => [b.memberId, BigInt(b.balanceMinor)]));
const nonZeroMap = (map) => new Map([...map].filter(([, v]) => v !== 0n));
const sameFlows = (actual, expected) => {
  const a = nonZeroMap(actual);
  const e = nonZeroMap(expected);
  assert.equal(a.size, e.size, "same set of members with a non-zero position");
  for (const [id, v] of e) assert.equal(a.get(id), v, `member ${id}`);
};

describe("suggested payments — simplify properties (I3, I4, I7)", () => {
  test("preserves every balance, ≤ n − 1 positive payments, never longer than the loop, matches the reference", (t) => {
    forAll(t, "simplify core", 40, genBalances, (balances) => {
      const result = engine.simplify(balances);
      const map = asMap(balances);
      const n = nonZeroMap(map).size;
      sameFlows(flowsOf(result), map); // I3: Σ in − Σ out = balance for every member
      assert.ok(result.length <= Math.max(0, n - 1), "≤ n − 1 payments");
      for (const p of result) {
        assert.ok(Number.isSafeInteger(p.amountMinor) && p.amountMinor > 0, "positive safe integer");
        assert.notEqual(p.from, p.to);
        assert.ok(map.get(p.from) < 0n && map.get(p.to) > 0n, "only debtors pay and only creditors receive");
      }
      const loop = simplification.loopOnly(balances);
      const exact = simplification.exactFirst(balances);
      assert.ok(result.length <= loop.length, "never longer than the loop alone");
      // independent reference: same rules written differently
      assert.deepEqual(loop, referenceLoop(map));
      assert.deepEqual(exact, referenceExactFirst(map));
      assert.deepEqual(result, referenceSimplify(balances).result);
    });
  });

  test("deterministic: any input order gives byte-identical output", (t) => {
    forAll(t, "simplify order independence", 41, genBalances, (balances, rng) => {
      const expected = JSON.stringify(engine.simplify(balances));
      for (let i = 0; i < 3; i += 1) assert.equal(JSON.stringify(engine.simplify(rng.shuffle(balances))), expected);
    });
  });

  test("never below the true minimum; the exact-match pass keeps the minimum reachable", (t) => {
    forAll(
      t,
      "simplify vs optimum",
      42,
      (rng) => {
        const balances = genBalances(rng).slice(0, 10);
        const total = balances.reduce((a, b) => a + b.balanceMinor, 0);
        if (balances.length > 0) balances[balances.length - 1] = { ...balances[balances.length - 1], balanceMinor: balances[balances.length - 1].balanceMinor - total };
        return balances;
      },
      (balances) => {
        const values = balances.map((b) => b.balanceMinor).filter((v) => v !== 0);
        const optimum = minimumTransfers(values);
        const result = engine.simplify(balances);
        assert.ok(result.length >= optimum, "no algorithm beats the optimum (sanity of the reference)");
        // Exact pairs taken first: pairs + optimum(rest) = optimum(all)
        const map = asMap(balances);
        const exact = simplification.exactFirst(balances);
        const pairs = exact.filter((p) => map.get(p.to) === BigInt(p.amountMinor) && map.get(p.from) === -BigInt(p.amountMinor));
        const paired = new Set(pairs.flatMap((p) => [p.from, p.to]));
        const rest = values.length === 0 ? [] : balances.filter((b) => b.balanceMinor !== 0 && !paired.has(b.memberId)).map((b) => b.balanceMinor);
        assert.equal(pairs.length + minimumTransfers(rest), optimum, "exact-match pass keeps the optimum reachable");
      }
    );
  });

  test("balances that don't add up to zero are refused", (t) => {
    forAll(
      t,
      "simplify rejects Σ ≠ 0",
      43,
      (rng) => {
        const balances = genBalances(rng);
        if (balances.length === 0) return [{ memberId: "A", balanceMinor: 1 }];
        const i = rng.int(0, balances.length - 1);
        return balances.map((b, j) => (j === i ? { ...b, balanceMinor: b.balanceMinor + rng.pick([-1, 1]) } : b));
      },
      (balances) => rejectsWith(() => engine.simplify(balances), "ENGINE_INVARIANT_VIOLATION"),
      1000
    );
  });
});

describe("pairwise balance breakdown — nettedPairs properties (I2)", () => {
  const genEdges = (rng) => {
    const ids = rng.memberIds(rng.int(2, 10));
    const count = rng.int(0, 40);
    const edges = [];
    for (let i = 0; i < count; i += 1) {
      const [from, to] = rng.shuffle(ids).slice(0, 2);
      edges.push({ from, to, amountMinor: rng.chance(30) ? rng.int(1, 5) : rng.amount(INR_MAX) });
    }
    return edges;
  };

  test("rows reproduce every member's flow, one direction per pair, no zero rows, reference match, order independent", (t) => {
    forAll(t, "nettedPairs", 44, genEdges, (edges, rng) => {
      const rows = engine.nettedPairs(edges);
      sameFlows(flowsOf(rows), flowsOf(edges));
      const pairs = new Set();
      for (const r of rows) {
        assert.ok(Number.isSafeInteger(r.amountMinor) && r.amountMinor > 0);
        const key = [r.from, r.to].sort().join("|");
        assert.ok(!pairs.has(key), "one row per pair");
        pairs.add(key);
      }
      assert.deepEqual(rows, referenceNettedPairs(edges));
      assert.equal(JSON.stringify(engine.nettedPairs(rng.shuffle(edges))), JSON.stringify(rows));
    });
  });
});

describe("ledger scenarios — all five methods, multiple payers, reversals (I1, I2, I3)", () => {
  /** A random valid expense among \`people\`, or null when the engine rightly refuses it (tiny amounts). */
  const genExpense = (rng, people) => {
    const method = rng.pick(["equal", "exact", "percentage", "shares", "itemized"]);
    const subset = (min) => rng.shuffle(people).slice(0, rng.int(min, people.length));
    let amountMinor;
    let splitInput;
    if (method === "itemized") {
      const items = [];
      for (let i = rng.int(1, 4); i > 0; i -= 1) {
        items.push({ label: `Item ${i}`, amountMinor: rng.chance(20) ? rng.int(1, 5) : rng.int(1, 1_000_000), consumers: subset(1).map((memberId) => (rng.chance(30) ? { memberId, shareUnits: rng.int(1, 300) } : { memberId })) });
      }
      const itemsTotal = items.reduce((a, b) => a + b.amountMinor, 0);
      const adjustments = { taxMinor: rng.int(0, 5000), serviceMinor: rng.chance(30) ? rng.int(0, 3000) : 0, tipMinor: rng.int(0, 5000), discountMinor: rng.chance(30) ? rng.int(0, itemsTotal) : 0 };
      amountMinor = itemsTotal + adjustments.taxMinor + adjustments.serviceMinor + adjustments.tipMinor - adjustments.discountMinor;
      if (amountMinor < 1) return null;
      splitInput = { items, adjustments };
    } else {
      amountMinor = rng.chance(20) ? rng.int(1, 60) : rng.int(1, 10_000_000);
      const who = subset(1);
      if (method === "equal") splitInput = { participants: who };
      if (method === "exact") {
        if (amountMinor < who.length) return null;
        const parts = rng.partition(amountMinor, who.length);
        splitInput = { exact: who.map((memberId, i) => ({ memberId, amountMinor: parts[i] })) };
      }
      if (method === "percentage") {
        const parts = rng.partition(10000, who.length);
        splitInput = { percent: who.map((memberId, i) => ({ memberId, bps: parts[i] })) };
      }
      if (method === "shares") splitInput = { shares: who.map((memberId) => ({ memberId, shareUnits: rng.int(1, 100_000) })) };
    }
    const payerIds = rng.shuffle(people).slice(0, rng.int(1, Math.min(10, people.length, amountMinor)));
    const paid = rng.partition(amountMinor, payerIds.length);
    const input = { amountMinor, currency: "INR", payers: payerIds.map((memberId, i) => ({ memberId, paidMinor: paid[i] })), splitMethod: method, splitInput };
    try {
      return engine.computeExpense(input);
    } catch (error) {
      if (error instanceof SplitError && error.code === "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS") return null;
      throw error;
    }
  };

  test("Σ balances = 0; breakdown and suggestions reproduce every balance after expenses and reversals", (t) => {
    forAll(
      t,
      "ledger scenario",
      45,
      (rng) => {
        const people = rng.memberIds(rng.int(2, 12));
        const entries = [];
        const methods = new Set();
        for (let i = rng.int(1, 25); i > 0; i -= 1) {
          const expense = genExpense(rng, people);
          if (!expense) continue;
          methods.add(expense.splitMethod);
          const entry = engine.entryFromNets(expense.nets);
          entries.push(entry);
          if (rng.chance(15)) entries.push(engine.negateEntry(entry)); // deleted expense
        }
        return { people, entries, methods: [...methods] };
      },
      ({ entries }) => {
        const balances = new Map();
        const edges = [];
        for (const entry of entries) {
          for (const p of entry.postings) balances.set(p.memberId, (balances.get(p.memberId) || 0n) + BigInt(p.deltaMinor));
          edges.push(...entry.edges);
        }
        assert.equal([...balances.values()].reduce((a, b) => a + b, 0n), 0n, "I1: Σ balances = 0");
        sameFlows(flowsOf(engine.nettedPairs(edges)), balances); // I2
        const list = [...balances].map(([memberId, v]) => ({ memberId, balanceMinor: Number(v) }));
        const suggested = engine.simplify(list);
        sameFlows(flowsOf(suggested), balances); // I3
        assert.ok(suggested.length <= Math.max(0, nonZeroMap(balances).size - 1));
      },
      Math.max(200, Math.floor(RUNS / 5))
    );
  });
});

after(() => {
  const lines = counts.map(([name, runs]) => `  ${name.padEnd(28)} ${runs}`);
  console.log(
    `\nRandomized cases: ${totalCases} (seed base ${BASE_SEED}, ${RUNS} per property); ` +
      `minimum-share rejections checked: ${minimumShareRejections}\n${lines.join("\n")}`
  );
});
