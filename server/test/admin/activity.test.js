/** Overview, Shared, Savings and Split & Settle of one user, and what they must not show. */
const { createHarness } = require("./harness");
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const h = createHarness();
const oid = () => new mongoose.Types.ObjectId();
const DAY = 24 * 60 * 60 * 1000;
const today = require("../../src/services/savings/challenge").indiaNow().date;
const dayFromNow = (days) => new Date(Date.parse(today) + days * DAY);
let user;
let other;
let base;
let models;

before(async () => {
  await h.start();
  await h.makeUser("admin", { role: "admin" });
  await h.makeUser("user", { firstName: "Una" });
  await h.makeUser("other", { firstName: "Otto" });
  await h.makeUser("empty");
  user = h.users.user.id;
  other = h.users.other.id;
  base = `/admin/users/${user}`;
  models = {
    Share: require("../../src/models/Share"),
    Link: require("../../src/models/NoteShareLink"),
    Entry: require("../../src/models/savings/SavingsEntry"),
    Event: require("../../src/models/savings/SavingsEvent"),
    Extra: require("../../src/models/savings/SavingsExtraTransaction"),
    Account: require("../../src/models/savings/SavingsExtraAccount"),
    Plan: require("../../src/models/savings/SavingsPlan"),
    Settings: require("../../src/models/savings/SavingsSettings"),
    Reminders: require("../../src/models/savings/SavingsReminderPreference"),
    Reminder: require("../../src/models/savings/SavingsReminder"),
  };
});
after(h.stop);

const data = async (path) => {
  const answer = await h.get(`${base}${path}`);
  assert.equal(answer.status, 200, `${path}: ${answer.text}`);
  return answer.body.data;
};
const titles = async (path) => (await data(path)).map(({ title }) => title);

describe("shared", () => {
  let notes;
  before(async () => {
    const note = (owner, title) => h.Note.create({ user: owner, title, content: "<p>NOTETEXT</p>" });
    notes = {
      people: await note(user, "Trip (plan)"),
      open: await note(user, "Open link"),
      old: await note(user, "Old link"),
      expired: await note(user, "Expired"),
      none: await note(user, "Not shared"),
      byOther: await note(other, "From Otto"),
      byEmail: await note(other, "By email"),
      strangers: await note(other, "Strangers"),
    };
    const share = (owner, target, fields) =>
      models.Share.create({ owner, note: target._id, token: `SECRETTOKEN${target._id}`, ...fields });
    await share(user, notes.people, {
      access: "restricted",
      permission: "edit",
      views: 4,
      recipients: [{ email: "other@example.test", user: other }, { email: "friend@example.test" }],
    });
    await share(user, notes.expired, { access: "public", expiresAt: new Date(Date.now() - DAY) });
    const link = (target, fields) =>
      models.Link.create({ owner: user, note: target._id, tokenHash: `SECRETHASH${target._id}`, hint: "HINT", opens: 2, ...fields });
    await link(notes.open, {});
    await link(notes.old, { status: "revoked", revokedAt: new Date() });
    const forUser = (fields) => ({ access: "restricted", permission: "edit", recipients: [fields, { email: "third@example.test" }] });
    await share(other, notes.byOther, forUser({ email: "user@example.test", user }));
    await share(other, notes.byEmail, forUser({ email: "user@example.test" }));
    await share(other, notes.strangers, { access: "restricted", recipients: [{ email: "third@example.test" }] });
  });

  test("by the user: both kinds of sharing, with who and how", async () => {
    const items = await data("/shares");
    assert.deepEqual(new Set(items.map(({ title }) => title)), new Set(["Trip (plan)", "Open link", "Old link", "Expired"]));
    const trip = items.find(({ title }) => title === "Trip (plan)");
    assert.deepEqual(
      [trip.kind, trip.permission, trip.state, trip.views, trip.recipients.map(({ name }) => name)],
      ["people", "edit", "active", 4, ["Otto Test", "friend@example.test"]]
    );
    assert.equal(items.find(({ title }) => title === "Open link").kind, "link");
  });

  test("with the user: by account or email, editing only by account", async () => {
    const items = await data("/shares?direction=received");
    assert.deepEqual(new Set(items.map(({ title }) => title)), new Set(["From Otto", "By email"]));
    const of = (title) => items.find((item) => item.title === title);
    assert.equal(of("From Otto").permission, "edit");
    assert.equal(of("By email").permission, "view");
    assert.equal(of("By email").owner.name, "Otto Test");
    assert.doesNotMatch(JSON.stringify(items), /third@/, "other recipients stay private");
  });

  test("never a link, a token or the note's text", async () => {
    for (const path of ["/shares", "/shares?direction=received", "/notes", "/overview"]) {
      const { text } = await h.get(`${base}${path}`);
      assert.doesNotMatch(text, /SECRET|HINT|token|NOTETEXT|http/i, path);
    }
  });

  test("states, search and pages", async () => {
    assert.deepEqual(await titles("/shares?state=expired"), ["Expired"]);
    assert.deepEqual(await titles("/shares?state=stopped"), ["Old link"]);
    assert.deepEqual(await titles("/shares?search=(plan)"), ["Trip (plan)"]);
    const first = (await h.get(`${base}/shares?limit=3`)).body;
    const second = (await h.get(`${base}/shares?limit=3&page=2`)).body;
    assert.deepEqual(first.pagination, { page: 1, limit: 3, total: 4, pages: 2 });
    assert.equal(new Set([...first.data, ...second.data].map(({ id }) => id)).size, 4);
    for (const query of ["direction=x", "state=x", "search=a&search=b"]) {
      assert.equal((await h.get(`${base}/shares?${query}`)).status, 400, query);
    }
  });

  test("the notes list says which notes are open to others", async () => {
    const shared = (await data("/notes")).filter(({ isShared }) => isShared).map(({ title }) => title);
    assert.deepEqual(new Set(shared), new Set(["Trip (plan)", "Open link"]));
  });
});

