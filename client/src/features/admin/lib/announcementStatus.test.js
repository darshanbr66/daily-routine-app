import assert from "node:assert/strict";
import { test } from "node:test";

import { actionsFor, isLive, progressOf } from "./announcementStatus.js";

test("actions follow the status", () => {
  assert.deepEqual(actionsFor({ status: "draft" }), ["edit", "schedule", "delete"]);
  assert.deepEqual(actionsFor({ status: "scheduled", startedAt: null }), ["unschedule", "pause", "cancel"]);
  assert.deepEqual(actionsFor({ status: "scheduled", startedAt: "2027-01-01" }), ["pause", "cancel"]);
  assert.deepEqual(actionsFor({ status: "completed" }), []);
  assert.deepEqual(actionsFor({ status: "something new" }), []);
});

test("progress never shows 100% while emails are open", () => {
  assert.deepEqual(progressOf(undefined), { total: 0, done: 0, percent: 0 });
  assert.deepEqual(progressOf({ sent: 1, bounced: 1, pending: 2 }), { total: 4, done: 2, percent: 50 });
  assert.equal(progressOf({ sent: 999, retry: 1 }).percent, 99);
  assert.equal(progressOf({ sent: 2, skipped: 1 }).percent, 100);
});

test("only scheduled and sending ones are refreshed", () => {
  assert.equal(isLive({ status: "sending" }), true);
  assert.equal(isLive({ status: "paused" }), false);
});
