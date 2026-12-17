/**
 * Device and IP metadata for anonymous public-link edits: User-Agent
 * parsing, client IP and trusted-proxy handling. No database needed.
 */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");

const {
  MAX_USER_AGENT_LENGTH,
  parseUserAgent,
  clientIp,
  locateIp,
  requestMetadata,
} = require("../src/utils/requestMetadata");

const UA = {
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  windowsChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
  linuxFirefox:
    "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  chromebook:
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1.2 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidFirefox:
    "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
  androidTabletSamsung:
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Safari/537.36",
  ipad:
    "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
};

describe("User-Agent: desktop browsers", () => {
  test("Windows / Edge", () => {
    assert.deepEqual(parseUserAgent(UA.windowsEdge), {
      deviceType: "desktop",
      os: "Windows",
      osVersion: "10/11",
      browser: "Edge",
      browserVersion: "131",
    });
  });

  test("Windows / Chrome (major version only)", () => {
    const d = parseUserAgent(UA.windowsChrome);
    assert.equal(d.browser, "Chrome");
    assert.equal(d.browserVersion, "131");
  });

  test("macOS / Safari, Linux / Firefox, ChromeOS / Chrome", () => {
    assert.deepEqual(parseUserAgent(UA.macSafari), {
      deviceType: "desktop",
      os: "macOS",
      osVersion: "10.15.7",
      browser: "Safari",
      browserVersion: "17",
    });
    assert.deepEqual(parseUserAgent(UA.linuxFirefox), {
      deviceType: "desktop",
      os: "Linux",
      osVersion: null,
      browser: "Firefox",
      browserVersion: "133",
    });
    const cros = parseUserAgent(UA.chromebook);
    assert.equal(cros.deviceType, "desktop");
    assert.equal(cros.os, "ChromeOS");
  });
});

describe("User-Agent: mobile and tablet browsers", () => {
  test("iPhone / Safari and Chrome", () => {
    assert.deepEqual(parseUserAgent(UA.iphoneSafari), {
      deviceType: "mobile",
      os: "iOS",
      osVersion: "17.1.2",
      browser: "Safari",
      browserVersion: "17",
    });
    const chrome = parseUserAgent(UA.iphoneChrome);
    assert.equal(chrome.deviceType, "mobile");
    assert.equal(chrome.browser, "Chrome");
    assert.equal(chrome.os, "iOS");
  });

  test("Android phone / Chrome and Firefox", () => {
    assert.deepEqual(parseUserAgent(UA.androidChrome), {
      deviceType: "mobile",
      os: "Android",
      osVersion: "14",
      browser: "Chrome",
      browserVersion: "131",
    });
    const fx = parseUserAgent(UA.androidFirefox);
    assert.equal(fx.deviceType, "mobile");
    assert.equal(fx.browser, "Firefox");
  });

  test("tablets: Android without 'Mobile', iPad", () => {
    const samsung = parseUserAgent(UA.androidTabletSamsung);
    assert.equal(samsung.deviceType, "tablet");
    assert.equal(samsung.browser, "Samsung Internet");
    const ipad = parseUserAgent(UA.ipad);
    assert.equal(ipad.deviceType, "tablet");
    assert.equal(ipad.os, "iPadOS");
    assert.equal(ipad.osVersion, "16.6");
  });
});

describe("User-Agent: missing or malformed", () => {
  const UNKNOWN = {
    deviceType: null,
    os: null,
    osVersion: null,
    browser: null,
    browserVersion: null,
  };

  test("missing, empty, non-string -> all unavailable", () => {
    for (const value of [undefined, null, "", "   ", 42, {}, ["Mozilla/5.0"]]) {
      assert.deepEqual(parseUserAgent(value), UNKNOWN, String(value));
    }
  });

  test("garbage, oversized, control characters -> no guesses", () => {
    assert.deepEqual(parseUserAgent("hello world"), UNKNOWN);
    assert.deepEqual(
      parseUserAgent(`${UA.windowsChrome} ${"x".repeat(MAX_USER_AGENT_LENGTH)}`),
      UNKNOWN
    );
    const injected = parseUserAgent(`${UA.androidChrome}\r\nX-Evil: 1\u0000`);
    assert.equal(injected.os, "Android");
    assert.ok(!JSON.stringify(injected).includes("Evil"));
  });

  test("non-browser clients are not given a device", () => {
    const curl = parseUserAgent("curl/8.4.0");
    assert.equal(curl.deviceType, null);
    assert.equal(curl.browser, null);
  });
});

describe("client IP", () => {
  test("taken from req.ip only; IPv4-mapped addresses normalised", () => {
    assert.equal(clientIp({ ip: "203.0.113.7" }), "203.0.113.7");
    assert.equal(clientIp({ ip: "::ffff:198.51.100.4" }), "198.51.100.4");
    assert.equal(clientIp({ ip: "2001:db8::1" }), "2001:db8::1");
  });

  test("missing or invalid IP -> null", () => {
    for (const req of [undefined, {}, { ip: "" }, { ip: null }, { ip: "not-an-ip" }, { ip: 12 }]) {
      assert.equal(clientIp(req), null);
    }
    const meta = requestMetadata({ headers: {} });
    assert.equal(meta.ip, null);
    assert.equal(meta.device.deviceType, null);
  });

  test("forwarding headers are never read directly", () => {
    const req = {
      ip: "10.0.0.5",
      headers: { "x-forwarded-for": "203.0.113.99", "x-real-ip": "203.0.113.98" },
    };
    assert.equal(requestMetadata(req).ip, "10.0.0.5");
  });

  test("location is unavailable (no local IP database), never guessed", () => {
    assert.equal(locateIp("8.8.8.8"), null);
    assert.equal(requestMetadata({ ip: "8.8.8.8", headers: {} }).device.location, null);
  });
});

describe("trusted proxy handling (real Express)", () => {
  const appWith = (trustProxy) => {
    const app = express();
    if (trustProxy !== undefined) app.set("trust proxy", trustProxy);
    app.get("/", (req, res) => res.json(requestMetadata(req)));
    return app;
  };

  test("no trusted proxy: X-Forwarded-For is ignored", async () => {
    const res = await request(appWith())
      .get("/")
      .set("X-Forwarded-For", "203.0.113.50")
      .set("User-Agent", UA.windowsChrome);
    assert.notEqual(res.body.ip, "203.0.113.50");
    assert.match(res.body.ip, /^(127\.0\.0\.1|::1)$/);
    assert.equal(res.body.device.os, "Windows");
  });

  test("one trusted hop: the address the proxy saw is used", async () => {
    const res = await request(appWith(1))
      .get("/")
      .set("X-Forwarded-For", "203.0.113.50");
    assert.equal(res.body.ip, "203.0.113.50");
  });

  test("one trusted hop: addresses a client prepended are ignored", async () => {
    // The client sent "1.2.3.4"; the trusted proxy appended what it saw
    const res = await request(appWith(1))
      .get("/")
      .set("X-Forwarded-For", "1.2.3.4, 203.0.113.50");
    assert.equal(res.body.ip, "203.0.113.50");
  });

  test("malformed forwarding header falls back safely", async () => {
    const res = await request(appWith(1)).get("/").set("X-Forwarded-For", "not-an-ip");
    assert.equal(res.body.ip, null);
  });
});