describe("savings", () => {
  test("someone who never started", async () => {
    const savings = (await h.get(`/admin/users/${h.users.empty.id}/savings`)).body.data;
    assert.equal(savings.isStarted, false);
    assert.deepEqual(savings.years, []);
    assert.equal(savings.reminder.enabled, false);
    assert.equal(await models.Plan.countDocuments(), 0, "reading creates nothing");
  });

  test("totals are the ones the user sees; history has pages and reversals", async () => {
    const at = new Date();
    const challenge = "daily-savings-2027-01-05";
    await models.Plan.create({ user, startDate: "2027-01-05", endDate: "2027-12-31", lockedAt: at });
    await models.Settings.create({ user, currency: "USD" });
    await models.Entry.create({ user, challenge, day: 3, date: "2027-01-07", amount: 3, saved: true, additionalAmount: 0, savedAt: at, lastChangedAt: at, version: 3 });
    const event = (version, fields) =>
      models.Event.create({ user, challenge, day: 3, date: "2027-01-07", amount: 3, version, at: new Date(at.getTime() + version), requestKey: `SECRETKEY${version}`, ...fields });
    await event(1, { action: "saved" });
    const additional = await event(2, { action: "additional", amount: 10 });
    await event(3, { action: "additional_reversed", amount: 10, reverses: additional._id });
    await models.Account.create({ user, balance: 40, seq: 2 });
    await models.Extra.create({ user, seq: 1, type: "deposit", amount: 50, balanceAfter: 50, at, requestKey: "SECRETKEY-A" });
    await models.Extra.create({ user, seq: 2, type: "allocation", amount: 10, balanceAfter: 40, challenge, day: 10, date: "2027-01-14", at });
    await models.Event.create({ user: other, challenge, day: 1, date: "2027-01-05", amount: 1, version: 1, at, action: "saved" });
    await models.Reminders.create({ user, enabled: true, time: "20:00", confirmation: { email: "user@example.test", codeHash: "SECRETCODE", sentAt: at, expiresAt: at, attempts: 0 } });
    await models.Reminder.create({ user, challenge, day: 3, date: "2027-01-07", scheduledFor: at, status: "failed", attempts: 5, lastAttemptAt: at, lastError: "refused" });

    const savings = await data("/savings");
    const own = (await h.get("/savings/years", "user")).body.data;
    assert.equal(savings.startDate, "2027-01-05");
    assert.equal(savings.currency, "USD");
    assert.equal(savings.extraBalance, 40);
    for (const [key, value] of Object.entries(savings.years[0])) assert.equal(value, own.years[0][key], key);
    assert.equal(savings.years[0].savedDays, 1);
    assert.deepEqual([savings.reminder.enabled, savings.reminder.time, savings.reminder.last.status, savings.reminder.last.error], [true, "20:00", "failed", "refused"]);

    const history = (await h.get(`${base}/savings/history?limit=2`)).body;
    assert.equal(history.pagination.total, 3);
    assert.deepEqual(history.data.map(({ action, reversed }) => [action, reversed]), [["additional_reversed", false], ["additional", true]]);
    assert.equal((await h.get(`${base}/savings/history?year=2028`)).body.pagination.total, 0);
    assert.equal((await h.get(`${base}/savings/history?year=2027`)).body.pagination.total, 3);
    const extra = await data("/savings/history?type=extra");
    assert.deepEqual(extra.map(({ action, amount, balanceAfter }) => [action, amount, balanceAfter]), [["allocation", 10, 40], ["deposit", 50, 50]]);
    assert.doesNotMatch(JSON.stringify([savings, history, extra]), /SECRET|requestKey|confirmation/);
    for (const query of ["type=x", "year=abc", "page=0"]) {
      assert.equal((await h.get(`${base}/savings/history?${query}`)).status, 400, query);
    }
  });
});

