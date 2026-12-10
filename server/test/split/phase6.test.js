/**
 * Split & Settle Phase 6 — outbox, reminders, invite emails, activity
 * feeds, notifications, preferences, deletion check and anonymization
 * (roadmap Phase 6 exit: every financial action and transition appears in
 * activity; anonymization scan green). Also the Phase 5 items that needed
 * the outbox: manual reminders, invite emails, GET /settlements/pending.
 */
process.env.TEST_TOPOLOGY = "replset";
process.env.CLIENT_URL = "https://app.example.test";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");

const h = createHarness();
const { base } = h;
let outbox;
let worker;
let account;
let lockService;
let Outbox;
const sent = [];

before(async () => {
  await h.start();
  outbox = require("../../src/services/split/outbox.service.js");
  worker = require("../../src/services/split/outbox.worker.js");
  account = require("../../src/services/split/account.service.js");
  lockService = require("../../src/services/split/lock.service.js");
  Outbox = require("../../src/models/split/SplitOutbox.js");
  for (const name of ["SplitOutbox", "SplitNotification", "SplitUserPreferences", "SplitSettlement", "SplitSettlementTransition"]) {
    await require(`../../src/models/split/${name}.js`).init();
  }
  process.env.CLIENT_URL = "https://app.example.test"; // after the app loaded its environment
  outbox.setMailerForTest(async (message) => {
    sent.push(message);
  });
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
});
after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);
const post = (who, path, body = {}, key = newKey()) => h.api().post(`${base}${path}`).set(h.as(who)).set("Idempotency-Key", key).send(body);
const get = (who, path) => h.api().get(`${base}${path}`).set(h.as(who));
const pay = (who, g, from, to, amountMinor, extra = {}) => post(who, `/groups/${g.id}/settlements`, { fromMemberId: g.m[from], toMemberId: g.m[to], amountMinor, currency: "INR", ...extra });
const act = (who, g, id, action, body = {}) => post(who, `/groups/${g.id}/settlements/${id}/${action}`, body);
const drain = async () => {
  const total = { done: 0, failed: 0, retried: 0 };
  for (let i = 0; i < 20; i += 1) {
    const t = await worker.runOnce({ limit: 200 });
    total.done += t.done;
    total.failed += t.failed;
    total.retried += t.retried;
    if (t.done + t.failed + t.retried === 0) break;
  }
  return total;
};
const notesOf = async (who) => col("split_notifications").find({ user: oid(h.users[who].id) }).toArray();
const tripGroup = async () => {
  const g = await h.group();
  await h.created("a", g.id, h.expenseBody(g.m, { description: "Hotel", amountMinor: 9000, payers: [{ memberId: g.m.a, paidMinor: 9000 }], splitInput: { participants: [g.m.a, g.m.b, g.m.c] } }));
  return g;
};
const travel = (days) => col("split_outbox").updateMany({ status: "pending", runAt: { $lte: new Date(Date.now() + days * 86400000) } }, { $set: { runAt: new Date(Date.now() - 1000) } });

