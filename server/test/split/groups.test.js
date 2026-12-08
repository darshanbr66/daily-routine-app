/**
 * Split & Settle Phase 2 — groups, members, invites, permissions.
 *
 * Integration + authorization tests against the real Express app on a
 * single-node replica set (transactions on). The database is a throwaway
 * in-memory MongoDB (see ../helpers/isolation.js).
 *
 * Ledger entries and settlements don't exist until Phases 3 and 5; the
 * leave/remove/delete guards already read those collections, so a few
 * tests seed raw documents there to prove the guards hold.
 */
process.env.TEST_TOPOLOGY = "replset";
const { assertLocalDatabase } = require("../helpers/isolation");

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

require("../../src/config/mail").sendEmail = async () => ({});

const { MongoMemoryReplSet } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

let mongod;
let app;
let User, SplitGroup, SplitActivity, SplitInvite, SplitIdempotencyKey;
let lockService, activityService;
let generateAccessToken;

const users = {};
const as = (who) => ({ Authorization: `Bearer ${users[who].token}` });
const api = () => request(app);
const base = "/api/v1/split";
const newKey = () => crypto.randomBytes(12).toString("base64url");

const makeUser = async (key, firstName, lastName, extra = {}) => {
  const email = `${key}@example.test`;
  const user = await User.create({ firstName, lastName, email, password: "x".repeat(60), ...extra });
  users[key] = {
    id: String(user._id),
    name: `${firstName} ${lastName}`,
    token: generateAccessToken({ id: user._id, email, role: "user" }),
  };
};

const expectStatus = (res, status, code) => {
  assert.equal(res.status, status, `${res.req && res.req.method} ${res.req && res.req.path} → ${JSON.stringify(res.body)}`);
  if (code) assert.equal(res.body.code, code, JSON.stringify(res.body));
  return res.body;
};

const createGroup = async (who, body = {}) => {
  const res = await api().post(`${base}/groups`).set(as(who)).send({ name: "Flat 4B", ...body });
  return expectStatus(res, 201).data;
};

const getGroup = (who, id) => api().get(`${base}/groups/${id}`).set(as(who));

const addMember = async (who, groupId, body) => {
  const res = await api().post(`${base}/groups/${groupId}/members`).set(as(who)).send(body);
  return expectStatus(res, 201).data;
};

const memberOf = (view, userKey) => view.members.find((m) => m.userId === users[userKey].id);

const leave = (who, groupId, key = newKey()) =>
  api().post(`${base}/groups/${groupId}/leave`).set(as(who)).set("Idempotency-Key", key).send({});

const remove = (who, groupId, memberId, key = newKey()) =>
  api().delete(`${base}/groups/${groupId}/members/${memberId}`).set(as(who)).set("Idempotency-Key", key);

const activityOf = (groupId) => SplitActivity.find({ group: groupId }).sort({ createdAt: 1, _id: 1 }).lean();

/** A group with owner A, admin B, member C, placeholder "Ravi". */
const standardGroup = async () => {
  let view = await createGroup("a", {
    members: [{ userId: users.b.id }, { userId: users.c.id }, { displayName: "Ravi", email: "Ravi@Example.test" }],
  });
  const b = memberOf(view, "b");
  const res = await api().patch(`${base}/groups/${view.id}/members/${b.id}`).set(as("a")).send({ role: "admin" });
  view = expectStatus(res, 200).data;
  return {
    view,
    id: view.id,
    owner: memberOf(view, "a"),
    admin: memberOf(view, "b"),
    member: memberOf(view, "c"),
    placeholder: view.members.find((m) => m.isPlaceholder),
  };
};

/** Raw seeding of a future ledger entry (Phase 3 shape) and the cached balance. */
const seedBalance = async (groupId, memberId, otherId, amount, { cache = true } = {}) => {
  const group = new mongoose.Types.ObjectId(groupId);
  // A schema-valid ledger entry (database design §3.6): next sequence, a
  // recovery-style correction source, balanced postings and matching edge.
  const current = await mongoose.connection.collection("split_groups").findOne({ _id: group }, { projection: { ledgerSeq: 1 } });
  const creditor = new mongoose.Types.ObjectId(amount > 0 ? memberId : otherId);
  const debtor = new mongoose.Types.ObjectId(amount > 0 ? otherId : memberId);
  await mongoose.connection.collection("split_ledger_entries").insertOne({
    group,
    sequence: (current.ledgerSeq || 0) + 1,
    kind: "correction",
    source: { type: "recovery", id: new mongoose.Types.ObjectId(), version: 1 },
    reverses: null,
    postings: [
      { member: new mongoose.Types.ObjectId(memberId), deltaMinor: amount },
      { member: new mongoose.Types.ObjectId(otherId), deltaMinor: -amount },
    ],
    edges: [{ from: debtor, to: creditor, amountMinor: amount > 0 ? amount : -amount }],
    currency: "INR",
    actorUser: null,
    createdAt: new Date(),
  });
  await mongoose.connection.collection("split_groups").updateOne(
    { _id: group },
    {
      $inc: { ledgerSeq: 1 },
      ...(cache
        ? {
            $set: {
              "members.$[m].balanceMinor": amount,
              "members.$[o].balanceMinor": -amount,
            },
          }
        : {}),
    },
    cache
      ? {
          arrayFilters: [
            { "m._id": new mongoose.Types.ObjectId(memberId) },
            { "o._id": new mongoose.Types.ObjectId(otherId) },
          ],
        }
      : {}
  );
};

