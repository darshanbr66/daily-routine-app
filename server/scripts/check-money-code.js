/**
 * Static guard for financial code (financial rules §1.2, testing strategy §5).
 *
 * Fails when Split & Settle finance code uses a pattern that produces or
 * hides floating-point money:
 *   - parseFloat / parseInt, toFixed / toPrecision / toExponential
 *     (called or merely referenced, e.g. x["toFixed"], Math["round"] or
 *     const pf = parseFloat)
 *   - any use of Math except Math.max / min / abs / sign (catches
 *     Math.round, Math["floor"], const { ceil } = Math, aliases of Math)
 *   - × 100 / ÷ 100 (also *=, /= and BigInt 100n)
 *   - decimal or exponent number literals in code (0.01, 1e2, 1.5)
 *   - integer truncation tricks: ~~x, x | 0, x >> 0, x >>> 0
 *
 * Rules apply to code only: comments, string contents and regular
 * expression literals are blanked first by a small lexer, while the
 * expressions inside template literals (`${…}`) are still checked.
 *
 * A line that legitimately needs a flagged pattern (not on money) can be
 * allowed only with a real trailing line comment that gives a reason of at
 * least 10 characters:
 *     // money-ok: <reason>
 * Allowed lines are always printed so they stay visible in review.
 *
 * Coverage: every .js/.cjs/.mjs/.jsx/.ts/.tsx file under server/src and
 * client/src whose path has a folder or file name starting with "split"
 * is scanned (so new split folders are picked up automatically), and the
 * check fails if any file in REQUIRED_FILES is missing from the scan.
 *
 * Usage: node scripts/check-money-code.js   (exit code 1 on findings)
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const SCAN_ROOTS = [path.join(ROOT, "server", "src"), path.join(ROOT, "client", "src")];
const EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx"]);
const SKIP_DIRECTORIES = new Set(["node_modules", "dist", "build", "coverage"]);

/** The financial engine; the check fails if any of these is not scanned. */
const REQUIRED_FILES = [
  "server/src/services/split/engine/allocate.js",
  "server/src/services/split/engine/currencies.js",
  "server/src/services/split/engine/index.js",
  "server/src/services/split/engine/money.js",
  "server/src/services/split/engine/netting.js",
  "server/src/services/split/engine/payers.js",
  "server/src/services/split/engine/simplify.js",
  "server/src/services/split/engine/splitMethods.js",
  "server/src/services/split/engine/validate.js",
  "server/src/services/split/reconciliationCore.js",
  "server/src/services/split/reconciliation.service.js",
  "server/src/services/split/canonical.js",
  "server/src/utils/split/SplitError.js",
];

const FORBIDDEN = [
  [/\bparse(Float|Int)\b/, "parseFloat/parseInt"],
  [/\bto(Fixed|Precision|Exponential)\b/, "toFixed/toPrecision/toExponential"],
  [/\bMath\b(?!\s*\.\s*(max|min|abs|sign)\b)/, "Math (only max/min/abs/sign allowed)"],
  [/[*/]=?\s*100(?![\d_.eExXoObB])/, "× 100 / ÷ 100 (also 100n)"],
  [/(?<![\w$.])(\d[\d_]*\.\d*|\.\d+|\d[\d_]*(\.\d*)?[eE][+-]?\d+)(?![\w$])/, "decimal or exponent number literal"],
  [/~~/, "~~ truncation"],
  [/(?<![|])\|(?![|=])\s*0(?![\w.])/, "| 0 truncation"],
  [/>>>?\s*0(?![\w.])/, ">> 0 truncation"],
];

