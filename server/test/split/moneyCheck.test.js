/**
 * Self-test of the static money-code check (scripts/check-money-code.js,
 * financial rules §1.2, testing strategy §5): known bypasses are caught,
 * legitimate code is not flagged, and every engine file is scanned.
 */
const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const { scanSource, collectFiles, isSplitPath, REQUIRED_FILES } = require("../../scripts/check-money-code");

const flagged = (source) => scanSource(source).findings.length > 0;

describe("money-code check", () => {
  test("catches forbidden patterns and known bypasses", () => {
    const bad = [
      "const x = parseFloat(text);",
      "const x = Number.parseFloat(text);",
      "const pf = parseFloat; pf(text);",
      "const n = parseInt(text, 10);",
      "const s = amount.toFixed(2);",
      "const s = amount.toFixed (2);",
      'const s = amount["toFixed"](2);',
      "const s = amount['toPrecision'](4);",
      "const s = amount.toExponential();",
      "const r = Math.round(x);",
      "const r = Math.floor(x);",
      "const r = Math . ceil(x);",
      'const r = Math["trunc"](x);',
      "const { round } = Math;",
      "const m = Math; m.round(x);",
      "const paise = rupees * 100;",
      "const paise = rupees*100;",
      "const rupees = paise / 100;",
      "paise *= 100;",
      "const p = rupees * 100n;",
      "const p = rupees * 1e2;",
      "const p = rupees / 0.01;",
      "const p = rupees * 0.01;",
      "const p = .5 * x;",
      "const t = (x / 3) | 0;",
      "const t = ~~(x / 3);",
      "const t = (x / 3) >> 0;",
      "const t = (x / 3) >>> 0;",
      "const s = `${amount * 100}`;",
      "const s = `${amount.toFixed(2)} paid`;",
    ];
    for (const source of bad) assert.ok(flagged(source), `not caught: ${source}`);
  });

  test("the money-ok escape needs a real line comment with a reason", () => {
    assert.ok(flagged("Math.round(x); // money-ok: x"), "reason too short");
    assert.ok(flagged('const s = "money-ok: in a string"; Math.round(x);'), "string is not a comment");
    assert.ok(flagged("Math.round(x); /* money-ok: block comment is not enough */"));
    const allowed = scanSource("const i = Math.round(x); // money-ok: pixel index, not money");
    assert.deepEqual(allowed.findings, []);
    assert.equal(allowed.allowed.length, 1);
    assert.equal(allowed.allowed[0].reason, "pixel index, not money");
  });

  test("does not flag comments, strings, regex literals or allowed integer code", () => {
    const good = [
      "// ₹0.01 is 1 paisa; never Math.round, toFixed or × 100",
      "/* parseFloat(x) * 100 */ const a = 1;",
      'const hint = "Enter 1.5 or 0.25 shares, 0.01 at least";',
      "const t = `rate 0.5 for ${count} people`;",
      "const re = /^\\d+(\\.\\d{1,2})?$/;",
      "if (/^[A-Z]{3}$/.test(code)) run();",
      "const s = text.replace(/0+$/, \"\");",
      "const m = Math.max(a, b) + Math.min(c, d) + Math.abs(e) + Math.sign(f);",
      "const y = a / 1000;",
      "const z = 10_000 + 100_000 + 1000;",
      "const q = (b ?? 0) + (c || 0); const s = a | b;",
      "const n = Number(bigValue);",
      "const v = 10n ** BigInt(exponent);",
      "x.toString(10);",
    ];
    for (const source of good) assert.deepEqual(scanSource(source).findings, [], `false positive: ${source}`);
  });

  test("reports the right line numbers across multi-line comments and templates", () => {
    const source = ["/*", " * 0.01", " */", "const s = `a", "b ${x * 100}`;", "const ok = 1;"].join("\n");
    assert.deepEqual(scanSource(source).findings.map((f) => f.line), [5]);
  });

  test("every financial engine file is scanned, and new split folders are picked up", () => {
    const files = collectFiles();
    for (const required of REQUIRED_FILES) assert.ok(files.includes(required), `${required} is not scanned`);
    assert.ok(REQUIRED_FILES.length >= 8);
    assert.ok(isSplitPath("server/src/controllers/split/expense.controller.js"));
    assert.ok(isSplitPath("server/src/models/SplitExpense.js"));
    assert.ok(isSplitPath("client/src/features/split-settle/preview.js"));
    assert.ok(!isSplitPath("server/src/services/notes.service.js"));
  });

  test("the current financial code passes", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const root = path.join(__dirname, "..", "..", "..");
    for (const file of collectFiles()) {
      const { findings } = scanSource(fs.readFileSync(path.join(root, file), "utf8"));
      assert.deepEqual(findings, [], file);
    }
  });
});