before(async () => {
  process.env.SPLIT_SETTLE_ENABLED = "true";
  process.env.SPLIT_GROUP_WRITE_LIMIT = "100000";
  process.env.SPLIT_INVITE_LIMIT = "100000";

  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);

  app = require("../../src/app.js");
  User = require("../../src/models/User.js");
  SplitGroup = require("../../src/models/split/SplitGroup.js");
  SplitActivity = require("../../src/models/split/SplitActivity.js");
  SplitInvite = require("../../src/models/split/SplitInvite.js");
  SplitIdempotencyKey = require("../../src/models/split/SplitIdempotencyKey.js");
  lockService = require("../../src/services/split/lock.service.js");
  activityService = require("../../src/services/split/activity.service.js");
  ({ generateAccessToken } = require("../../src/utils/jwt.js"));
  await Promise.all([SplitGroup, SplitActivity, SplitInvite, SplitIdempotencyKey].map((model) => model.init()));

  await makeUser("a", "Asha", "Owner");
  await makeUser("b", "Bala", "Admin");
  await makeUser("c", "Chitra", "Member");
  await makeUser("d", "Dev", "Outsider");
  await makeUser("e", "Esha", "Invitee");
  await makeUser("f", "Farid", "Second");
  await makeUser("g", "Gita", "Spare");
  await makeUser("admin", "App", "Admin", { role: "admin" });
  await makeUser("blocked", "Blocked", "User", { status: "blocked" });
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

/* ------------------------------------------------------------------ */

describe("feature flag and authentication", () => {
  test("flag off → every split route is 404; flag on → reachable", async () => {
    process.env.SPLIT_SETTLE_ENABLED = "false";
    try {
      expectStatus(await api().get(`${base}/groups`).set(as("a")), 404);
      expectStatus(await api().post(`${base}/groups`).set(as("a")).send({ name: "x" }), 404);
    } finally {
      process.env.SPLIT_SETTLE_ENABLED = "true";
    }
    expectStatus(await api().get(`${base}/groups`).set(as("a")), 200);
  });

  test("no token → 401", async () => {
    expectStatus(await api().get(`${base}/groups`), 401);
    expectStatus(await api().post(`${base}/groups`).send({ name: "x" }), 401);
  });

  test("unknown split route → 404 with module error shape", async () => {
    const body = expectStatus(await api().get(`${base}/nope`).set(as("a")), 404, "NOT_FOUND");
    assert.equal(body.success, false);
  });
});

describe("create group and validation", () => {
  test("creator becomes owner; registered and placeholder members; INR default", async () => {
    const view = await createGroup("a", {
      type: "trip",
      icon: "🏖",
      members: [{ userId: users.b.id }, { displayName: "  Ravi  ", email: "RAVI@example.test" }],
    });
    assert.equal(view.currency, "INR");
    assert.equal(view.type, "trip");
    assert.equal(view.access, "active");
    assert.equal(view.me.role, "owner");
    assert.equal(view.members.length, 3);
    const placeholder = view.members.find((m) => m.isPlaceholder);
    assert.equal(placeholder.displayName, "Ravi");
    assert.equal(placeholder.email, "ravi@example.test", "owner sees the placeholder email");
    assert.equal(memberOf(view, "b").displayName, "Bala Admin");
    assert.equal(memberOf(view, "b").role, "member");
    assert.ok(view.members.every((m) => m.balanceMinor === 0 && Number.isInteger(m.balanceMinor)));
    assert.deepEqual(view.settings, { simplifyDebts: true, membersCanAddMembers: true });
    assert.equal(view.permissions.canDelete, true);

    const log = await activityOf(view.id);
    assert.deepEqual(log.map((a) => a.action), ["group_created", "member_added", "member_added"]);
  });

  test("rejects bad input with 400 / 422 and never stores anything", async () => {
    const before = await SplitGroup.countDocuments();
    const cases = [
      [{}, 400, "VALIDATION_ERROR"],
      [{ name: "" }, 400, "VALIDATION_ERROR"],
      [{ name: "x".repeat(61) }, 400, "VALIDATION_ERROR"],
      [{ name: 42 }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", type: "direct" }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", color: "neon" }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", currency: "USD" }, 422, "CURRENCY_NOT_ENABLED"],
      [{ name: "ok", currency: "JPY" }, 422, "CURRENCY_NOT_ENABLED"],
      [{ name: "ok", currency: "inr" }, 422, "CURRENCY_NOT_ENABLED"],
      [{ name: "ok", members: "x" }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", members: [{ userId: "nope" }] }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", members: [{ displayName: "Z", email: "not-an-email" }] }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", members: [{ userId: users.b.id, displayName: "B" }] }, 400, "VALIDATION_ERROR"],
      [{ name: "ok", members: [{ userId: users.b.id }, { userId: users.b.id }] }, 422, "DUPLICATE_MEMBER"],
      [{ name: "ok", members: [{ userId: users.a.id }] }, 422, "DUPLICATE_MEMBER"],
      [{ name: "ok", members: [{ userId: users.blocked.id }] }, 422, "USER_NOT_AVAILABLE"],
      [{ name: "ok", members: [{ userId: new mongoose.Types.ObjectId().toHexString() }] }, 422, "USER_NOT_AVAILABLE"],
    ];
    for (const [body, status, code] of cases) {
      expectStatus(await api().post(`${base}/groups`).set(as("a")).send(body), status, code);
    }
    assert.equal(await SplitGroup.countDocuments(), before);
  });

  test("mass assignment is impossible: unknown fields are rejected", async () => {
    for (const field of ["ledgerSeq", "writeSeq", "financialLock", "status", "createdBy", "directKey", "role", "_id"]) {
      expectStatus(
        await api().post(`${base}/groups`).set(as("a")).send({ name: "x", [field]: "anything" }),
        400,
        "VALIDATION_ERROR"
      );
    }
    const view = await createGroup("a");
    for (const field of ["ledgerSeq", "financialLock", "status", "members", "directKey"]) {
      expectStatus(
        await api().patch(`${base}/groups/${view.id}`).set(as("a")).send({ [field]: 1 }),
        400,
        "VALIDATION_ERROR"
      );
    }
    const res = await api()
      .post(`${base}/groups/${view.id}/members`)
      .set(as("a"))
      .send({ displayName: "X", role: "owner" });
    expectStatus(res, 400, "VALIDATION_ERROR");
    const res2 = await api()
      .post(`${base}/groups/${view.id}/members`)
      .set(as("a"))
      .send({ displayName: "X", balanceMinor: 500 });
    expectStatus(res2, 400, "VALIDATION_ERROR");
  });

  test("a group can't start with more than 50 members", async () => {
    const members = Array.from({ length: 50 }, (_, i) => ({ displayName: `P${i}` }));
    expectStatus(await api().post(`${base}/groups`).set(as("a")).send({ name: "Big", members }), 422, "MEMBER_LIMIT_REACHED");
  });

  test("create with Idempotency-Key replays the same group", async () => {
    const key = newKey();
    const send = () => api().post(`${base}/groups`).set(as("a")).set("Idempotency-Key", key).send({ name: "Once" });
    const first = expectStatus(await send(), 201).data;
    const second = await send();
    expectStatus(second, 200);
    assert.equal(second.headers["idempotent-replayed"], "true");
    assert.equal(second.body.data.id, first.id);
    assert.equal(await SplitGroup.countDocuments({ name: "Once" }), 1);
    const reused = await api().post(`${base}/groups`).set(as("a")).set("Idempotency-Key", key).send({ name: "Other" });
    expectStatus(reused, 422, "IDEMPOTENCY_KEY_REUSED");
  });
});

describe("visibility and access levels", () => {
  test("non-members, app admins, bad and unknown ids all get the same 404", async () => {
    const { id } = await standardGroup();
    const notFound = [
      await getGroup("d", id),
      await getGroup("admin", id),
      await getGroup("a", new mongoose.Types.ObjectId().toHexString()),
      await getGroup("a", "not-an-id"),
      await getGroup("a", "{\"$ne\":null}"),
    ];
    for (const res of notFound) expectStatus(res, 404, "NOT_FOUND");
    assert.deepEqual(notFound[0].body, notFound[2].body, "outsider and unknown look identical");
    expectStatus(await api().patch(`${base}/groups/${id}`).set(as("d")).send({ name: "Mine" }), 404, "NOT_FOUND");
    expectStatus(await api().post(`${base}/groups/${id}/members`).set(as("admin")).send({ displayName: "X" }), 404);
    expectStatus(await leave("d", id), 404);
  });

  test("placeholder emails only for owner/admin; never registered users' emails", async () => {
    const g = await standardGroup();
    const asOwner = (await getGroup("a", g.id)).body.data;
    const asAdmin = (await getGroup("b", g.id)).body.data;
    const asMember = (await getGroup("c", g.id)).body.data;
    assert.equal(asOwner.members.find((m) => m.isPlaceholder).email, "ravi@example.test");
    assert.equal(asAdmin.members.find((m) => m.isPlaceholder).email, "ravi@example.test");
    assert.equal("email" in asMember.members.find((m) => m.isPlaceholder), false);
    for (const view of [asOwner, asAdmin, asMember]) {
      const text = JSON.stringify(view);
      for (const key of ["a", "b", "c"]) assert.equal(text.includes(`${key}@example.test`), false);
    }
    assert.equal(asMember.permissions.canManageMembers, false);
    assert.equal(asMember.permissions.canAddMembers, true);
  });

  test("list shows active memberships; former only with include=former; direct groups hidden", async () => {
    const g = await standardGroup();
    const list = expectStatus(await api().get(`${base}/groups`).set(as("c")), 200).data;
    assert.ok(list.some((s) => s.id === g.id && s.access === "active" && s.myRole === "member" && s.memberCount === 4));
    expectStatus(await leave("c", g.id), 200);
    const after = expectStatus(await api().get(`${base}/groups`).set(as("c")), 200).data;
    assert.equal(after.some((s) => s.id === g.id), false);
    const withFormer = expectStatus(await api().get(`${base}/groups?include=former`).set(as("c")), 200).data;
    const former = withFormer.find((s) => s.id === g.id);
    assert.equal(former.access, "former");
    assert.equal(former.myRole, null);
    expectStatus(await api().get(`${base}/groups?include=all`).set(as("c")), 400, "VALIDATION_ERROR");
    const outsider = expectStatus(await api().get(`${base}/groups`).set(as("d")), 200).data;
    assert.equal(outsider.some((s) => s.id === g.id), false);
  });
});

describe("former members are read-only", () => {
  test("left member sees a limited view and every write is 403 READ_ONLY_FORMER_MEMBER", async () => {
    const g = await standardGroup();
    expectStatus(await leave("c", g.id), 200);
    // members who join after they left are not shown to them
    await addMember("a", g.id, { displayName: "Later" });

    const view = expectStatus(await getGroup("c", g.id), 200).data;
    assert.equal(view.access, "former");
    assert.equal(view.me.status, "left");
    assert.equal(view.me.memberId, g.member.id);
    assert.equal(view.me.balanceMinor, 0);
    for (const hidden of ["settings", "permissions", "type", "balancesAsOfSequence"]) assert.equal(hidden in view, false);
    assert.deepEqual(Object.keys(view.members[0]).sort(), ["displayName", "id"]);
    assert.equal(view.members.some((m) => m.displayName === "Later"), false);
    assert.equal(JSON.stringify(view).includes("@example.test"), false);

    const writes = [
      api().patch(`${base}/groups/${g.id}`).set(as("c")).send({ name: "Hijack" }),
      api().post(`${base}/groups/${g.id}/members`).set(as("c")).send({ displayName: "X" }),
      api().patch(`${base}/groups/${g.id}/members/${g.placeholder.id}`).set(as("c")).send({ displayName: "Y" }),
      api().post(`${base}/groups/${g.id}/archive`).set(as("c")),
      api().delete(`${base}/groups/${g.id}`).set(as("c")),
      api().post(`${base}/groups/${g.id}/members/${g.placeholder.id}/invite`).set(as("c")),
      remove("c", g.id, g.placeholder.id),
      leave("c", g.id),
      api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as("c")).set("Idempotency-Key", newKey()).send({ toMemberId: g.admin.id }),
    ];
    for (const res of await Promise.all(writes)) expectStatus(res, 403, "READ_ONLY_FORMER_MEMBER");
    assert.equal((await SplitGroup.findById(g.id).lean()).name, "Flat 4B");
  });

  test("removed member is former too; re-adding keeps the same member id", async () => {
    const g = await standardGroup();
    expectStatus(await remove("a", g.id, g.member.id), 200);
    const view = expectStatus(await getGroup("c", g.id), 200).data;
    assert.equal(view.access, "former");
    assert.equal(view.me.status, "removed");

    const readded = await addMember("b", g.id, { userId: users.c.id });
    assert.equal(readded.addedMemberId, g.member.id);
    const again = expectStatus(await getGroup("c", g.id), 200).data;
    assert.equal(again.access, "active");
    assert.equal(again.me.memberId, g.member.id);
    assert.equal(again.me.role, "member");
    expectStatus(
      await api().post(`${base}/groups/${g.id}/members`).set(as("a")).send({ userId: users.c.id }),
      409,
      "ALREADY_MEMBER"
    );
  });
});