describe("split & settle", () => {
  test("counts and nothing else", async () => {
    // Only the fields that are counted; Split & Settle has its own tests
    const insert = (name, documents) => mongoose.connection.collection(name).insertMany(documents);
    const id = new mongoose.Types.ObjectId(user);
    const otherId = new mongoose.Types.ObjectId(other);
    const member = (account, status) => ({ _id: oid(), user: account, displayName: "SECRETNAME", status, balanceMinor: 98765 });
    const group = (status, ...members) => ({ _id: oid(), name: "SECRETGROUP", status, members, directKey: oid().toHexString() });
    await insert("split_groups", [
      group("active", member(id, "active"), member(otherId, "active")),
      group("archived", member(id, "active")),
      group("active", member(id, "left"), member(otherId, "active")),
      group("active", member(id, "left"), member(id, "active")),
      group("deleted", member(id, "active")),
      group("active", member(otherId, "active")),
    ]);
    const expense = (fields) => ({ _id: oid(), description: "SECRETDINNER", amountMinor: 98765, status: "active", scope: "group", createdBy: id, idempotencyKey: oid().toHexString(), ...fields });
    await insert("split_expenses", [
      expense(), expense(), expense({ status: "deleted" }), expense({ createdBy: otherId }),
      expense({ scope: "personal", owner: id }),
    ]);
    const settlement = (fields) => ({ _id: oid(), amountMinor: 98765, note: "SECRETNOTE", status: "pending", recordedBy: id, idempotencyKey: oid().toHexString(), ...fields });
    await insert("split_settlements", [
      settlement({ payerUser: id }), settlement({ receiverUser: id }),
      settlement({ payerUser: id, status: "confirmed" }), settlement({ payerUser: otherId }),
    ]);

    const answer = await h.get(`${base}/split`);
    assert.deepEqual(answer.body.data, {
      enabled: false,
      activeGroups: 3,
      pastGroups: 1,
      expensesAdded: 2,
      personalExpenses: 1,
      pendingSettlements: 2,
    });
    const overview = await h.get(`${base}/overview`);
    assert.deepEqual(overview.body.data.split, { activeGroups: 3, expensesAdded: 2 });
    assert.doesNotMatch(answer.text + overview.text, /SECRET|98765/);
  });
});