/** Checked on the raw line: a forbidden name hidden in a computed member access, e.g. x["toFixed"]. */
const FORBIDDEN_RAW = [
  [/\[\s*(['"`])(to(Fixed|Precision|Exponential)|round|floor|ceil|trunc|parse(Float|Int))\1\s*\]/, "forbidden name in computed member access"],
];

const ALLOW_COMMENT = /^\s*money-ok:\s*(\S.{9,})$/;

/** Characters after which a "/" starts a regular expression, not a division. */
const REGEX_PRECEDERS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const REGEX_KEYWORDS = /(?:^|[^\w$])(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

/**
 * Splits source into code (comments, string contents and regex literals
 * replaced by spaces; newlines kept) and the line comments per line.
 */
const lex = (source) => {
  let code = "";
  const lineComments = new Map(); // line index → comment text
  let line = 0;
  let i = 0;
  const templateDepth = []; // brace depth at which each open template resumes
  let braceDepth = 0;

  const blank = (ch) => {
    if (ch === "\n") line += 1;
    return ch === "\n" || ch === "\r" ? ch : " ";
  };
  const lastCodeChar = () => {
    const trimmed = code.replace(/\s+$/, "");
    return { char: trimmed.slice(-1), text: trimmed };
  };
  const readQuoted = (quote) => {
    code += quote;
    i += 1;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") {
        code += blank(source[i]);
        i += 1;
      }
      if (source[i] === "\n" && quote !== "`") break; // unterminated: stop at end of line
      code += blank(source[i] || "");
      i += 1;
    }
    if (source[i] === quote) {
      code += quote;
      i += 1;
    }
  };
  // reads template text up to the closing ` or the next ${
  const readTemplateText = () => {
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        code += blank(ch) + blank(source[i + 1] || "");
        i += 2;
      } else if (ch === "`") {
        code += "`";
        i += 1;
        return;
      } else if (ch === "$" && source[i + 1] === "{") {
        code += "${";
        i += 2;
        templateDepth.push(braceDepth);
        braceDepth += 1;
        return;
      } else {
        code += blank(ch);
        i += 1;
      }
    }
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      lineComments.set(line, source.slice(i + 2, stop).replace(/\r$/, ""));
      code += " ".repeat(stop - i);
      i = stop;
    } else if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      for (let k = i; k < stop; k += 1) code += blank(source[k]);
      i = stop;
    } else if (ch === "'" || ch === '"') {
      readQuoted(ch);
    } else if (ch === "`") {
      code += "`";
      i += 1;
      readTemplateText();
    } else if (ch === "/") {
      const { char, text } = lastCodeChar();
      if (REGEX_PRECEDERS.has(char) || REGEX_KEYWORDS.test(text)) {
        code += "/";
        i += 1;
        let inClass = false;
        while (i < source.length && source[i] !== "\n") {
          const c = source[i];
          if (c === "\\") {
            code += "  ";
            i += 2;
            continue;
          }
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) break;
          code += " ";
          i += 1;
        }
        if (source[i] === "/") {
          code += "/";
          i += 1;
          while (/[a-z]/i.test(source[i] || "")) code += source[i++]; // flags
        }
      } else {
        code += ch;
        i += 1;
      }
    } else if (ch === "{") {
      braceDepth += 1;
      code += ch;
      i += 1;
    } else if (ch === "}") {
      braceDepth -= 1;
      if (templateDepth.length > 0 && templateDepth[templateDepth.length - 1] === braceDepth) {
        templateDepth.pop();
        code += "}";
        i += 1;
        readTemplateText();
      } else {
        code += ch;
        i += 1;
      }
    } else {
      if (ch === "\n") line += 1;
      code += ch;
      i += 1;
    }
  }
  return { codeLines: code.split(/\r?\n/), lineComments };
};

/**
 * Scans one source text. Returns { findings: [{ line, label, text }],
 * allowed: [{ line, reason, text }] } with 1-based line numbers.
 */
const scanSource = (source) => {
  const originalLines = source.split(/\r?\n/);
  const { codeLines, lineComments } = lex(source);
  const findings = [];
  const allowed = [];
  codeLines.forEach((codeLine, index) => {
    const raw = originalLines[index] || "";
    const hits = [
      ...FORBIDDEN.filter(([pattern]) => pattern.test(codeLine)),
      ...FORBIDDEN_RAW.filter(([pattern]) => pattern.test(raw)),
    ].map(([, label]) => label);
    if (hits.length === 0) return;
    const text = raw.trim();
    const allow = ALLOW_COMMENT.exec(lineComments.get(index) || "");
    if (allow) {
      allowed.push({ line: index + 1, reason: allow[1].trim(), text });
      return;
    }
    for (const label of hits) findings.push({ line: index + 1, label, text });
  });
  return { findings, allowed };
};

const isSplitPath = (relative) => relative.split(/[\\/]/).some((segment) => /^split/i.test(segment));

const listFiles = (directory) => {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return SKIP_DIRECTORIES.has(entry.name) ? [] : listFiles(full);
    return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
};

/** All finance files to scan, as repository-relative paths with "/". */
const collectFiles = () =>
  SCAN_ROOTS.flatMap(listFiles)
    .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
    .filter(isSplitPath)
    .sort();

const run = () => {
  const files = collectFiles();
  const missing = REQUIRED_FILES.filter((file) => !files.includes(file));
  const findings = [];
  const allowed = [];
  for (const file of files) {
    const result = scanSource(fs.readFileSync(path.join(ROOT, file), "utf8"));
    result.findings.forEach((f) => findings.push(`${file}:${f.line}  ${f.label}  →  ${f.text}`));
    result.allowed.forEach((a) => allowed.push(`${file}:${a.line}  (${a.reason})  →  ${a.text}`));
  }

  let failed = false;
  if (missing.length > 0) {
    console.error(`Required finance files were not scanned (moved or renamed? update REQUIRED_FILES):\n${missing.join("\n")}`);
    failed = true;
  }
  if (findings.length > 0) {
    console.error(`Forbidden money patterns found (financial rules §1.2):\n${findings.join("\n")}`);
    failed = true;
  }
  if (allowed.length > 0) console.log(`Lines allowed with "money-ok" (review these):\n${allowed.join("\n")}`);
  if (failed) process.exit(1);
  console.log(`Money code check passed (${files.length} files, ${REQUIRED_FILES.length} required, ${allowed.length} allowed lines).`);
};

if (require.main === module) run();

module.exports = { scanSource, collectFiles, isSplitPath, REQUIRED_FILES };