describe("role matrix", () => {
  test("group settings: owner and admin yes, member no", async () => {
    const g = await standardGroup();
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("c")).send({ name: "No" }), 403, "FORBIDDEN_ROLE");
    const byAdmin = expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("b")).send({ name: "  Flat 5C " }), 200).data;
    assert.equal(byAdmin.name, "Flat 5C");
    const byOwner = expectStatus(
      await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ settings: { membersCanAddMembers: false }, color: "teal" }),
      200
    ).data;
    assert.equal(byOwner.settings.membersCanAddMembers, false);
    assert.equal(byOwner.color, "teal");
    const updates = (await activityOf(g.id)).filter((a) => a.action === "group_updated");
    assert.deepEqual(updates.map((a) => a.summary.changedFields), [["name"], ["color", "settings.membersCanAddMembers"]]);
    assert.equal(JSON.stringify(updates).includes("Flat"), false, "activity holds field names, not values");
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({}), 400, "VALIDATION_ERROR");
  });

  test("adding members follows membersCanAddMembers", async () => {
    const g = await standardGroup();
    await addMember("c", g.id, { displayName: "Friend of C" });
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ settings: { membersCanAddMembers: false } }), 200);
    expectStatus(await api().post(`${base}/groups/${g.id}/members`).set(as("c")).send({ displayName: "No" }), 403, "FORBIDDEN_ROLE");
    await addMember("b", g.id, { displayName: "Admin may" });
    await addMember("a", g.id, { userId: users.d.id });
    expectStatus(await getGroup("d", g.id), 200);
    expectStatus(await api().post(`${base}/groups/${g.id}/members`).set(as("a")).send({ userId: users.blocked.id }), 422, "USER_NOT_AVAILABLE");
    expectStatus(await api().post(`${base}/groups/${g.id}/members`).set(as("a")).send({ userId: users.b.id }), 409, "ALREADY_MEMBER");
  });

  test("roles: admins manage members but never the owner or themselves", async () => {
    const g = await standardGroup();
    const patch = (who, memberId, body) =>
      api().patch(`${base}/groups/${g.id}/members/${memberId}`).set(as(who)).send(body);

    expectStatus(await patch("c", g.placeholder.id, { displayName: "R" }), 403, "FORBIDDEN_ROLE");
    expectStatus(await patch("b", g.owner.id, { role: "member" }), 403, "FORBIDDEN_ROLE");
    expectStatus(await patch("b", g.admin.id, { role: "member" }), 403, "FORBIDDEN_ROLE");
    expectStatus(await patch("a", g.owner.id, { role: "admin" }), 403, "FORBIDDEN_ROLE");
    expectStatus(await patch("a", g.member.id, { role: "owner" }), 422, "MEMBER_NOT_ELIGIBLE");
    expectStatus(await patch("a", g.placeholder.id, { role: "admin" }), 422, "MEMBER_NOT_ELIGIBLE");
    expectStatus(await patch("a", g.member.id, { displayName: "Renamed" }), 422, "MEMBER_NOT_ELIGIBLE");
    expectStatus(await patch("a", g.member.id, { role: "superuser" }), 400, "VALIDATION_ERROR");
    expectStatus(await patch("a", new mongoose.Types.ObjectId().toHexString(), { role: "admin" }), 404, "NOT_FOUND");

    const promoted = expectStatus(await patch("b", g.member.id, { role: "admin" }), 200).data;
    assert.equal(memberOf(promoted, "c").role, "admin");
    const demoted = expectStatus(await patch("c", g.admin.id, { role: "member" }), 200).data;
    assert.equal(memberOf(demoted, "b").role, "member");
    const renamed = expectStatus(await patch("c", g.placeholder.id, { displayName: "Ravi K", email: "" }), 200).data;
    const placeholder = renamed.members.find((m) => m.id === g.placeholder.id);
    assert.equal(placeholder.displayName, "Ravi K");
    assert.equal(placeholder.email, null);

    const actions = (await activityOf(g.id)).map((a) => a.action);
    assert.equal(actions.filter((a) => a === "member_role_changed").length, 3);
    assert.equal(actions.filter((a) => a === "member_renamed").length, 1);
  });

  test("remove: owner/admin only, never the owner, never yourself; needs an Idempotency-Key", async () => {
    const g = await standardGroup();
    expectStatus(
      await api().delete(`${base}/groups/${g.id}/members/${g.placeholder.id}`).set(as("a")),
      400,
      "IDEMPOTENCY_KEY_REQUIRED"
    );
    expectStatus(
      await api().delete(`${base}/groups/${g.id}/members/${g.placeholder.id}`).set(as("a")).set("Idempotency-Key", "short"),
      400,
      "IDEMPOTENCY_KEY_REQUIRED"
    );
    expectStatus(await remove("c", g.id, g.placeholder.id), 403, "FORBIDDEN_ROLE");
    expectStatus(await remove("b", g.id, g.owner.id), 403, "FORBIDDEN_ROLE");
    expectStatus(await remove("b", g.id, g.admin.id), 403, "FORBIDDEN_ROLE");

    const key = newKey();
    const removed = expectStatus(await remove("b", g.id, g.placeholder.id, key), 200).data;
    assert.equal(removed.members.find((m) => m.id === g.placeholder.id).status, "removed");

    const replay = await remove("b", g.id, g.placeholder.id, key);
    expectStatus(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    expectStatus(await remove("b", g.id, g.member.id, key), 422, "IDEMPOTENCY_KEY_REUSED");
    expectStatus(await remove("b", g.id, g.placeholder.id), 422, "MEMBER_NOT_ELIGIBLE");
    assert.equal((await activityOf(g.id)).filter((a) => a.action === "member_removed").length, 1);
  });

  test("leave: owner must transfer first; same key retried after leaving replays", async () => {
    const g = await standardGroup();
    expectStatus(await leave("a", g.id), 409, "OWNER_MUST_TRANSFER");
    const key = newKey();
    expectStatus(await leave("c", g.id, key), 200);
    const replay = await leave("c", g.id, key);
    expectStatus(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    assert.equal(replay.body.data.access, "former");
    expectStatus(await leave("c", g.id), 403, "READ_ONLY_FORMER_MEMBER");
    assert.equal((await activityOf(g.id)).filter((a) => a.action === "member_left").length, 1);
  });

  test("transfer ownership: owner only, to an active registered member; old owner becomes admin", async () => {
    const g = await standardGroup();
    const transfer = (who, toMemberId, key = newKey()) =>
      api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as(who)).set("Idempotency-Key", key).send({ toMemberId });

    expectStatus(
      await api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as("a")).send({ toMemberId: g.member.id }),
      400,
      "IDEMPOTENCY_KEY_REQUIRED"
    );
    expectStatus(await transfer("b", g.member.id), 403, "FORBIDDEN_ROLE");
    expectStatus(await transfer("a", g.placeholder.id), 422, "MEMBER_NOT_ELIGIBLE");
    expectStatus(await transfer("a", g.owner.id), 422, "MEMBER_NOT_ELIGIBLE");
    expectStatus(await transfer("a", "bad"), 400, "VALIDATION_ERROR");

    const key = newKey();
    const view = expectStatus(await transfer("a", g.member.id, key), 200).data;
    assert.equal(memberOf(view, "a").role, "admin");
    assert.equal(memberOf(view, "c").role, "owner");
    const replay = await transfer("a", g.member.id, key);
    expectStatus(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    expectStatus(await leave("a", g.id), 200);
    const stored = await SplitGroup.findById(g.id).lean();
    assert.equal(stored.members.filter((m) => m.role === "owner" && m.status === "active").length, 1);
  });

  test("archive/unarchive: owner and admin; archived groups refuse other changes (423)", async () => {
    const g = await standardGroup();
    expectStatus(await api().post(`${base}/groups/${g.id}/archive`).set(as("c")), 403, "FORBIDDEN_ROLE");
    const archived = expectStatus(await api().post(`${base}/groups/${g.id}/archive`).set(as("b")), 200).data;
    assert.equal(archived.status, "archived");
    expectStatus(await getGroup("c", g.id), 200);
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ name: "x" }), 423, "GROUP_ARCHIVED");
    expectStatus(await api().post(`${base}/groups/${g.id}/members`).set(as("a")).send({ displayName: "x" }), 423, "GROUP_ARCHIVED");
    expectStatus(await leave("c", g.id), 423, "GROUP_ARCHIVED");
    const back = expectStatus(await api().post(`${base}/groups/${g.id}/unarchive`).set(as("a")), 200).data;
    assert.equal(back.status, "active");
    const actions = (await activityOf(g.id)).map((a) => a.action);
    assert.ok(actions.includes("group_archived") && actions.includes("group_unarchived"));
  });

  test("delete: owner only; deleted groups are 404 for everyone", async () => {
    const g = await standardGroup();
    expectStatus(await api().delete(`${base}/groups/${g.id}`).set(as("b")), 403, "FORBIDDEN_ROLE");
    expectStatus(await api().delete(`${base}/groups/${g.id}`).set(as("a")), 200);
    for (const who of ["a", "b", "c"]) expectStatus(await getGroup(who, g.id), 404, "NOT_FOUND");
    const list = expectStatus(await api().get(`${base}/groups?include=former`).set(as("a")), 200).data;
    assert.equal(list.some((s) => s.id === g.id), false);
    assert.equal((await SplitGroup.findById(g.id).lean()).status, "deleted", "soft delete keeps the record");
  });
});

