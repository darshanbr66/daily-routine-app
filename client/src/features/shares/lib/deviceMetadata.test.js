import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  NOT_AVAILABLE,
  browserLabel,
  deviceLabel,
  deviceRows,
  locationLabel,
} from "./deviceMetadata.js";

const desktop = {
  deviceType: "desktop",
  os: "Windows",
  osVersion: "10/11",
  browser: "Edge",
  browserVersion: "131",
  location: null,
};

const mobile = {
  deviceType: "mobile",
  os: "iOS",
  osVersion: "17.1.2",
  browser: "Safari",
  browserVersion: "17",
  location: null,
};

describe("device details for the owner's activity view", () => {
  test("desktop browser", () => {
    assert.equal(deviceLabel(desktop), "Desktop · Windows 10/11");
    assert.equal(browserLabel(desktop), "Edge 131");
  });

  test("mobile browser", () => {
    assert.equal(deviceLabel(mobile), "Mobile · iOS 17.1.2");
    assert.equal(browserLabel(mobile), "Safari 17");
  });

  test("partial details show what is known", () => {
    assert.equal(deviceLabel({ deviceType: "tablet" }), "Tablet");
    assert.equal(deviceLabel({ os: "Linux" }), "Linux");
    assert.equal(browserLabel({ browser: "Firefox" }), "Firefox");
  });

  test("missing details read 'Not available', never invented", () => {
    const empty = {
      deviceType: null,
      os: null,
      osVersion: null,
      browser: null,
      browserVersion: null,
      location: null,
    };
    assert.equal(deviceLabel(empty), NOT_AVAILABLE);
    assert.equal(browserLabel(empty), NOT_AVAILABLE);
    assert.equal(locationLabel(empty), NOT_AVAILABLE);
    assert.equal(NOT_AVAILABLE, "Not available");
    assert.equal(deviceLabel({ deviceType: "spaceship" }), NOT_AVAILABLE);
  });

  test("location only when the server provided one", () => {
    assert.equal(locationLabel(desktop), NOT_AVAILABLE);
    assert.equal(
      locationLabel({ location: { city: "Mysuru", region: "Karnataka", country: "IN" } }),
      "Mysuru, Karnataka, IN"
    );
    assert.equal(locationLabel({ location: { country: "IN" } }), "IN");
  });

  test("rows: none for accounts; never an IP", () => {
    assert.equal(deviceRows(undefined, "x"), null);
    const rows = deviceRows({ ...desktop, ip: "203.0.113.9" }, "17 Dec 2026, 9:00 PM");
    assert.deepEqual(rows.map((r) => r.label), ["Edited", "Device", "Browser", "Approx. location"]);
    assert.equal(rows[0].value, "17 Dec 2026, 9:00 PM");
    assert.ok(!JSON.stringify(rows).includes("203.0.113.9"));
    assert.equal(deviceRows(desktop, "")[0].value, NOT_AVAILABLE);
  });
});