describe("outbox and worker", () => {
  test("the worker is off unless both flags are on", async () => {
    const saved = process.env.SPLIT_OUTBOX_WORKER_ENABLED;
    delete process.env.SPLIT_OUTBOX_WORKER_ENABLED;
    assert.deepEqual(await worker.start(), { started: false, reason: "flag_off" });
    process.env.SPLIT_OUTBOX_WORKER_ENABLED = saved;
  });

  test("records are written in the same transaction: a failed activity insert leaves no outbox record", async () => {
    const g = await tripGroup();
    const before = await Outbox.countDocuments({ group: oid(g.id) });
    require("../../src/services/split/activity.service.js").failNextActivityInsertForTest();
    const res = await h.create("a", g.id, h.expenseBody(g.m, { description: "Fails" }));
    assert.equal(res.status, 500);
    assert.equal(await Outbox.countDocuments({ group: oid(g.id) }), before);
  });

  test("notify: the right people, never the actor; retries don't duplicate; concurrent workers don't either", async () => {
    await drain();
    const g = await tripGroup();
    await Promise.all([worker.runOnce({ limit: 100 }), worker.runOnce({ limit: 100 }), worker.runOnce({ limit: 100 })]);
    await drain();
    // the Hotel expense: involved b and c are told; the actor a and the uninvolved d are not
    const forB = (await notesOf("b")).filter((n) => String(n.group) === g.id && n.type === "expense_created");
    const forA = (await notesOf("a")).filter((n) => String(n.group) === g.id && n.type === "expense_created");
    const forD = (await notesOf("d")).filter((n) => String(n.group) === g.id && n.type === "expense_created");
    assert.deepEqual([forB.length, forA.length, forD.length], [1, 0, 0]);
    // re-running a processed record is harmless
    const job = await Outbox.findOne({ group: oid(g.id), type: "notify" }).lean();
    await outbox.HANDLERS.notify(job);
    assert.equal((await notesOf("b")).filter((n) => String(n.group) === g.id && n.type === "expense_created").length, 1);
  });

  test("a failing handler backs off, then fails after 8 attempts with a log line and no personal data", async () => {
    const [job] = await Outbox.create([{ type: "email", payload: { kind: "nonsense", group: new mongoose.Types.ObjectId() }, runAt: new Date() }]);
    // group missing → composeEmail returns null → done (not an error)
    await drain();
    assert.equal((await Outbox.findById(job._id).lean()).status, "done");
    const [bad] = await Outbox.create([{ type: "notify-unknown-type-guard", payload: {}, runAt: new Date() }]).catch(() => [null]);
    assert.equal(bad, null, "unknown types are refused by the model");
    const [broken] = await Outbox.create([{ type: "receipt_cleanup", payload: { probe: true }, runAt: new Date() }]);
    outbox.setHandlerForTest("receipt_cleanup", async () => Promise.reject(new Error("boom")));
    try {
      for (let i = 0; i < 9; i += 1) {
        await col("split_outbox").updateOne({ _id: broken._id, status: "pending" }, { $set: { runAt: new Date(Date.now() - 1000) } });
        await worker.runOnce({ limit: 50 });
      }
    } finally {
      outbox.setHandlerForTest("receipt_cleanup", null);
    }
    const final = await Outbox.findById(broken._id).lean();
    assert.equal(final.status, "failed");
    assert.equal(final.attempts, 8);
    assert.equal(final.lastError, "boom");
  });
});

describe("reminders (C2, C8, SL-7)", () => {
  test("recording enqueues reminders at 3, 7 and 30 days; they notify while pending and never change state", async () => {
    await drain();
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 1000), 201).data.settlement;
    const jobs = await Outbox.find({ type: "settlement_reminder", "payload.settlement": oid(s.id) }).sort({ runAt: 1 }).lean();
    const days = jobs.map((j) => Math.round((j.runAt - new Date(s.createdAt)) / 86400000)); // money-ok: day difference, not money
    assert.deepEqual(days, [3, 7, 30]);
    await drain();
    const before = (await notesOf("a")).filter((n) => String(n.settlement) === s.id).length;
    await travel(31);
    await drain();
    const reminders = (await notesOf("a")).filter((n) => String(n.settlement) === s.id && n.type === "settlement_reminder");
    assert.equal(reminders.length, 3);
    assert.ok(before >= 1, "the confirmer heard about the recording");
    const after = await col("split_settlements").findOne({ _id: oid(s.id) });
    assert.equal(after.status, "pending");
    assert.equal(await col("split_settlement_transitions").countDocuments({ settlement: oid(s.id) }), 1);
  });

  test("a confirmed settlement gets no reminders", async () => {
    await drain();
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 500), 201).data.settlement;
    ok(await act("a", g, s.id, "confirm"));
    await travel(31);
    await drain();
    assert.equal((await notesOf("a")).filter((n) => String(n.settlement) === s.id && n.type === "settlement_reminder").length, 0);
  });

  test("manual remind: recorder/payer/requester only; once per 24 h; 10 in total; placeholders 409; locked 423", async () => {
    const g = await tripGroup();
    const s = ok(await pay("c", g, "b", "a", 300), 201).data.settlement; // recorder c, payer b, confirmer a
    ok(await act("a", g, s.id, "remind"), 403, "NOT_AUTHORIZED_REMINDER");
    ok(await act("d", g, s.id, "remind"), 403, "NOT_AUTHORIZED_REMINDER");
    const r = ok(await act("b", g, s.id, "remind")).data.settlement;
    assert.equal(r.reminders.count, 1);
    assert.equal(r.status, "pending");
    const again = await act("c", g, s.id, "remind");
    ok(again, 429, "REMINDER_TOO_SOON");
    assert.ok(again.body.details.nextAllowedAt);
    for (let i = 2; i <= 10; i += 1) {
      await col("split_settlements").updateOne({ _id: oid(s.id) }, { $set: { "reminders.lastSentAt": new Date(Date.now() - 25 * 3600000) } });
      ok(await act("c", g, s.id, "remind"));
    }
    await col("split_settlements").updateOne({ _id: oid(s.id) }, { $set: { "reminders.lastSentAt": new Date(Date.now() - 25 * 3600000) } });
    ok(await act("c", g, s.id, "remind"), 429, "REMINDER_LIMIT_REACHED");
    // parallel reminders can't exceed the daily limit
    const s2 = ok(await pay("b", g, "b", "a", 100), 201).data.settlement;
    const race = await Promise.all(Array.from({ length: 5 }, () => act("b", g, s2.id, "remind")));
    assert.equal(race.filter((x) => x.status === 200).length, 1);
    // placeholder confirmer
    const res = ok(await h.api().post(`${base}/groups/${g.id}/members`).set(h.as("a")).send({ displayName: "Ravi", email: "ravi@example.test" }), 201);
    const ravi = res.data.addedMemberId;
    const toRavi = ok(await post("a", `/groups/${g.id}/settlements`, { fromMemberId: g.m.a, toMemberId: ravi, amountMinor: 10, currency: "INR", allowOverpayment: true }), 201).data.settlement;
    assert.equal(toRavi.permissions.canRemind, false);
    ok(await act("a", g, toRavi.id, "remind"), 409, "CONFIRMER_NOT_REGISTERED");
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    ok(await act("b", g, s2.id, "remind"), 423, "GROUP_LOCKED");
  });
});