describe("financial guards, lock and currency", () => {
  test("leave/remove/delete refused while a balance is non-zero", async () => {
    const g = await standardGroup();
    await seedBalance(g.id, g.member.id, g.owner.id, 1);
    const balance = expectStatus(await leave("c", g.id), 409, "MEMBER_HAS_BALANCE");
    assert.equal(balance.details.balanceMinor, 1);
    expectStatus(await remove("a", g.id, g.member.id), 409, "MEMBER_HAS_BALANCE");
    expectStatus(await api().delete(`${base}/groups/${g.id}`).set(as("a")), 409, "MEMBER_HAS_BALANCE");
    // other members can still leave
    expectStatus(await leave("b", g.id), 200);
    const stored = await SplitGroup.findById(g.id).lean();
    assert.equal(stored.members.find((m) => String(m._id) === g.member.id).status, "active");
  });

  test("pending settlement blocks leaving", async () => {
    const g = await standardGroup();
    await mongoose.connection.collection("split_settlements").insertOne({
      group: new mongoose.Types.ObjectId(g.id),
      payer: new mongoose.Types.ObjectId(g.member.id),
      receiver: new mongoose.Types.ObjectId(g.owner.id),
      status: "pending",
    });
    expectStatus(await leave("c", g.id), 409, "MEMBER_HAS_PENDING_SETTLEMENTS");
    expectStatus(await api().delete(`${base}/groups/${g.id}`).set(as("a")), 409, "MEMBER_HAS_PENDING_SETTLEMENTS");
    expectStatus(await leave("b", g.id), 200);
  });

  test("cache drift found by a guard locks the group (423) and blocks financial writes", async () => {
    const g = await standardGroup();
    await seedBalance(g.id, g.member.id, g.owner.id, 250, { cache: false });
    expectStatus(await leave("c", g.id), 423, "GROUP_LOCKED");
    const stored = await SplitGroup.findById(g.id).lean();
    assert.equal(stored.financialLock.state, "locked");
    assert.equal(stored.financialLock.reason, "cache_drift");
    const view = expectStatus(await getGroup("c", g.id), 200).data;
    // Phase 4 (S5): message, public reference and date only — never the internal incident id or reason
    assert.deepEqual(view.financialLock, {
      locked: true,
      message: "Balances are being verified. Changes are paused.",
      reference: stored.financialLock.publicRef,
      since: stored.financialLock.lockedAt.toISOString().slice(0, 10),
    });
    assert.match(view.financialLock.reference, /^R-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.ok((await activityOf(g.id)).some((a) => a.action === "group_locked"));
  });

  test("locked group: financial changes 423, reads and non-financial changes continue; no unlock API", async () => {
    const g = await standardGroup();
    assert.equal(await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" }), true);
    assert.equal(await lockService.lockGroup(g.id, { reason: "cache_drift" }), false, "locking twice is a no-op");

    expectStatus(await leave("c", g.id), 423, "GROUP_LOCKED");
    expectStatus(await remove("a", g.id, g.placeholder.id), 423, "GROUP_LOCKED");
    expectStatus(await api().delete(`${base}/groups/${g.id}`).set(as("a")), 423, "GROUP_LOCKED");
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ currency: "INR" }), 423, "GROUP_LOCKED");

    expectStatus(await getGroup("c", g.id), 200);
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ name: "Still editable" }), 200);
    await addMember("a", g.id, { displayName: "Joins while locked" });
    expectStatus(await api().post(`${base}/groups/${g.id}/members/${g.placeholder.id}/invite`).set(as("a")), 201);

    for (const path of ["unlock", "lock"]) {
      expectStatus(await api().post(`${base}/groups/${g.id}/${path}`).set(as("a")), 404);
    }
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ financialLock: { state: "unlocked" } }), 400);
    // ownership transfer is not financial (API §3.11b): it continues while locked
    expectStatus(
      await api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as("a")).set("Idempotency-Key", newKey()).send({ toMemberId: g.member.id }),
      200
    );
    assert.equal((await SplitGroup.findById(g.id).lean()).financialLock.state, "locked");
  });

  test("currency: only enabled currencies; immutable once the group has financial activity", async () => {
    const g = await standardGroup();
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ currency: "USD" }), 422, "CURRENCY_NOT_ENABLED");
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ currency: 1 }), 422, "CURRENCY_NOT_ENABLED");
    const same = expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ currency: "INR" }), 200).data;
    assert.equal(same.currency, "INR");

    // a group stored with another currency (only INR is enabled today)
    const legacy = await standardGroup();
    await mongoose.connection.collection("split_groups").updateOne(
      { _id: new mongoose.Types.ObjectId(legacy.id) },
      { $set: { currency: "JPY" } }
    );
    const fresh = await standardGroup();
    await mongoose.connection.collection("split_groups").updateOne(
      { _id: new mongoose.Types.ObjectId(fresh.id) },
      { $set: { currency: "JPY" }, $inc: { ledgerSeq: 3 } }
    );
    expectStatus(await api().patch(`${base}/groups/${fresh.id}`).set(as("a")).send({ currency: "INR" }), 409, "CURRENCY_LOCKED");
    const changed = expectStatus(await api().patch(`${base}/groups/${legacy.id}`).set(as("b")).send({ currency: "INR" }), 200).data;
    assert.equal(changed.currency, "INR");
    expectStatus(await api().patch(`${base}/groups/${g.id}`).set(as("c")).send({ currency: "INR" }), 403, "FORBIDDEN_ROLE");
  });
});

