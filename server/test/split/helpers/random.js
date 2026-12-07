/**
 * Seeded pseudo-random generator for property tests (testing strategy
 * §2.2). mulberry32 produces uint32 values; integers in a range are drawn
 * with BigInt so no floating-point arithmetic is involved. The seed is
 * reported with every failure so any case can be reproduced.
 */
const mulberry32 = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
};

const HEX = "0123456789abcdef";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

const createRandom = (seed) => {
  const next = mulberry32(seed);

  /** Uniform-ish integer in [min, max] (inclusive). */
  const int = (min, max) => {
    const low = BigInt(min);
    const range = BigInt(max) - low + 1n;
    const raw = (BigInt(next()) << 32n) | BigInt(next());
    return Number(low + (raw % range));
  };

  const chance = (percent) => int(1, 100) <= percent;
  const pick = (list) => list[int(0, list.length - 1)];

  const shuffle = (list) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  /** `count` unique member ids: ObjectId-like hex or short mixed ids. */
  const memberIds = (count) => {
    const ids = new Set();
    const hexStyle = chance(50);
    while (ids.size < count) {
      if (hexStyle) {
        let id = "";
        for (let i = 0; i < 24; i += 1) id += HEX[int(0, 15)];
        ids.add(id);
      } else {
        let id = "";
        const length = int(1, 6);
        for (let i = 0; i < length; i += 1) id += LETTERS[int(0, LETTERS.length - 1)];
        ids.add(id);
      }
    }
    return [...ids];
  };

  /** Splits `total` (≥ parts) into `parts` positive integers. */
  const partition = (total, parts) => {
    if (parts === 1) return [total];
    const cuts = new Set();
    while (cuts.size < parts - 1) cuts.add(int(1, total - 1));
    const sorted = [...cuts].sort((a, b) => a - b);
    const result = [];
    let previous = 0;
    for (const cut of sorted) {
      result.push(cut - previous);
      previous = cut;
    }
    result.push(total - previous);
    return result;
  };

  /** Amounts biased towards edge cases: tiny, typical and near the maximum. */
  const amount = (max) => {
    const bucket = int(1, 10);
    if (bucket <= 2) return int(1, Math.min(max, 60));
    if (bucket <= 7) return int(1, Math.min(max, 10_000_000));
    if (bucket <= 9) return int(1, max);
    return int(Math.max(1, max - 1000), max);
  };

  return { int, chance, pick, shuffle, memberIds, partition, amount };
};

module.exports = { createRandom };
