import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  LINK_EDITOR_WARNING,
  currentLink,
  expiresAtFor,
  initialAccessMode,
  linkChanges,
  linkStatus,
  maskedLink,
} from "./linkSharing.js";
import { redactUrl } from "../../../lib/redactUrl.js";

const NOW = new Date("2026-12-17T10:00:00.000Z");

describe("editor warning", () => {
  test("uses the exact required wording", () => {
    assert.equal(
      LINK_EDITOR_WARNING,
      "Anyone with this link can edit this note. Only share it with people you trust."
    );
  });
});

describe("expiresAtFor", () => {
  test("keep -> unchanged, never -> null, days -> ISO date", () => {
    assert.equal(expiresAtFor("keep", NOW), undefined);
    assert.equal(expiresAtFor("never", NOW), null);
    assert.equal(expiresAtFor("7", NOW), "2026-12-24T10:00:00.000Z");
    assert.equal(expiresAtFor("1", NOW), "2026-12-18T10:00:00.000Z");
  });

  test("anything else means no expiry", () => {
    assert.equal(expiresAtFor("-3", NOW), null);
    assert.equal(expiresAtFor("abc", NOW), null);
    assert.equal(expiresAtFor(undefined, NOW), null);
  });
});

describe("link status", () => {
  test("active, expired by the server or by the clock, revoked", () => {
    const now = NOW.getTime();
    assert.equal(linkStatus(null, now), "none");
    assert.equal(linkStatus({ status: "active" }, now), "active");
    assert.equal(linkStatus({ status: "expired" }, now), "expired");
    assert.equal(linkStatus({ status: "revoked" }, now), "revoked");
    assert.equal(
      linkStatus({ status: "active", expiresAt: "2026-12-17T09:59:59Z" }, now),
      "expired"
    );
    assert.equal(
      linkStatus({ status: "active", expiresAt: "2026-12-18T00:00:00Z" }, now),
      "active"
    );
  });

  test("currentLink skips revoked links", () => {
    assert.equal(currentLink(undefined), null);
    assert.equal(currentLink([{ _id: "a", status: "revoked" }]), null);
    assert.equal(
      currentLink([{ _id: "b", status: "expired" }, { _id: "a", status: "revoked" }])._id,
      "b"
    );
  });
});

describe("initialAccessMode", () => {
  test("opens on the public link when there is one, else on people sharing", () => {
    assert.equal(initialAccessMode({ links: [{ status: "active" }] }), "link");
    assert.equal(
      initialAccessMode({ links: [{ status: "revoked" }], share: { access: "restricted" } }),
      "restricted"
    );
    assert.equal(initialAccessMode({ share: { access: "public" } }), "link");
    assert.equal(initialAccessMode({}), "link");
  });
});

describe("linkChanges", () => {
  const link = { permission: "view", includeAttachments: true, expiresAt: null };

  test("nothing changed -> null", () => {
    assert.equal(
      linkChanges(link, { permission: "view", includeAttachments: true, expiry: "keep" }),
      null
    );
    assert.equal(
      linkChanges(link, { permission: "view", includeAttachments: true, expiry: "never" }),
      null,
      "'never' on a link without expiry is not a change"
    );
    assert.equal(linkChanges(null, { permission: "edit" }), null);
  });

  test("permission, attachments and expiry changes", () => {
    assert.deepEqual(
      linkChanges(link, { permission: "edit", includeAttachments: false, expiry: "keep" }),
      { permission: "edit", includeAttachments: false }
    );

    const changes = linkChanges(link, {
      permission: "view",
      includeAttachments: true,
      expiry: "30",
    });
    assert.deepEqual(Object.keys(changes), ["expiresAt"]);
    assert.ok(new Date(changes.expiresAt) > new Date());

    assert.deepEqual(
      linkChanges(
        { ...link, expiresAt: "2027-01-01T00:00:00Z" },
        { permission: "view", includeAttachments: true, expiry: "never" }
      ),
      { expiresAt: null }
    );
  });
});

describe("token safety", () => {
  test("masked links show only the hint", () => {
    assert.equal(maskedLink("https://app.example/", "Ab9_"), "https://app.example/s/••••••••Ab9_");
  });

  test("tokens are redacted from logged URLs", () => {
    const token = "A".repeat(20) + "_-" + "b".repeat(21);
    assert.equal(
      redactUrl(`/shares/public/${token}/attachments/123`),
      "/shares/public/[redacted]/attachments/123"
    );
    assert.equal(redactUrl(`https://app.example/s/${token}`), "https://app.example/s/[redacted]");
    assert.equal(redactUrl("/notes/123"), "/notes/123");
    assert.equal(redactUrl(undefined), "");
  });
});