describe("overview, habits, calendar and audit log", () => {
  test("counts of every module and the last activity", async () => {
    await h.Task.create([{ user, title: "a", status: "completed" }, { user, title: "b" }, { user, title: "gone", isDeleted: true }]);
    await h.Routine.create({ user, name: "Morning", isActive: false });
    await h.UserSession.create({ user, refreshTokenHash: "SECRETHASH", expiresAt: new Date(), rotatedAt: new Date("2030-01-01"), isRevoked: true });
    const overview = await data("/overview");
    assert.deepEqual(overview.tasks, { total: 2, completed: 1 });
    assert.deepEqual(overview.routines, { total: 1, active: 0 });
    assert.deepEqual(overview.shared, { sent: 2, received: 2 });
    assert.deepEqual(overview.savings, { savedDays: 1 });
    assert.equal(overview.lastActiveAt, "2030-01-01T00:00:00.000Z");
    const empty = (await h.get(`/admin/users/${h.users.empty.id}/overview`)).body.data;
    assert.equal(empty.lastActiveAt, null);
    assert.equal(empty.notes.total, 0);
  });

  test("habits: completions instead of every date", async () => {
    const midnight = new Date(new Date().setHours(0, 0, 0, 0));
    await h.Habit.create([
      { user, title: "Run", completedDates: [new Date(midnight - 3 * DAY), midnight] },
      { user, title: "Read", completedDates: [new Date(midnight - 3 * DAY)] },
      { user, title: "New" },
    ]);
    const byTitle = Object.fromEntries((await data("/habits")).map((habit) => [habit.title, habit]));
    assert.deepEqual([byTitle.Run.completions, byTitle.Run.doneToday], [2, true]);
    assert.deepEqual([byTitle.Read.completions, byTitle.Read.doneToday], [1, false]);
    assert.deepEqual([byTitle.New.completions, byTitle.New.doneToday, byTitle.New.lastCompletedAt], [0, false, null]);
    assert.equal("completedDates" in byTitle.Run, false);
  });

  test("calendar: upcoming nearest first, past latest first", async () => {
    for (const [title, days] of [["long ago", -9], ["yesterday", -1], ["today", 0], ["later", 5]]) {
      await h.Event.create({ user, title, date: dayFromNow(days) });
    }
    assert.deepEqual(await titles("/events?when=upcoming"), ["today", "later"]);
    assert.deepEqual(await titles("/events?when=past"), ["yesterday", "long ago"]);
    assert.deepEqual(await titles("/events"), ["long ago", "yesterday", "today", "later"]);
    assert.equal((await h.get(`${base}/events?when=x`)).status, 400);
    assert.deepEqual((await data("/overview")).events, { total: 4, upcoming: 2 });
  });

  test("a blocked address shows in spite of consent", async () => {
    await h.EmailPreference.create({ user, productUpdates: true, suppressedAt: new Date(), suppressedReason: "bounce" });
    const { productUpdates, emailSuppressed } = await data("");
    assert.deepEqual([productUpdates, emailSuppressed], [true, "bounce"]);
  });

  test("the audit log of one user", async () => {
    assert.equal((await h.patch(`/admin/users/${other}/status`, "admin", { status: "blocked", reason: "Testing" })).status, 200);
    const total = async (id) => (await h.get(`/admin/audit?user=${id}`)).body.pagination.total;
    assert.equal(await total(other), 1);
    assert.equal(await total(user), 0, "looking at the tabs is not recorded");
    assert.equal((await h.get("/admin/audit?user=abc")).status, 400);
  });
});
