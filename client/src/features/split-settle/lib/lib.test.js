/**
 * Unit tests for the Split & Settle client helpers (run with
 * `npm run test:unit`; node:test, no extra dependencies). The helpers
 * are pure modules, so they run in Node without a browser.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { createdByText, groupActions, memberActions, sortMembers } from "./permissions.js";
import { validateName, validateEmail, groupBody, placeholderBody, cleanText } from "./validation.js";
import { errorMessage, errorCode } from "./errors.js";
import { newIdempotencyKey, IDEMPOTENCY_KEY_PATTERN } from "./idempotency.js";
import { isSplitSettleEnabled } from "./flags.js";

const member = (overrides) => ({
  id: "m",
  displayName: "X",
  role: "member",
  status: "active",
  isPlaceholder: false,
  isAnonymized: false,
  isMe: false,
  ...overrides,
});

const groupAs = (role, overrides = {}) => ({
  access: "active",
  type: "home",
  status: "active",
  me: { memberId: "me", role },
  permissions: { canAddMembers: role !== "member" },
  ...overrides,
});

describe("permissions (mirror of security §3.2)", () => {
  test("owner: everything except leave", () => {
    assert.deepEqual(groupActions(groupAs("owner")), {
      edit: true,
      addMembers: true,
      archive: true,
      unarchive: false,
      delete: true,
      transferOwnership: true,
      leave: false,
    });
  });

  test("admin: edit and archive, not delete or transfer; may leave", () => {
    const actions = groupActions(groupAs("admin"));
    assert.equal(actions.edit, true);
    assert.equal(actions.archive, true);
    assert.equal(actions.delete, false);
    assert.equal(actions.transferOwnership, false);
    assert.equal(actions.leave, true);
  });

  test("member: add only when the server allows; never edit", () => {
    assert.equal(groupActions(groupAs("member")).edit, false);
    assert.equal(groupActions(groupAs("member")).addMembers, false);
    assert.equal(groupActions(groupAs("member", { permissions: { canAddMembers: true } })).addMembers, true);
  });

  test("former members, archived and direct groups", () => {
    const former = groupActions({ access: "former", type: "home", status: "active", me: { memberId: "x" } });
    assert.ok(Object.values(former).every((v) => v === false));
    const archived = groupActions(groupAs("admin", { status: "archived" }));
    assert.equal(archived.edit, false);
    assert.equal(archived.unarchive, true);
    assert.equal(archived.leave, false);
    const direct = groupActions(groupAs("member", { type: "direct" }));
    assert.ok(Object.values(direct).every((v) => v === false));
  });

  test("member rows: never the owner, never yourself; placeholders get invite/rename", () => {
    const admin = groupAs("admin");
    assert.equal(memberActions(admin, member({ role: "owner" })).remove, false);
    assert.equal(memberActions(admin, member({ isMe: true })).remove, false);
    assert.deepEqual(memberActions(admin, member({ isPlaceholder: true })), {
      changeRole: false,
      rename: true,
      invite: true,
      remove: true,
      makeOwner: false,
    });
    assert.equal(memberActions(groupAs("owner"), member({})).makeOwner, true);
    assert.equal(memberActions(groupAs("owner"), member({ isPlaceholder: true })).makeOwner, false);
    assert.equal(memberActions(groupAs("member"), member({})).remove, false);
    assert.equal(memberActions(admin, member({ status: "left" })).remove, false);
  });

  test("sortMembers: neutral — active by name (owner not pinned first), then former", () => {
    const sorted = sortMembers([
      member({ displayName: "Zed", status: "left" }),
      member({ displayName: "Bea" }),
      member({ displayName: "Al", role: "admin" }),
      member({ displayName: "Owen", role: "owner" }),
      member({ displayName: "Amy" }),
    ]);
    assert.deepEqual(sorted.map((m) => m.displayName), ["Al", "Amy", "Bea", "Owen", "Zed"]);
  });

  test("createdByText: 'Created by [member name]' attribution", () => {
    const group = {
      members: [
        member({ id: "m1", displayName: "Asha", role: "owner" }),
        member({ id: "m2", displayName: "Bala", isMe: true }),
        member({ id: "m3", displayName: "Chitra", status: "left" }),
      ],
    };
    assert.equal(createdByText(group, { createdByMember: "m1" }), "Created by Asha");
    assert.equal(createdByText(group, { createdByMember: "m2" }), "Created by you");
    assert.equal(createdByText(group, { createdByMember: "m3" }), "Created by Chitra (left the group)");
    assert.equal(createdByText(group, { createdByMember: "gone" }), "Created by a former member");
    assert.equal(createdByText(group, {}), null);
  });
});

describe("validation", () => {
  test("names: required, trimmed, at most 60, control characters removed", () => {
    assert.equal(validateName("   "), "Name is required.");
    assert.equal(validateName("x".repeat(61)), "Name must be at most 60 characters.");
    assert.equal(validateName("x".repeat(60)), null);
    assert.equal(cleanText("  a\u0000b\u0007 "), "ab");
    assert.equal(validateName(undefined, "Group name"), "Group name is required.");
  });

  test("emails are optional but must look valid", () => {
    assert.equal(validateEmail(""), null);
    assert.equal(validateEmail("a@b.co"), null);
    assert.notEqual(validateEmail("nope"), null);
  });

  test("request bodies contain only accepted fields", () => {
    assert.deepEqual(groupBody({ name: " Trip ", type: "trip", currency: "INR", membersCanAddMembers: false }), {
      name: "Trip",
      type: "trip",
      currency: "INR",
      settings: { membersCanAddMembers: false },
    });
    assert.deepEqual(placeholderBody({ displayName: " Ravi ", email: " R@X.IO " }), { displayName: "Ravi", email: "r@x.io" });
    assert.deepEqual(placeholderBody({ displayName: "Ravi", email: "" }), { displayName: "Ravi" });
  });
});

describe("errors", () => {
  test("offline vs server messages vs field messages", () => {
    assert.match(errorMessage(new Error("Network Error")), /offline/);
    assert.equal(errorMessage({ response: { data: { code: "GROUP_LOCKED" } } }), "Balances are being verified. Changes are paused.");
    assert.equal(errorMessage({ response: { data: { code: "X", message: "Server says" } } }), "Server says");
    assert.equal(
      errorMessage({ response: { data: { code: "VALIDATION_ERROR", message: "m", details: { fields: [{ field: "name", message: "Too long" }] } } } }),
      "Too long"
    );
    assert.equal(errorCode({ response: { data: { code: "NOT_FOUND" } } }), "NOT_FOUND");
    assert.equal(errorCode(null), null);
  });
});

describe("idempotency keys", () => {
  test("valid for the server pattern and unique", () => {
    const keys = new Set(Array.from({ length: 200 }, () => newIdempotencyKey()));
    assert.equal(keys.size, 200);
    for (const key of keys) assert.match(key, IDEMPOTENCY_KEY_PATTERN);
  });

  test("fallback without randomUUID uses getRandomValues", () => {
    const key = newIdempotencyKey({ getRandomValues: (bytes) => bytes.fill(7) });
    assert.equal(key, "H".repeat(24));
    assert.match(key, IDEMPOTENCY_KEY_PATTERN);
  });
});

test("feature flag is off outside Vite", () => {
  assert.equal(isSplitSettleEnabled(), false);
});
