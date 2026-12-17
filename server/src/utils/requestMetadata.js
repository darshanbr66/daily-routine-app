const net = require("net");

/**
 * Request metadata for anonymous public-link edits (audit only).
 *
 * Free and local: device, OS and browser come from the User-Agent header;
 * the IP from Express (req.ip), which honours the app's TRUST_PROXY
 * setting. Forwarding headers are never read here, so a client can't
 * choose the IP that gets recorded.
 *
 * Deliberately coarse: device class, OS name/version and browser
 * name/major version. No fingerprinting (no screen, fonts, language,
 * plugins, client hints), no GPS.
 *
 * None of this identifies a person: user agents can be changed freely
 * and IPs are shared and reassigned.
 */

const MAX_USER_AGENT_LENGTH = 512;

const clean = (value) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim()
    : "";

// Version from a regex match: "17_1_2" -> "17.1.2"; at most 3 parts
const version = (raw, parts = 3) =>
  raw
    ? String(raw).replace(/_/g, ".").split(".").slice(0, parts).join(".")
    : null;

const WINDOWS_VERSIONS = {
  "10.0": "10/11", // Windows 11 still reports NT 10.0
  "6.3": "8.1",
  "6.2": "8",
  "6.1": "7",
};

const parseOs = (ua) => {
  let m;

  if ((m = ua.match(/Windows Phone(?: OS)? ([\d.]+)/))) {
    return { os: "Windows Phone", osVersion: version(m[1], 2) };
  }
  if ((m = ua.match(/Windows NT ([\d.]+)/))) {
    return { os: "Windows", osVersion: WINDOWS_VERSIONS[m[1]] || null };
  }
  if ((m = ua.match(/\biPad\b.*?OS ([\d_]+)/))) {
    return { os: "iPadOS", osVersion: version(m[1]) };
  }
  if ((m = ua.match(/\b(?:iPhone|iPod)\b.*?OS ([\d_]+)/))) {
    return { os: "iOS", osVersion: version(m[1]) };
  }
  if ((m = ua.match(/Android ([\d.]+)/))) {
    return { os: "Android", osVersion: version(m[1], 2) };
  }
  if (/\bAndroid\b/.test(ua)) return { os: "Android", osVersion: null };
  if (/\bCrOS\b/.test(ua)) return { os: "ChromeOS", osVersion: null };
  if ((m = ua.match(/Mac OS X ([\d_.]+)/))) {
    return { os: "macOS", osVersion: version(m[1]) };
  }
  if (/\bMacintosh\b/.test(ua)) return { os: "macOS", osVersion: null };
  if (/\bLinux\b|\bX11\b/.test(ua)) return { os: "Linux", osVersion: null };

  return { os: null, osVersion: null };
};

// Order matters: most browsers also claim to be Chrome and Safari
const BROWSERS = [
  ["Edge", /\b(?:Edg|EdgA|EdgiOS)\/(\d+)/],
  ["Opera", /\b(?:OPR|OPiOS)\/(\d+)/],
  ["Samsung Internet", /\bSamsungBrowser\/(\d+)/],
  ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+)/],
  ["Chrome", /\b(?:Chrome|CriOS)\/(\d+)/],
  ["Safari", /\bVersion\/(\d+)(?:[\d.]*)\s+(?:Mobile\/\S+\s+)?Safari\//],
];

const parseBrowser = (ua) => {
  for (const [name, pattern] of BROWSERS) {
    const m = ua.match(pattern);
    if (m) return { browser: name, browserVersion: m[1] };
  }
  return { browser: null, browserVersion: null };
};

/**
 * desktop | mobile | tablet, or null when it can't be told.
 * iPads in "desktop mode" (iPadOS 13+) report themselves as a Mac and
 * are counted as desktop: there is no reliable way to tell from the
 * header alone.
 */
const parseDeviceType = (ua, os) => {
  if (/\b(?:iPad|Tablet|PlayBook|Silk|Kindle)\b/i.test(ua)) return "tablet";
  if (os === "Android" && !/\bMobile\b/.test(ua)) return "tablet";
  if (/\b(?:Mobi|iPhone|iPod|Windows Phone)\b/i.test(ua)) return "mobile";
  if (/\bAndroid\b/.test(ua)) return "mobile";
  if (["Windows", "macOS", "Linux", "ChromeOS"].includes(os)) return "desktop";
  return null;
};

const UNKNOWN_DEVICE = Object.freeze({
  deviceType: null,
  os: null,
  osVersion: null,
  browser: null,
  browserVersion: null,
});

/**
 * Parse a User-Agent header. Missing, non-string, oversized or
 * unrecognised values give nulls ("Not available"), never guesses.
 */
const parseUserAgent = (header) => {
  const ua = clean(header);

  // Real user agents always contain product/version tokens ("x/1.0")
  if (!ua || ua.length > MAX_USER_AGENT_LENGTH || !ua.includes("/")) {
    return { ...UNKNOWN_DEVICE };
  }

  const { os, osVersion } = parseOs(ua);
  const { browser, browserVersion } = parseBrowser(ua);

  return {
    deviceType: parseDeviceType(ua, os),
    os,
    osVersion,
    browser,
    browserVersion,
  };
};

/**
 * The client IP as Express determined it: the socket address, or the
 * forwarded address only when TRUST_PROXY says the proxy in front is
 * trusted. Normalised (IPv4-mapped IPv6 -> IPv4); null if missing or
 * not an IP.
 */
const clientIp = (req) => {
  const raw = typeof req?.ip === "string" ? req.ip.trim() : "";
  const ip = raw.startsWith("::ffff:") && net.isIPv4(raw.slice(7))
    ? raw.slice(7)
    : raw;
  return net.isIP(ip) ? ip : null;
};

/**
 * Approximate location from an IP. Only a local, free IP database may be
 * used (no external or paid service). None is installed in this project,
 * so the location is always unavailable (null) rather than guessed.
 */
const locateIp = () => null;

/**
 * Everything captured for an anonymous public-link edit.
 * `ip` is kept apart from the rest: it is stored separately with a
 * retention limit and never returned by the API.
 */
const requestMetadata = (req) => {
  const ip = clientIp(req);

  return {
    device: {
      ...parseUserAgent(req?.headers?.["user-agent"]),
      location: locateIp(ip),
    },
    ip,
  };
};

module.exports = {
  MAX_USER_AGENT_LENGTH,
  parseUserAgent,
  clientIp,
  locateIp,
  requestMetadata,
};