describe("invites", () => {
  const createInvite = (who, groupId, memberId) =>
    api().post(`${base}/groups/${groupId}/members/${memberId}/invite`).set(as(who));

  test("create → preview (minimal) → accept links the SAME member id", async () => {
    const g = await standardGroup();
    expectStatus(await createInvite("c", g.id, g.placeholder.id), 403, "FORBIDDEN_ROLE");
    expectStatus(await createInvite("a", g.id, g.member.id), 422, "MEMBER_NOT_ELIGIBLE");

    const res = await createInvite("b", g.id, g.placeholder.id);
    const invite = expectStatus(res, 201).data;
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(invite.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(invite.path, `/split/invite/${invite.token}`);
    const days = (new Date(invite.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 13 && days <= 14);

    const stored = await SplitInvite.findOne({ member: g.placeholder.id }).lean();
    assert.equal(JSON.stringify(stored).includes(invite.token), false, "only the hash is stored");

    const preview = expectStatus(await api().get(`${base}/invites/${invite.token}`), 200).data;
    assert.deepEqual(Object.keys(preview).sort(), ["expiresAt", "groupColor", "groupIcon", "groupName", "inviterName", "placeholderName"]);
    assert.equal(preview.groupName, "Flat 4B");
    assert.equal(preview.inviterName, "Bala Admin");
    assert.equal(preview.placeholderName, "Ravi");

    expectStatus(await api().post(`${base}/invites/${invite.token}/accept`), 401);
    expectStatus(await api().post(`${base}/invites/${invite.token}/accept`).set(as("c")), 409, "ALREADY_MEMBER");

    const joined = expectStatus(await api().post(`${base}/invites/${invite.token}/accept`).set(as("e")), 200).data;
    assert.equal(joined.access, "active");
    assert.equal(joined.me.memberId, g.placeholder.id, "same member id: history follows the person");
    const linked = memberOf(joined, "e");
    assert.equal(linked.displayName, "Esha Invitee");
    assert.equal(linked.isPlaceholder, false);
    const raw = (await SplitGroup.findById(g.id).lean()).members.find((m) => String(m._id) === g.placeholder.id);
    assert.equal(raw.email, null);

    // single use
    expectStatus(await api().get(`${base}/invites/${invite.token}`), 404, "INVITE_NOT_FOUND");
    expectStatus(await api().post(`${base}/invites/${invite.token}/accept`).set(as("f")), 404, "INVITE_NOT_FOUND");
    assert.ok((await activityOf(g.id)).some((a) => a.action === "member_linked"));
  });

  test("invalid, revoked, replaced and expired tokens all answer the same 404", async () => {
    const g = await standardGroup();
    const first = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    const second = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    expectStatus(await api().get(`${base}/invites/${first.token}`), 404, "INVITE_NOT_FOUND");
    expectStatus(await api().get(`${base}/invites/${second.token}`), 200);

    expectStatus(await api().delete(`${base}/groups/${g.id}/members/${g.placeholder.id}/invite`).set(as("c")), 403);
    const revoked = expectStatus(await api().delete(`${base}/groups/${g.id}/members/${g.placeholder.id}/invite`).set(as("a")), 200).data;
    assert.equal(revoked.revoked, 1);
    expectStatus(await api().get(`${base}/invites/${second.token}`), 404, "INVITE_NOT_FOUND");

    const third = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    await SplitInvite.collection.updateMany({ member: new mongoose.Types.ObjectId(g.placeholder.id) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expectStatus(await api().get(`${base}/invites/${third.token}`), 404, "INVITE_NOT_FOUND");
    expectStatus(await api().post(`${base}/invites/${third.token}/accept`).set(as("e")), 404, "INVITE_NOT_FOUND");

    for (const bad of ["x", "a".repeat(43).replace(/a$/, "!"), "a".repeat(44), crypto.randomBytes(32).toString("base64url")]) {
      expectStatus(await api().get(`${base}/invites/${encodeURIComponent(bad)}`), 404, "INVITE_NOT_FOUND");
    }
  });

  test("removing the placeholder or deleting the group revokes its invites", async () => {
    const g = await standardGroup();
    const invite = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    expectStatus(await remove("a", g.id, g.placeholder.id), 200);
    expectStatus(await api().get(`${base}/invites/${invite.token}`), 404, "INVITE_NOT_FOUND");

    const h = await standardGroup();
    const invite2 = expectStatus(await createInvite("a", h.id, h.placeholder.id), 201).data;
    expectStatus(await api().delete(`${base}/groups/${h.id}`).set(as("a")), 200);
    expectStatus(await api().get(`${base}/invites/${invite2.token}`), 404, "INVITE_NOT_FOUND");
  });

  test("a former member can't take over a placeholder; ask to be re-added instead", async () => {
    const g = await standardGroup();
    expectStatus(await leave("c", g.id), 200);
    const invite = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    const res = expectStatus(await api().post(`${base}/invites/${invite.token}/accept`).set(as("c")), 409, "ALREADY_MEMBER");
    assert.equal(res.details.status, "left");
    expectStatus(await api().get(`${base}/invites/${invite.token}`), 200, null);
  });

  test("two users accepting the same invite at once: exactly one wins", async () => {
    const g = await standardGroup();
    const invite = expectStatus(await createInvite("a", g.id, g.placeholder.id), 201).data;
    const [one, two] = await Promise.all([
      api().post(`${base}/invites/${invite.token}/accept`).set(as("f")),
      api().post(`${base}/invites/${invite.token}/accept`).set(as("g")),
    ]);
    assert.deepEqual([one.status, two.status].sort(), [200, 404]);
    const stored = (await SplitGroup.findById(g.id).lean()).members.find((m) => String(m._id) === g.placeholder.id);
    assert.ok([users.f.id, users.g.id].includes(String(stored.user)));
    assert.equal(await SplitInvite.countDocuments({ member: g.placeholder.id, acceptedAt: { $ne: null } }), 1);
  });
});

describe("direct two-person groups", () => {
  test("get-or-create is idempotent, hidden from the list and refuses group changes", async () => {
    const created = await api().post(`${base}/direct`).set(as("a")).send({ userId: users.f.id });
    const view = expectStatus(created, 201).data;
    assert.equal(view.type, "direct");
    assert.equal(view.members.length, 2);
    assert.ok(view.members.every((m) => m.role === "member"));
    assert.equal(view.permissions.canEditGroup, false);

    const again = expectStatus(await api().post(`${base}/direct`).set(as("f")).send({ userId: users.a.id }), 200).data;
    assert.equal(again.id, view.id);

    const list = expectStatus(await api().get(`${base}/groups`).set(as("a")), 200).data;
    assert.equal(list.some((s) => s.id === view.id), false);

    expectStatus(await api().patch(`${base}/groups/${view.id}`).set(as("a")).send({ name: "x" }), 409, "DIRECT_GROUP_RESTRICTED");
    expectStatus(await api().post(`${base}/groups/${view.id}/members`).set(as("a")).send({ displayName: "x" }), 409, "DIRECT_GROUP_RESTRICTED");
    expectStatus(await leave("a", view.id), 409, "DIRECT_GROUP_RESTRICTED");
    expectStatus(await api().post(`${base}/groups/${view.id}/archive`).set(as("a")), 409, "DIRECT_GROUP_RESTRICTED");
    expectStatus(await api().delete(`${base}/groups/${view.id}`).set(as("a")), 409, "DIRECT_GROUP_RESTRICTED");
    expectStatus(await getGroup("d", view.id), 404);

    expectStatus(await api().post(`${base}/direct`).set(as("a")).send({ userId: users.a.id }), 400, "VALIDATION_ERROR");
    expectStatus(await api().post(`${base}/direct`).set(as("a")).send({ userId: users.blocked.id }), 422, "USER_NOT_AVAILABLE");
  });

  test("concurrent get-or-create makes exactly one group", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => api().post(`${base}/direct`).set(as(i % 2 ? "b" : "g")).send({ userId: users[i % 2 ? "g" : "b"].id }))
    );
    for (const res of results) assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    assert.equal(new Set(results.map((r) => r.body.data.id)).size, 1);
    assert.equal(await SplitGroup.countDocuments({ directKey: [users.b.id, users.g.id].sort().join(":") }), 1);
  });
});

describe("integrity: transactions, concurrency, immutability", () => {
  test("a failing activity write rolls the whole change back", async () => {
    const g = await standardGroup();
    activityService.failNextActivityInsertForTest();
    const res = await api().patch(`${base}/groups/${g.id}`).set(as("a")).send({ name: "Should not stick" });
    expectStatus(res, 500, "INTERNAL_ERROR");
    assert.equal(res.body.message.includes("Injected"), false, "5xx messages are generic");
    assert.equal((await SplitGroup.findById(g.id).lean()).name, "Flat 4B");

    const keysBefore = await SplitIdempotencyKey.countDocuments({});
    activityService.failNextActivityInsertForTest();
    expectStatus(await leave("c", g.id), 500);
    const stored = await SplitGroup.findById(g.id).lean();
    assert.equal(stored.members.find((m) => String(m._id) === g.member.id).status, "active");
    assert.equal(await SplitIdempotencyKey.countDocuments({}), keysBefore, "the idempotency record rolled back too");
    expectStatus(await leave("c", g.id), 200);
  });

  test("parallel member adds are all kept and serialized through writeSeq", async () => {
    const g = await standardGroup();
    const before = (await SplitGroup.findById(g.id).lean()).writeSeq;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => api().post(`${base}/groups/${g.id}/members`).set(as("a")).send({ displayName: `Guest ${i}` }))
    );
    for (const res of results) expectStatus(res, 201);
    const stored = await SplitGroup.findById(g.id).lean();
    assert.equal(stored.members.length, 4 + 8);
    assert.equal(stored.writeSeq, before + 8);
    assert.equal((await activityOf(g.id)).filter((a) => a.action === "member_added").length, 3 + 8);
  });

  test("parallel ownership transfers: only one succeeds", async () => {
    const g = await standardGroup();
    const [one, two] = await Promise.all([
      api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as("a")).set("Idempotency-Key", newKey()).send({ toMemberId: g.admin.id }),
      api().post(`${base}/groups/${g.id}/transfer-ownership`).set(as("a")).set("Idempotency-Key", newKey()).send({ toMemberId: g.member.id }),
    ]);
    assert.deepEqual([one.status, two.status].sort(), [200, 403]);
    const owners = (await SplitGroup.findById(g.id).lean()).members.filter((m) => m.role === "owner");
    assert.equal(owners.length, 1);
  });

  test("parallel retries of one leave with the same key: one change, both 200", async () => {
    const g = await standardGroup();
    const key = newKey();
    const results = await Promise.all([leave("c", g.id, key), leave("c", g.id, key), leave("c", g.id, key)]);
    for (const res of results) expectStatus(res, 200);
    assert.equal((await activityOf(g.id)).filter((a) => a.action === "member_left").length, 1);
  });

  test("member limit: at most 50 active members", async () => {
    const members = Array.from({ length: 49 }, (_, i) => ({ displayName: `P${i}` }));
    const view = await createGroup("a", { name: "Full", members });
    assert.equal(view.members.length, 50);
    expectStatus(await api().post(`${base}/groups/${view.id}/members`).set(as("a")).send({ displayName: "51st" }), 422, "MEMBER_LIMIT_REACHED");
  });

  test("activity records are immutable and hold no names or emails", async () => {
    const g = await standardGroup();
    const log = await activityOf(g.id);
    assert.ok(log.length >= 4);
    const text = JSON.stringify(log);
    for (const word of ["Asha", "Bala", "Ravi", "example.test", "Flat"]) assert.equal(text.includes(word), false, word);

    const id = log[0]._id;
    await assert.rejects(SplitActivity.updateOne({ _id: id }, { $set: { action: "group_updated" } }));
    await assert.rejects(SplitActivity.deleteOne({ _id: id }));
    await assert.rejects(SplitActivity.findOneAndUpdate({ _id: id }, { $set: { action: "group_updated" } }));
    await assert.rejects(SplitActivity.deleteMany({}));
    const doc = await SplitActivity.findById(id);
    doc.action = "group_updated";
    await assert.rejects(doc.save());
    assert.equal((await SplitActivity.findById(id).lean()).action, log[0].action);
  });

  test("rate limit: group writes per user (429 RATE_LIMITED)", async () => {
    process.env.SPLIT_GROUP_WRITE_LIMIT = "2";
    try {
      const codes = [];
      for (let i = 0; i < 3; i += 1) {
        codes.push((await api().post(`${base}/groups`).set(as("e")).send({ name: `RL ${i}` })).status);
      }
      assert.deepEqual(codes.slice(0, 2), [201, 201]);
      assert.equal(codes[2], 429);
    } finally {
      process.env.SPLIT_GROUP_WRITE_LIMIT = "100000";
    }
  });
});