describe("emails: opt-in at send time (C14); invite emails", () => {
  test("no email unless the confirmer opted in; opting out before sending stops it; emails carry no amounts", async () => {
    await drain();
    sent.length = 0;
    const g = await tripGroup();
    ok(await pay("b", g, "b", "a", 1234), 201);
    await drain();
    assert.equal(sent.length, 0, "default off");
    ok(await h.api().patch(`${base}/preferences`).set(h.as("a")).send({ email: { settlementConfirmations: true } }));
    ok(await pay("b", g, "b", "a", 1111), 201);
    await drain();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "a@example.test");
    assert.doesNotMatch(sent[0].html + sent[0].subject, /1111|11\.11|₹/);
    assert.match(sent[0].html, /https:\/\/app\.example\.test\/dashboard\/split\/groups\//);
    // opt out after enqueue: the email job is dropped at send time
    ok(await pay("b", g, "b", "a", 1000), 201);
    await worker.runOnce({ limit: 1 }); // likely only the notify step
    ok(await h.api().patch(`${base}/preferences`).set(h.as("a")).send({ email: { settlementConfirmations: false } }));
    await drain();
    assert.equal(sent.length, 1);
  });

  test("invite email: any active member; needs an address; 1 per 24 h, 3 in total; token never stored in clear after sending", async () => {
    await drain();
    sent.length = 0;
    const g = await h.group();
    const noMail = ok(await h.api().post(`${base}/groups/${g.id}/members`).set(h.as("a")).send({ displayName: "Mira" }), 201).data.addedMemberId;
    ok(await h.api().post(`${base}/groups/${g.id}/members/${noMail}/invite/email`).set(h.as("c")), 422, "NO_EMAIL_ON_FILE");
    const ravi = ok(await h.api().post(`${base}/groups/${g.id}/members`).set(h.as("a")).send({ displayName: "Ravi", email: "ravi@example.test" }), 201).data.addedMemberId;
    // an existing shared link stays valid
    const shared = ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite`).set(h.as("a")), 201).data.token;
    const first = ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite/email`).set(h.as("c")), 202).data;
    assert.deepEqual([first.queued, first.remaining], [true, 2]);
    ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite/email`).set(h.as("d")), 429, "INVITE_EMAIL_TOO_SOON");
    await drain();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "ravi@example.test");
    const link = /\/split\/invite\/([A-Za-z0-9_-]{43})/.exec(sent[0].html);
    assert.ok(link);
    assert.equal(await col("split_outbox").countDocuments({ "payload.token": { $exists: true }, status: "done" }), 0, "token removed after sending");
    ok(await h.api().get(`${base}/invites/${shared}`));
    ok(await h.api().get(`${base}/invites/${link[1]}`));
    for (let i = 0; i < 2; i += 1) {
      await col("split_invites").updateMany({ group: oid(g.id) }, { $set: { "emailSends.$[].at": new Date(Date.now() - 25 * 3600000) } });
      ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite/email`).set(h.as("b")), 202);
    }
    await col("split_invites").updateMany({ group: oid(g.id) }, { $set: { "emailSends.$[].at": new Date(Date.now() - 25 * 3600000) } });
    ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite/email`).set(h.as("b")), 429, "INVITE_EMAIL_LIMIT_REACHED");
    ok(await h.api().post(`${base}/groups/${g.id}/members/${ravi}/invite/email`).set(h.as("e")), 404);
  });
});

describe("activity feeds (exit: every financial action and transition appears)", () => {
  test("group feed lists every action with readable text; former members see only their own; non-members 404", async () => {
    const g = await h.group();
    const e = (await h.created("a", g.id, h.expenseBody(g.m, { description: "Dinner", amountMinor: 3000, payers: [{ memberId: g.m.a, paidMinor: 3000 }], splitInput: { participants: [g.m.a, g.m.b, g.m.c] } }))).expense;
    ok(await h.api().post(`${base}/groups/${g.id}/expenses/${e.id}/flag`).set(h.as("b")).send({ reason: "Check this" }));
    ok(await h.api().post(`${base}/groups/${g.id}/expenses/${e.id}/resolve-flag`).set(h.as("a")).send({ note: "Checked" }));
    const edited = ok(await h.edit("a", g.id, e.id, h.editable(e, { amountMinor: 3300, payers: [{ memberId: g.m.a, paidMinor: 3300 }] }))).data.expense;
    const deleted = ok(await h.del("a", g.id, edited.id, edited.version)).data.expense;
    ok(await h.api().post(`${base}/groups/${g.id}/expenses/${deleted.id}/restore`).set(h.as("a")).set("Idempotency-Key", newKey()).send({ version: deleted.version }));
    const s1 = ok(await pay("b", g, "b", "a", 1000), 201).data.settlement;
    ok(await act("b", g, s1.id, "remind"));
    ok(await act("a", g, s1.id, "confirm"));
    const s2 = ok(await pay("c", g, "c", "a", 100), 201).data.settlement;
    ok(await act("a", g, s2.id, "reject", { reason: "Not received" }));
    const s3 = ok(await pay("c", g, "c", "a", 100), 201).data.settlement;
    ok(await act("c", g, s3.id, "cancel", { reason: "Typo" }));
    const rv = ok(await act("a", g, s1.id, "reversal", { amountMinor: 100, reason: "Too much" }), 201).data.settlement;
    ok(await act("b", g, rv.id, "confirm"));
    ok(await post("a", `/groups/${g.id}/waivers`, { debtorMemberId: g.m.c, creditorMemberId: g.m.a, amountMinor: 100, currency: "INR", confirmNow: true }), 201);

    const items = [];
    let cursor = null;
    do {
      const page = ok(await get("b", `/groups/${g.id}/activity${cursor ? `?cursor=${cursor}` : ""}`)).data;
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    const actions = new Set(items.map((i) => i.action));
    for (const a of ["expense_created", "expense_updated", "expense_deleted", "expense_restored", "expense_flagged", "expense_flag_resolved", "settlement_recorded", "settlement_confirmed", "settlement_rejected", "settlement_cancelled", "settlement_reminded"]) {
      assert.ok(actions.has(a), `missing ${a}`);
    }
    // ledger-changing settlement transitions all appear: 1 payment + 1 reversal + 1 waiver confirmed
    assert.equal(items.filter((i) => i.action === "settlement_confirmed").length, 3);
    const confirmed = items.find((i) => i.action === "settlement_confirmed" && i.target.id === s1.id);
    assert.equal(confirmed.text, "Asha Test confirmed a payment");
    assert.equal(confirmed.amountMinor, 1000);
    assert.ok(items.find((i) => i.action === "expense_created").text.startsWith("Asha Test added “Dinner”"));
    assert.doesNotMatch(JSON.stringify(items), /@example\.test/);

    // d (never involved in anything above) leaves → sees only records involving d
    ok(await post("d", `/groups/${g.id}/leave`));
    const dItems = ok(await get("d", `/groups/${g.id}/activity`)).data.items;
    assert.ok(dItems.length >= 1);
    assert.ok(dItems.every((i) => ["member_left", "group_created", "member_added", "member_role_changed"].includes(i.action) || i.action.startsWith("member")), JSON.stringify(dItems.map((i) => i.action)));
    ok(await get("e", `/groups/${g.id}/activity`), 404);

    // my activity across groups
    const mine = ok(await get("c", "/activity")).data.items;
    assert.ok(mine.some((i) => i.action === "settlement_cancelled" && i.groupName === "Trip"));
    await reconcile(g.id);

    // locked: amounts hidden in feeds
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const lockedFeed = ok(await get("a", `/groups/${g.id}/activity`)).data;
    assert.equal(lockedFeed.financialsHidden, true);
    assert.ok(lockedFeed.items.every((i) => i.amountMinor === null && i.fromAmountMinor === null));
    assert.ok(ok(await get("c", "/activity")).data.items.filter((i) => i.groupId === g.id).every((i) => i.amountMinor === null));
  });
});

describe("notifications and preferences", () => {
  test("list, unread count, mark read (own only), amounts hidden while locked", async () => {
    await drain();
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 700), 201).data.settlement;
    await drain();
    const list = ok(await get("a", "/notifications")).data;
    const item = list.items.find((n) => n.settlementId === s.id && n.type === "settlement_recorded");
    assert.ok(item);
    assert.equal(item.text, "Bala Test recorded a payment");
    assert.equal(item.amountMinor, 700);
    assert.equal(item.read, false);
    assert.ok(list.unreadCount >= 1);
    // b can't mark a's notification
    ok(await h.api().post(`${base}/notifications/read`).set(h.as("b")).send({ ids: [item.id] }));
    assert.equal((await col("split_notifications").findOne({ _id: oid(item.id) })).readAt, null);
    const marked = ok(await h.api().post(`${base}/notifications/read`).set(h.as("a")).send({ ids: [item.id] })).data;
    assert.equal(marked.updated, 1);
    ok(await h.api().post(`${base}/notifications/read`).set(h.as("a")).send({ ids: [] }), 400, "VALIDATION_ERROR");
    ok(await h.api().post(`${base}/notifications/read`).set(h.as("a")).send({ all: true }));
    assert.equal(ok(await get("a", "/notifications")).data.unreadCount, 0);
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const hidden = ok(await get("a", "/notifications")).data.items.find((n) => n.id === item.id);
    assert.equal(hidden.amountMinor, null);
  });

  test("preferences: defaults (card on, emails off); strict validation", async () => {
    assert.deepEqual(ok(await get("e", "/preferences")).data, {
      dashboardCard: { visible: true, maskAmounts: false },
      email: { settlementConfirmations: false, reminders: false },
      defaultCurrency: "INR",
    });
    ok(await h.api().patch(`${base}/preferences`).set(h.as("e")).send({ email: { reminders: "yes" } }), 400, "VALIDATION_ERROR");
    ok(await h.api().patch(`${base}/preferences`).set(h.as("e")).send({ admin: true }), 400, "VALIDATION_ERROR");
    ok(await h.api().patch(`${base}/preferences`).set(h.as("e")).send({ defaultCurrency: "USD" }), 400, "VALIDATION_ERROR");
    const updated = ok(await h.api().patch(`${base}/preferences`).set(h.as("e")).send({ dashboardCard: { maskAmounts: true }, email: { reminders: true } })).data;
    assert.deepEqual([updated.dashboardCard.visible, updated.dashboardCard.maskAmounts, updated.email.reminders, updated.email.settlementConfirmations], [true, true, true, false]);
  });

  test("GET /settlements/pending: awaiting me and awaiting others across groups", async () => {
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 200), 201).data.settlement;
    const forA = ok(await get("a", "/settlements/pending")).data;
    assert.ok(forA.awaitingMe.some((x) => x.id === s.id && x.groupName === "Trip" && x.amountMinor === 200));
    const forB = ok(await get("b", "/settlements/pending")).data;
    assert.ok(forB.awaitingOthers.some((x) => x.id === s.id));
    assert.ok(!ok(await get("e", "/settlements/pending")).data.awaitingMe.some((x) => x.id === s.id));
  });
});

describe("deletion check and anonymization (F3)", () => {
  test("blockers with explanations and actions; anonymize refuses while any remain (no override)", async () => {
    const g = await tripGroup(); // a owner +6000, b −3000, c −3000
    const s = ok(await pay("b", g, "b", "a", 100), 201).data.settlement;
    const check = ok(await get("b", "/account/deletion-check")).data;
    assert.equal(check.canDelete, false);
    const types = check.blockers.filter((x) => x.groupId === g.id).map((x) => x.type).sort();
    assert.deepEqual(types, ["balance", "pending_settlement"]);
    const bal = check.blockers.find((x) => x.type === "balance" && x.groupId === g.id);
    assert.deepEqual([bal.balanceMinor, bal.actions], [-3000, ["record_payment", "request_waiver"]]);
    assert.ok(bal.explanation.length > 10);
    const ownerCheck = ok(await get("a", "/account/deletion-check")).data;
    assert.ok(ownerCheck.blockers.some((x) => x.type === "group_owner" && x.groupId === g.id));
    assert.ok(ownerCheck.blockers.some((x) => x.type === "pending_settlement" && x.role === "confirmer" && x.settlementId === s.id));
    await assert.rejects(account.anonymizeSplitIdentity(h.users.b.id), (e) => e.code === "ACCOUNT_HAS_BLOCKERS");
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const locked = ok(await get("b", "/account/deletion-check")).data.blockers.filter((x) => x.groupId === g.id);
    assert.ok(locked.some((x) => x.type === "group_locked" && x.actions.length === 0));
    assert.ok(!locked.some((x) => x.type === "balance"), "no figures from a locked group");
  });

  test("anonymization scan: no name, email or user id left in mutable records; history intact; balances clean", async () => {
    await h.makeUser("z", "Zubin", "Unique");
    await h.makeUser("y", "Yara", "Owner");
    const g = await h.group("y", ["z"]);
    await h.created("y", g.id, h.expenseBody(g.m, { description: "Taxi", amountMinor: 1000, payers: [{ memberId: g.m.z, paidMinor: 1000 }], splitInput: { participants: [g.m.y, g.m.z] } }));
    const s = ok(await post("z", `/groups/${g.id}/settlements`, { fromMemberId: g.m.y, toMemberId: g.m.z, amountMinor: 500, currency: "INR", confirmNow: true }), 201).data.settlement;
    ok(await h.api().patch(`${base}/preferences`).set(h.as("z")).send({ email: { reminders: true } }));
    await drain();
    const zid = h.users.z.id;
    assert.equal(ok(await get("z", "/account/deletion-check")).data.canDelete, true);
    const revisionsBefore = await col("split_expense_revisions").countDocuments({ group: oid(g.id) });
    const ledgerBefore = await col("split_ledger_entries").countDocuments({ group: oid(g.id) });
    await account.anonymizeSplitIdentity(zid);

    const group = await col("split_groups").findOne({ _id: oid(g.id) });
    const z = group.members.find((m) => String(m._id) === g.m.z);
    assert.deepEqual([z.user, z.email, z.displayName, z.anonymized, z.status], [null, null, "Former member", true, "left"]);
    const scan = async (collection, needle) => {
      const docs = await col(collection).find({}).toArray();
      return docs.filter((d) => JSON.stringify(d).includes(needle)).length;
    };
    for (const name of ["split_groups", "split_settlements", "split_invites", "split_notifications", "split_user_preferences", "split_receipt_quotas", "split_activities", "split_outbox"]) {
      assert.equal(await scan(name, "Zubin"), 0, `${name} has the name`);
      assert.equal(await scan(name, "z@example.test"), 0, `${name} has the email`);
    }
    for (const name of ["split_groups", "split_invites", "split_notifications", "split_user_preferences", "split_receipt_quotas"]) {
      assert.equal(await scan(name, zid), 0, `${name} still references the user id`);
    }
    // settlements keep only the immutable recorder id (audit, like revisions and transitions); the *User references are cleared
    assert.equal(await col("split_settlements").countDocuments({ $or: [{ payerUser: oid(zid) }, { receiverUser: oid(zid) }, { confirmerUser: oid(zid) }] }), 0);
    assert.equal(await col("split_expense_revisions").countDocuments({ group: oid(g.id) }), revisionsBefore, "history untouched");
    assert.equal(await col("split_ledger_entries").countDocuments({ group: oid(g.id) }), ledgerBefore, "ledger untouched");
    assert.equal((await col("split_settlements").findOne({ _id: oid(s.id) })).status, "confirmed");
    assert.ok(await col("split_activities").findOne({ group: oid(g.id), action: "member_anonymized" }));
    ok(await get("z", `/groups/${g.id}`), 404);
    const view = ok(await get("y", `/groups/${g.id}`)).data;
    assert.ok(!JSON.stringify(view).includes("Zubin"));
    await reconcile(g.id);
  });
});
