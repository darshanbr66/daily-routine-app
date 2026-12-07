/**
 * Static guard for financial code (financial rules §1.2, testing strategy §5).
 *
 * Fails when Split & Settle finance code uses a pattern that produces or
 * hides floating-point money: parseFloat, toFixed, × 100 / ÷ 100,
 * Math.round / floor / ceil / trunc. A line that legitimately needs one
 * (not on money) can be allowed with a trailing comment:
 *     // money-ok: <reason>
 *
 * Usage: node scripts/check-money-code.js   (exit code 1 on findings)
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const DIRECTORIES = [
  path.join(ROOT, "server", "src", "services", "split"),
  path.join(ROOT, "server", "src", "utils", "split"),
  path.join(ROOT, "client", "src", "features", "split-settle"), // later phases; skipped while absent
];

const FORBIDDEN = [
  [/\bparseFloat\s*\(/, "parseFloat"],
  [/\.toFixed\s*\(/, "toFixed"],
  [/\*\s*100(?![\d_])/, "* 100"],
  [/\/\s*100(?![\d_])/, "/ 100"],
  [/\bMath\.(round|floor|ceil|trunc)\s*\(/, "Math rounding"],
];

const EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx"]);

const listFiles = (directory) => {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
};

const findings = [];
let scanned = 0;

for (const file of DIRECTORIES.flatMap(listFiles)) {
  scanned += 1;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.includes("money-ok:")) return;
    for (const [pattern, label] of FORBIDDEN) {
      if (pattern.test(line)) {
        findings.push(`${path.relative(ROOT, file)}:${index + 1}  ${label}  →  ${line.trim()}`);
      }
    }
  });
}

if (findings.length > 0) {
  console.error(`Forbidden money patterns found (financial rules §1.2):\n${findings.join("\n")}`);
  process.exit(1);
}
console.log(`Money code check passed (${scanned} files).`);
