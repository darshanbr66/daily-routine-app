const { createHarness } = require("./harness");
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const h = createHarness();
const SECRET = "my private diary";
let base;
let note;

before(async () => {
  await h.start();
  await h.makeUser("admin", { role: "admin" });
  await h.makeUser("user");
  await h.makeUser("other");
  base = `/admin/users/${h.users.user.id}`;
  const user = h.users.user.id;
  await h.Task.create(
    Array.from({ length: 23 }, (_, i) => ({ user, title: `Task ${i} (a+b)`, status: i < 5 ? "completed" : "todo" }))
  );
  await h.Task.create({ user, title: "Deleted", isDeleted: true });
  await h.Task.create({ user: h.users.other.id, title: "Not theirs" });
  await h.Habit.create({ user, title: "Run", category: h.Habit.schema.path("category").enumValues[0] });
  await h.Event.create({ user, title: "Dentist", date: new Date("2027-01-10"), startTime: "10:00", endTime: "11:00" });
  await h.Routine.create({ user, name: "Morning", timeOfDay: h.Routine.schema.path("timeOfDay").enumValues[0] });
  note = await h.Note.create({
    user,
    title: "Thoughts",
    content: `<p>${SECRET}</p>`,
    attachments: [{ fileId: new mongoose.Types.ObjectId(), filename: "scan-secret.pdf" }],
  });
});
after(h.stop);

test("tasks: pages, totals over all pages, only this user's", async () => {
  const first = (await h.get(`${base}/tasks`)).body;
  assert.equal(first.data.length, 20);
  assert.equal(first.pagination.total, 23);
  assert.deepEqual(first.summary, { total: 23, completed: 5, pending: 18 });
  const second = (await h.get(`${base}/tasks?page=2`)).body;
  assert.equal(second.data.length, 3);
  assert.equal(new Set([...first.data, ...second.data].map(({ _id }) => _id)).size, 23);
});

test("filters and searches with special characters work", async () => {
  const total = async (path) => (await h.get(`${base}${path}`)).body.pagination?.total;
  assert.equal(await total("/tasks?status=completed"), 5);
  assert.equal(await total(`/tasks?search=${encodeURIComponent("(a+b)")}`), 23);
  assert.equal(await total("/tasks?search=("), 23);
  assert.equal(await total("/events?search=["), 0);
  assert.equal(await total("/events?startDate=2027-01-01&endDate=2027-01-31"), 1);
  assert.equal(await total("/events?startDate=2027-02-01"), 0);
  assert.equal(await total("/routines?search=*"), 0);
  assert.equal(await total("/habits"), 1);
  assert.equal(await total("/goals"), 0);
  for (const query of ["/tasks?search=a&search=b", "/tasks?status=x", "/events?startDate=soon", "/routines?isActive=x"]) {
    assert.equal((await h.get(`${base}${query}`)).status, 400, query);
  }
});

describe("notes", () => {
  test("the list has no text or file names, and search can't probe the text", async () => {
    const answer = await h.get(`${base}/notes`);
    assert.equal(answer.body.data.length, 1);
    assert.equal(answer.body.data[0].title, "Thoughts");
    assert.equal(answer.body.data[0].attachmentCount, 1);
    assert.doesNotMatch(answer.text, /private|content|scan-secret|lastEditedBy/);
    assert.equal((await h.get(`${base}/notes?search=private`)).body.pagination.total, 0);
    assert.equal((await h.get(`${base}/notes?search=thought`)).body.pagination.total, 1);
    assert.equal((await h.audit()).length, 0, "listing is not a view");
  });

  test("every view of the text is recorded, without the text", async () => {
    const path = `${base}/notes/${note._id}/content`;
    for (let i = 0; i < 2; i += 1) {
      const answer = await h.post(path);
      assert.equal(answer.status, 200);
      assert.equal(answer.body.data.content, `<p>${SECRET}</p>`);
      assert.equal(answer.headers["cache-control"], "no-store");
    }
    const records = await h.audit({ action: "note.viewed" });
    assert.equal(records.length, 2);
    assert.equal(String(records[0].actor), h.users.admin.id);
    assert.equal(String(records[0].user), h.users.user.id);
    assert.equal(String(records[0].targetId), String(note._id));
    assert.doesNotMatch(JSON.stringify(records), /private|Thoughts/);
  });

  test("without a record there is no text", async (t) => {
    const repository = require("../../src/repositories/adminAudit.repository");
    t.mock.method(repository, "create", async () => { throw new Error("no audit"); });
    t.mock.method(console, "error", () => {});
    const answer = await h.post(`${base}/notes/${note._id}/content`);
    assert.equal(answer.status, 500);
    assert.doesNotMatch(answer.text, /private/);
  });

  test("only through the note's owner", async () => {
    assert.equal((await h.post(`/admin/users/${h.users.other.id}/notes/${note._id}/content`)).status, 404);
    assert.equal((await h.post(`${base}/notes/abc/content`)).status, 400);
    assert.equal((await h.get(`${base}/notes/${note._id}/content`)).status, 404, "never by GET");
  });

  test("the user's own Notes are unchanged", async () => {
    const own = (await h.get("/notes", "user")).body;
    assert.match(JSON.stringify(own), new RegExp(SECRET));
  });
});
