/**
 * Integration suite: collaborative notes, sharing, activity, versions,
 * concurrency and authentication, run against the real Express app.
 *
 * Not a test file itself: standalone.test.js and replset.test.js run it
 * once per MongoDB topology (see test/README.md). The database is always
 * a throwaway in-memory MongoDB; see helpers/isolation.js.
 */
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

const { TOPOLOGY, assertLocalDatabase } = require("./helpers/isolation");

// Capture emails instead of sending them (before services load)
const sentEmails = [];
require("../src/config/mail").sendEmail = async (msg) => {
  sentEmails.push(msg);
  return {};
};

// Codes are emailed in the background: wait for the message
const waitForEmail = async (count = 1, timeoutMs = 2000) => {
  const start = Date.now();
  while (sentEmails.length < count) {
    if (Date.now() - start > timeoutMs) throw new Error("No email was sent.");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const { MongoMemoryServer, MongoMemoryReplSet } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

const REPLSET = TOPOLOGY === "replset";
const req = (p) => require(`../${p}`);

let mongod;
let app;
let User, Note, Share, NoteActivity, NoteVersion;
let generateAccessToken;

const users = {};
const auth = (u) => ({ Authorization: `Bearer ${users[u].token}` });
const api = () => request(app);

const makeUser = async (key, firstName, lastName, email) => {
  const user = await User.create({
    firstName,
    lastName,
    email,
    password: "x".repeat(60),
  });
  users[key] = {
    id: String(user._id),
    email,
    name: `${firstName} ${lastName}`,
    token: generateAccessToken({ id: user._id, email, role: "user" }),
  };
};

const activity = async (token, who) => {
  const res = await api()
    .get(`/api/v1/shares/public/${token}/activity?limit=50`)
    .set(auth(who));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data.items;
};

before(async () => {
  mongod = REPLSET
    ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } })
    : await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);

  app = req("src/app.js");
  User = req("src/models/User.js");
  Note = req("src/models/Note.js");
  Share = req("src/models/Share.js");
  NoteActivity = req("src/models/NoteActivity.js");
  NoteVersion = req("src/models/NoteVersion.js");
  ({ generateAccessToken } = req("src/utils/jwt.js"));

  await Promise.all([
    NoteActivity.init(),
    NoteVersion.init(),
    Share.init(),
    req("src/models/NoteDeletionLog.js").init(),
  ]);

  await makeUser("owner", "Darshan", "", "darshan@example.com");
  await makeUser("ed1", "Suresha", "Raju", "suresha@example.com");
  await makeUser("ed2", "Rajesh", "Kumar", "rajesh@example.com");
  await makeUser("viewer", "Vani", "Rao", "vani@example.com");
  await makeUser("outsider", "Otto", "Side", "otto@example.com");
});

after(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
});

/* ------------------------------------------------------------------ */

describe("collaborative note", () => {
  let noteId;
  let token;
  let shareId;

  test("owner creates a note -> note_created activity", async () => {
    const res = await api()
      .post("/api/v1/notes")
      .set(auth("owner"))
      .send({
        title: "Trip plan",
        content: "<p>Day 1</p><script>alert(1)</script>",
        category: "personal",
        user: users.outsider.id, // mass assignment attempt
        revision: 99,
      });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    noteId = res.body.data._id;
    assert.equal(res.body.data.user, users.owner.id);
    assert.equal(res.body.data.revision, 0);
    assert.equal(res.body.data.content, "<p>Day 1</p>");

    const acts = await NoteActivity.find({ note: noteId }).lean();
    assert.equal(acts.length, 1);
    assert.equal(acts[0].action, "note_created");
    assert.equal(String(acts[0].actor), users.owner.id);
  });

  test("public link + Editor is refused", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "public", permission: "edit" });
    assert.equal(res.status, 400);
    assert.equal(await Share.countDocuments({ note: noteId }), 0);
  });

  test("Editor with only typed emails is refused", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({
        noteId,
        access: "restricted",
        permission: "edit",
        recipients: ["suresha@example.com"],
      });
    assert.equal(res.status, 400);
  });

  test("owner shares with two editors (by account) and a typed email", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({
        noteId,
        access: "restricted",
        permission: "edit",
        recipients: [
          { userId: users.ed1.id },
          { userId: users.ed2.id },
          "vani@example.com",
          "guest@outside.org",
        ],
      });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    token = res.body.data.token;
    shareId = res.body.data._id;
    assert.equal(res.body.data.permission, "edit");

    const acts = await NoteActivity.find({ note: noteId }).lean();
    const actions = acts.map((a) => a.action);
    assert.ok(actions.includes("share_created"));
    assert.equal(actions.filter((a) => a === "recipient_added").length, 4);
  });

  test("both editors open it with role editor; collaborators have no emails", async () => {
    for (const who of ["ed1", "ed2"]) {
      const res = await api()
        .get(`/api/v1/shares/public/${token}`)
        .set(auth(who));
      assert.equal(res.status, 200);
      const d = res.body.data;
      assert.equal(d.role, "editor");
      assert.equal(d.canEdit, true);
      assert.equal(d.canViewActivity, true);
      assert.equal(d.canRestoreVersions, false);
      const names = d.collaborators.map((c) => c.name);
      assert.ok(names.includes("Darshan"));
      assert.ok(names.includes("Suresha Raju"));
      assert.ok(names.includes("Rajesh Kumar"));
      assert.ok(!JSON.stringify(d.collaborators).includes("guest@outside.org"));
      assert.ok(!JSON.stringify(d).includes("darshan@example.com"));
    }
  });

  test("editor 1 updates content -> recorded as Suresha", async () => {
    const res = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({
        content: "<p>Day 1: Mysore</p>",
        baseRevision: 0,
        actor: users.owner.id, // spoofing attempt is ignored
        actorName: "Darshan",
      });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.note.revision, 1);
    assert.equal(res.body.data.note.lastEditedBy, "Suresha Raju");
  });

  test("editor 2 and owner both see Suresha's change", async () => {
    for (const who of ["ed2", "owner"]) {
      const items = await activity(token, who);
      const change = items.find((a) => a.action === "content_changed");
      assert.ok(change, `${who} sees content change`);
      assert.equal(change.actor.name, "Suresha Raju");
      assert.equal(change.fromRevision, 0);
      assert.equal(change.toRevision, 1);
    }
  });

  test("title change records previous and new title", async () => {
    const res = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed2"))
      .send({ title: "Mysore trip", baseRevision: 1 });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const items = await activity(token, "ed1");
    const t = items.find((a) => a.action === "title_changed");
    assert.equal(t.actor.name, "Rajesh Kumar");
    assert.equal(t.from, "Trip plan");
    assert.equal(t.to, "Mysore trip");
  });

  test("saving with nothing changed records nothing", async () => {
    const beforeCount = await NoteActivity.countDocuments({ note: noteId });
    const res = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({ title: "Mysore trip", content: "<p>Day 1: Mysore</p>", baseRevision: 2 });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.note.revision, 2);
    assert.equal(await NoteActivity.countDocuments({ note: noteId }), beforeCount);
  });

  test("concurrent edit: stale save is rejected with the latest text", async () => {
    // Darshan (owner) and Suresha both opened revision 2
    const ok = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ content: "<p>Owner's update</p>", baseRevision: 2 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.revision, 3);

    const stale = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({ content: "<p>Suresha's older draft</p>", baseRevision: 2 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "NOTE_CONFLICT");
    assert.equal(stale.body.latest.revision, 3);
    assert.equal(stale.body.latest.content, "<p>Owner's update</p>");
    assert.equal(stale.body.latest.editedBy, "Darshan");

    const note = await Note.findById(noteId).lean();
    assert.equal(note.content, "<p>Owner's update</p>");
  });

  test("owner's form save without title/content change doesn't conflict or log", async () => {
    // Stale baseRevision, but only category changes; title/content equal
    const note = await Note.findById(noteId).lean();
    const count = await NoteActivity.countDocuments({ note: noteId });
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({
        title: note.title,
        content: note.content,
        category: "work",
        color: "#ffffff", // same as default #FFFFFF
        isPinned: true,
        baseRevision: 0,
      });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const acts = await NoteActivity.find({ note: noteId })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    const added = acts.slice(count).map((a) => a.action).sort();
    assert.deepEqual(added, ["category_changed", "pin_changed"]);
  });

  test("owner colour change is recorded", async () => {
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ color: "#FDE68A" });
    assert.equal(res.status, 200);
    const last = await NoteActivity.findOne({ note: noteId }).sort({ _id: -1 }).lean();
    assert.equal(last.action, "color_changed");
    assert.equal(last.from, "#FFFFFF");
    assert.equal(last.to, "#FDE68A");
  });

  test("owner PUT with a stale revision and different content -> 409", async () => {
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ content: "<p>stale</p>", baseRevision: 1 });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "NOTE_CONFLICT");
  });

  let fileId;

  test("editor uploads, replaces and deletes attachments -> activity", async () => {
    const up = await api()
      .post(`/api/v1/shares/public/${token}/attachments`)
      .set(auth("ed2"))
      .attach("file", Buffer.from("ticket"), {
        filename: "Train_Tickets.pdf",
        contentType: "application/pdf",
      });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    fileId = up.body.data.note.attachments[0].fileId;

    const rep = await api()
      .put(`/api/v1/shares/public/${token}/attachments/${fileId}`)
      .set(auth("ed1"))
      .attach("file", Buffer.from("ticket v2"), {
        filename: "Train_Tickets_v2.pdf",
        contentType: "application/pdf",
      });
    assert.equal(rep.status, 200, JSON.stringify(rep.body));
    const newId = rep.body.data.note.attachments[0].fileId;
    assert.notEqual(newId, fileId);
    assert.equal(rep.body.data.note.attachments.length, 1);

    const del = await api()
      .delete(`/api/v1/shares/public/${token}/attachments/${newId}`)
      .set(auth("ed1"));
    assert.equal(del.status, 200);
    assert.equal(del.body.data.note.attachments.length, 0);

    const items = await activity(token, "owner");
    const byAction = Object.fromEntries(items.map((a) => [a.action, a]));
    assert.equal(byAction.attachment_uploaded.actor.name, "Rajesh Kumar");
    assert.equal(byAction.attachment_uploaded.to, "Train_Tickets.pdf");
    assert.equal(byAction.attachment_replaced.from, "Train_Tickets.pdf");
    assert.equal(byAction.attachment_replaced.to, "Train_Tickets_v2.pdf");
    assert.equal(byAction.attachment_deleted.from, "Train_Tickets_v2.pdf");
    assert.equal(byAction.attachment_deleted.actor.name, "Suresha Raju");
  });

  test("10-attachment limit still applies", async () => {
    for (let i = 0; i < 10; i += 1) {
      const r = await api()
        .post(`/api/v1/shares/public/${token}/attachments`)
        .set(auth("ed1"))
        .attach("file", Buffer.from(`f${i}`), {
          filename: `f${i}.txt`,
          contentType: "text/plain",
        });
      assert.equal(r.status, 201);
    }
    const r = await api()
      .post(`/api/v1/shares/public/${token}/attachments`)
      .set(auth("ed1"))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(r.status, 400);
    const note = await Note.findById(noteId).lean();
    assert.equal(note.attachments.length, 10);
  });

  test("version history: list, inspect, owner-only restore", async () => {
    const list = await api()
      .get(`/api/v1/shares/public/${token}/versions`)
      .set(auth("ed1"));
    assert.equal(list.status, 200);
    const revs = list.body.data.map((v) => v.revision);
    assert.deepEqual(revs, [3, 2, 1, 0]);
    assert.equal(list.body.data[0].current, true);
    assert.equal(list.body.data[1].authorName, "Rajesh Kumar");
    assert.equal(list.body.data[2].authorName, "Suresha Raju");
    assert.ok(!("content" in list.body.data[1]));

    const v1 = await api()
      .get(`/api/v1/shares/public/${token}/versions/1`)
      .set(auth("ed2"));
    assert.equal(v1.status, 200);
    assert.equal(v1.body.data.content, "<p>Day 1: Mysore</p>");
    assert.equal(v1.body.data.title, "Trip plan");

    const byEditor = await api()
      .post(`/api/v1/shares/public/${token}/versions/1/restore`)
      .set(auth("ed1"))
      .send({});
    assert.equal(byEditor.status, 403);

    const restored = await api()
      .post(`/api/v1/shares/public/${token}/versions/1/restore`)
      .set(auth("owner"))
      .send({ baseRevision: 3 });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.data.note.revision, 4);
    assert.equal(restored.body.data.note.content, "<p>Day 1: Mysore</p>");
    assert.equal(restored.body.data.note.title, "Trip plan");

    // Nothing overwritten: revision 3 is now archived
    const list2 = await api()
      .get(`/api/v1/shares/public/${token}/versions`)
      .set(auth("owner"));
    assert.deepEqual(list2.body.data.map((v) => v.revision), [4, 3, 2, 1, 0]);
    assert.equal(list2.body.data[0].restoredFrom, 1);
    const v3 = await api()
      .get(`/api/v1/shares/public/${token}/versions/3`)
      .set(auth("owner"));
    assert.equal(v3.body.data.content, "<p>Owner's update</p>");

    const items = await activity(token, "ed2");
    const r = items.find((a) => a.action === "version_restored");
    assert.equal(r.actor.name, "Darshan");
    assert.equal(r.meta.restoredRevision, 1);
    assert.equal(r.fromRevision, 3);
    assert.equal(r.toRevision, 4);
  });

  test("activity is paginated newest-first", async () => {
    const all = await activity(token, "owner");
    const p1 = await api()
      .get(`/api/v1/shares/public/${token}/activity?limit=5`)
      .set(auth("owner"));
    assert.equal(p1.body.data.items.length, 5);
    assert.ok(p1.body.data.nextCursor);
    const p2 = await api()
      .get(
        `/api/v1/shares/public/${token}/activity?limit=5&cursor=${p1.body.data.nextCursor}`
      )
      .set(auth("owner"));
    const ids = [...p1.body.data.items, ...p2.body.data.items].map((a) => a.id);
    assert.deepEqual(ids, all.slice(0, 10).map((a) => a.id));
    for (let i = 1; i < all.length; i += 1) {
      assert.ok(new Date(all[i - 1].createdAt) >= new Date(all[i].createdAt));
    }
  });

  test("recipient emails are shown to the owner only", async () => {
    const ownerItems = await activity(token, "owner");
    const edItems = await activity(token, "ed1");
    const g = (items) =>
      items.find((a) => a.action === "recipient_added" && /outside.org/.test(a.to));
    assert.equal(g(ownerItems).to, "guest@outside.org");
    assert.equal(g(edItems).to, "g•••@outside.org");
  });

  test("viewer (typed-email account) can view but not modify", async () => {
    const view = await api()
      .get(`/api/v1/shares/public/${token}`)
      .set(auth("viewer"));
    assert.equal(view.status, 200);
    assert.equal(view.body.data.role, "viewer");
    assert.equal(view.body.data.canEdit, false);
    assert.equal(view.body.data.canViewActivity, false);
    assert.equal(view.body.data.editHint, "not_linked");
    assert.equal(view.body.data.note.lastEditedBy, null);

    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("viewer"))
      .send({ title: "hacked" });
    assert.equal(patch.status, 403);

    const up = await api()
      .post(`/api/v1/shares/public/${token}/attachments`)
      .set(auth("viewer"))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 403);

    const acts = await api()
      .get(`/api/v1/shares/public/${token}/activity`)
      .set(auth("viewer"));
    assert.equal(acts.status, 403);

    const vers = await api()
      .get(`/api/v1/shares/public/${token}/versions`)
      .set(auth("viewer"));
    assert.equal(vers.status, 403);
  });

  test("email-code guest can view but not edit", async () => {
    sentEmails.length = 0;
    await api()
      .post(`/api/v1/shares/public/${token}/request-code`)
      .send({ email: "guest@outside.org" })
      .expect(200);
    await waitForEmail(1);
    const code = sentEmails[0].html.match(/>(\d{6})</)[1];
    const verify = await api()
      .post(`/api/v1/shares/public/${token}/verify`)
      .send({ email: "guest@outside.org", code })
      .expect(200);
    const viewerToken = verify.body.viewerToken;

    const view = await api()
      .get(`/api/v1/shares/public/${token}`)
      .set("x-share-viewer", viewerToken);
    assert.equal(view.status, 200);
    assert.equal(view.body.data.role, "viewer");
    assert.equal(view.body.data.editHint, "sign_in");

    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set("x-share-viewer", viewerToken)
      .send({ title: "hacked" });
    assert.equal(patch.status, 401);
    assert.equal((await Note.findById(noteId)).title, "Trip plan");
  });

  test("outsider can't open, edit or read history", async () => {
    const view = await api().get(`/api/v1/shares/public/${token}`).set(auth("outsider"));
    assert.equal(view.status, 403);
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("outsider"))
      .send({ title: "x" });
    assert.equal(patch.status, 403);
    const acts = await api()
      .get(`/api/v1/shares/public/${token}/activity`)
      .set(auth("outsider"));
    assert.equal(acts.status, 403);
  });

  test("activity history can't be modified through the API", async () => {
    const items = await activity(token, "owner");
    const id = items[0].id;
    for (const [method, url] of [
      ["delete", `/api/v1/shares/public/${token}/activity/${id}`],
      ["patch", `/api/v1/shares/public/${token}/activity/${id}`],
      ["put", `/api/v1/shares/public/${token}/activity`],
      ["delete", `/api/v1/shares/public/${token}/activity`],
      ["post", `/api/v1/shares/public/${token}/activity`],
      ["delete", `/api/v1/shares/public/${token}/versions/1`],
      ["put", `/api/v1/shares/public/${token}/versions/1`],
    ]) {
      const res = await api()[method](url).set(auth("owner")).send({ actorName: "x" });
      assert.ok([404, 405].includes(res.status), `${method} ${url} -> ${res.status}`);
    }
    // Model level: records are append-only
    await assert.rejects(
      NoteActivity.updateOne({ _id: id }, { actorName: "x" }),
      /cannot be changed/
    );
    await assert.rejects(NoteActivity.deleteOne({ _id: id }), /cannot be changed/);
    await assert.rejects(
      NoteVersion.findOneAndUpdate({ note: noteId }, { content: "x" }),
      /cannot be changed/
    );
    const doc = await NoteActivity.findById(id);
    doc.actorName = "x";
    await assert.rejects(doc.save(), /cannot be changed/);
  });

  test("received shares report per-person permission", async () => {
    const ed = await api().get("/api/v1/shares/received").set(auth("ed1"));
    assert.equal(ed.body.data[0].permission, "edit");
    const v = await api().get("/api/v1/shares/received").set(auth("viewer"));
    assert.equal(v.body.data[0].permission, "view");
  });

  test("removed recipient loses access immediately", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({
        noteId,
        access: "restricted",
        permission: "edit",
        recipients: [{ userId: users.ed1.id }, "vani@example.com", "guest@outside.org"],
      });
    assert.equal(res.status, 200);

    const view = await api().get(`/api/v1/shares/public/${token}`).set(auth("ed2"));
    assert.equal(view.status, 403);
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed2"))
      .send({ title: "after removal" });
    assert.equal(patch.status, 403);

    const items = await activity(token, "owner");
    const removed = items.find((a) => a.action === "recipient_removed");
    assert.match(removed.from, /Rajesh Kumar/);
  });

  test("downgrading to Viewer stops editing; activity recorded", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({
        noteId,
        access: "restricted",
        permission: "view",
        recipients: [{ userId: users.ed1.id }],
      });
    assert.equal(res.status, 200);
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({ title: "x" });
    assert.equal(patch.status, 403);
    const last = (await activity(token, "owner")).find(
      (a) => a.action === "share_permission_changed"
    );
    assert.equal(last.from, "edit");
    assert.equal(last.to, "view");
  });

  test("expired link is inaccessible, including for edits", async () => {
    await Share.collection.updateOne(
      { token },
      { $set: { expiresAt: new Date(Date.now() - 1000), permission: "edit" } }
    );
    const view = await api().get(`/api/v1/shares/public/${token}`).set(auth("ed1"));
    assert.equal(view.status, 410);
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({ title: "x" });
    assert.equal(patch.status, 410);
    const acts = await api()
      .get(`/api/v1/shares/public/${token}/activity`)
      .set(auth("ed1"));
    assert.equal(acts.status, 410);
    await Share.collection.updateOne({ token }, { $set: { expiresAt: null } });
  });

  test("stop sharing -> share_revoked, link dead", async () => {
    const res = await api().delete(`/api/v1/shares/${shareId}`).set(auth("owner"));
    assert.equal(res.status, 200);
    const view = await api().get(`/api/v1/shares/public/${token}`).set(auth("ed1"));
    assert.equal(view.status, 404);
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("ed1"))
      .send({ title: "x" });
    assert.equal(patch.status, 404);
    const last = await NoteActivity.findOne({ note: noteId }).sort({ _id: -1 }).lean();
    assert.equal(last.action, "share_revoked");
    assert.equal(String(last.actor), users.owner.id);
  });

  test("deleting the note removes its history", async () => {
    await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner")).expect(200);
    assert.equal(await NoteActivity.countDocuments({ note: noteId }), 0);
    assert.equal(await NoteVersion.countDocuments({ note: noteId }), 0);
  });
});

/* ------------------------------------------------------------------ */

describe("legacy public Editor links", () => {
  let token;
  let noteId;

  before(async () => {
    const note = await Note.create({
      title: "Legacy",
      content: "old plain text",
      user: users.owner.id,
    });
    noteId = note._id;
    // Saved before the policy existed: public + edit
    const share = await Share.create({
      token: "legacy-public-edit-token",
      owner: users.owner.id,
      note: note._id,
      access: "public",
      permission: "edit",
    });
    token = share.token;
  });

  test("anonymous visitor can view but edits are rejected", async () => {
    const view = await api().get(`/api/v1/shares/public/${token}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.data.permission, "view");
    assert.equal(view.body.data.canEdit, false);
    assert.deepEqual(
      view.body.data.collaborators.map((c) => c.role),
      ["owner"]
    );

    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .send({ title: "hacked" });
    assert.equal(patch.status, 401);

    const up = await api()
      .post(`/api/v1/shares/public/${token}/attachments`)
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 401);

    const del = await api().delete(
      `/api/v1/shares/public/${token}/attachments/${new mongoose.Types.ObjectId()}`
    );
    assert.equal(del.status, 401);
  });

  test("signed-in stranger can't edit it either", async () => {
    const patch = await api()
      .patch(`/api/v1/shares/public/${token}/note`)
      .set(auth("outsider"))
      .send({ title: "hacked" });
    assert.equal(patch.status, 403);
    assert.equal((await Note.findById(noteId)).title, "Legacy");
  });

  test("owner sees the link flagged for reconfiguration", async () => {
    const res = await api().get(`/api/v1/shares/note/${noteId}`).set(auth("owner"));
    assert.equal(res.body.data.permission, "view");
    assert.equal(res.body.data.legacyPublicEdit, true);
    const pub = await api().get(`/api/v1/shares/public/${token}`).set(auth("owner"));
    assert.equal(pub.body.data.legacyPublicEdit, true);
  });

  test("legacy note (no revision field) edits and versions cleanly", async () => {
    await Note.collection.updateOne(
      { _id: noteId },
      { $unset: { revision: "", lastEditedBy: "", contentUpdatedAt: "", restoredFrom: "" } }
    );
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ content: "<p>new</p>", baseRevision: 0 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.revision, 1);
    const v0 = await NoteVersion.findOne({ note: noteId, revision: 0 }).lean();
    assert.equal(v0.content, "old plain text");
    assert.equal(v0.authorName, null);
  });
});

describe("public Viewer link", () => {
  test("anonymous viewing and attachment download still work", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("owner"))
      .send({ title: "Public", content: "<p>hello <strong>world</strong></p>" });
    const noteId = created.body.data._id;
    const up = await api()
      .post(`/api/v1/notes/${noteId}/attachments`)
      .set(auth("owner"))
      .attach("file", Buffer.from("abc"), { filename: "a.txt", contentType: "text/plain" });
    assert.equal(up.status, 201);
    const fileId = up.body.data.attachments[0].fileId;

    const share = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "public", permission: "view" });
    assert.equal(share.status, 200);
    const token = share.body.data.token;

    const view = await api().get(`/api/v1/shares/public/${token}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.data.note.content, "<p>hello <strong>world</strong></p>");
    assert.equal(view.body.data.role, "viewer");

    const file = await api().get(`/api/v1/shares/public/${token}/attachments/${fileId}`);
    assert.equal(file.status, 200);
    assert.equal(file.text ?? file.body.toString(), "abc");

    const acts = await api().get(`/api/v1/shares/public/${token}/activity`);
    assert.equal(acts.status, 401);
  });
});

/* ------------------------- Regression suites ------------------------- */

describe("regression: rich text", () => {
  test("editor content is sanitized the same as owner content", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("ed1"))
      .send({
        title: "Rich",
        content:
          '<h2>Head</h2><p><strong>b</strong> <em>i</em> <mark style="background-color: #fef08a">hl</mark> <a href="javascript:alert(1)">x</a> <a href="https://e.com">ok</a></p><ul><li>one</li></ul><blockquote><p>q</p></blockquote><img src=x onerror=alert(1)>',
      });
    assert.equal(created.status, 201);
    const c = created.body.data.content;
    assert.ok(c.includes("<h2>Head</h2>"));
    assert.ok(c.includes("<strong>b</strong>"));
    assert.ok(c.includes("<blockquote>"));
    assert.ok(c.includes("<mark"));
    assert.ok(!c.includes("javascript:"));
    assert.ok(!c.includes("<img"));
    assert.ok(c.includes('href="https://e.com"'));
  });

  test("plain-text notes stay plain text", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("ed1"))
      .send({ title: "Plain", content: "line 1\nline <2>" });
    assert.equal(created.body.data.content, "line 1\nline <2>");
  });
});

describe("regression: search", () => {
  test("matches text and title, not HTML tags", async () => {
    await api()
      .post("/api/v1/notes")
      .set(auth("ed2"))
      .send({ title: "Groceries", content: "<p><strong>Bananas</strong></p>" });
    const hit = await api().get("/api/v1/notes?search=banana").set(auth("ed2"));
    assert.equal(hit.body.count, 1);
    const tag = await api().get("/api/v1/notes?search=strong").set(auth("ed2"));
    assert.equal(tag.body.count, 0);
    const title = await api().get("/api/v1/notes?search=grocer").set(auth("ed2"));
    assert.equal(title.body.count, 1);
  });
});

describe("regression: user autocomplete", () => {
  test("finds users by name, excludes self, returns safe fields", async () => {
    const res = await api().get("/api/v1/users/search?q=raj").set(auth("owner"));
    assert.equal(res.status, 200);
    const names = res.body.data.map((u) => u.name);
    assert.ok(names.includes("Rajesh Kumar"));
    assert.ok(names.includes("Suresha Raju"));
    for (const u of res.body.data) {
      assert.deepEqual(Object.keys(u).sort(), ["avatar", "email", "id", "name"]);
    }
    const self = await api().get("/api/v1/users/search?q=darshan").set(auth("owner"));
    assert.equal(self.body.data.length, 0);
  });
});

describe("regression: owner attachments", () => {
  test("upload, download, replace, delete with activity", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("ed2"))
      .send({ title: "Files" });
    const noteId = created.body.data._id;
    const up = await api()
      .post(`/api/v1/notes/${noteId}/attachments`)
      .set(auth("ed2"))
      .attach("file", Buffer.from("one"), { filename: "one.txt", contentType: "text/plain" });
    assert.equal(up.status, 201);
    const fileId = up.body.data.attachments[0].fileId;

    const dl = await api().get(`/api/v1/notes/${noteId}/attachments/${fileId}`).set(auth("ed2"));
    assert.equal(dl.status, 200);

    const other = await api().get(`/api/v1/notes/${noteId}/attachments/${fileId}`).set(auth("ed1"));
    assert.equal(other.status, 404);

    const rep = await api()
      .put(`/api/v1/notes/${noteId}/attachments/${fileId}`)
      .set(auth("ed2"))
      .attach("file", Buffer.from("two"), { filename: "two.txt", contentType: "text/plain" });
    assert.equal(rep.status, 200);
    const newId = rep.body.data.attachments[0].fileId;
    const dl2 = await api().get(`/api/v1/notes/${noteId}/attachments/${newId}`).set(auth("ed2"));
    assert.equal(dl2.text ?? dl2.body.toString(), "two");

    const del = await api().delete(`/api/v1/notes/${noteId}/attachments/${newId}`).set(auth("ed2"));
    assert.equal(del.status, 200);

    const acts = await NoteActivity.find({ note: noteId }).sort({ _id: 1 }).lean();
    assert.deepEqual(acts.map((a) => a.action), [
      "note_created",
      "attachment_uploaded",
      "attachment_replaced",
      "attachment_deleted",
    ]);

    const bad = await api()
      .post(`/api/v1/notes/${noteId}/attachments`)
      .set(auth("ed2"))
      .attach("file", Buffer.from("x"), { filename: "x.exe", contentType: "application/x-msdownload" });
    assert.equal(bad.status, 400);
  });
});

describe("regression: sharing permissions", () => {
  test("public viewer share, restricted viewer share, owner-only settings", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("owner"))
      .send({ title: "Perm" });
    const noteId = created.body.data._id;

    const r = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "restricted", permission: "view", recipients: [{ userId: users.ed1.id }] });
    assert.equal(r.status, 200);

    // Non-owner can't change sharing
    const hijack = await api()
      .post("/api/v1/shares")
      .set(auth("ed1"))
      .send({ noteId, access: "public", permission: "view" });
    assert.equal(hijack.status, 404);
    const read = await api().get(`/api/v1/shares/note/${noteId}`).set(auth("ed1"));
    assert.equal(read.body.data, null);

    const view = await api().get(`/api/v1/shares/public/${r.body.data.token}`).set(auth("ed1"));
    assert.equal(view.status, 200);
    assert.equal(view.body.data.role, "viewer");

    const anon = await api().get(`/api/v1/shares/public/${r.body.data.token}`);
    assert.equal(anon.status, 403);
    assert.equal(anon.body.requiresVerification, true);
  });

  test("blocked editor account loses edit access", async () => {
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("owner"))
      .send({ title: "Block" });
    const noteId = created.body.data._id;
    const s = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "restricted", permission: "edit", recipients: [{ userId: users.ed2.id }] });
    await User.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(users.ed2.id) },
      { $set: { status: "blocked" } }
    );
    const patch = await api()
      .patch(`/api/v1/shares/public/${s.body.data.token}/note`)
      .set(auth("ed2"))
      .send({ title: "x" });
    assert.equal(patch.status, 401);
    await User.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(users.ed2.id) },
      { $set: { status: "active" } }
    );
  });
});

/* ------------------------- Final review additions ------------------------- */

describe("auth refresh endpoint", () => {
  test("no refresh cookie -> 401, not 500", async () => {
    const res = await api().post("/api/v1/auth/refresh");
    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
  });

  test("invalid refresh cookie -> 401 and the cookie is cleared", async () => {
    const res = await api()
      .post("/api/v1/auth/refresh")
      .set("Cookie", "refreshToken=not-a-real-token");
    assert.equal(res.status, 401);
    const cleared = (res.headers["set-cookie"] || []).join(";");
    assert.match(cleared, /refreshToken=;/);
  });

  test("valid session still refreshes (and rotates)", async () => {
    await api()
      .post("/api/v1/auth/register")
      .send({ firstName: "Ref", lastName: "Resh", email: "refresh@example.com", password: "Password123!" });
    const login = await api()
      .post("/api/v1/auth/login")
      .send({ email: "refresh@example.com", password: "Password123!" });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const cookie = login.headers["set-cookie"].find((c) => c.startsWith("refreshToken="));
    const res = await api().post("/api/v1/auth/refresh").set("Cookie", cookie.split(";")[0]);
    assert.equal(res.status, 200);
    assert.ok(res.body.accessToken);
    const rotated = res.headers["set-cookie"].find((c) => c.startsWith("refreshToken="));
    assert.notEqual(rotated.split(";")[0], cookie.split(";")[0]);
    // The old token is rotated out: within the cross-tab grace period it
    // still gives an access token but never a new cookie (replay after
    // the grace period: see "cross-tab refresh coordination")
    const reuse = await api().post("/api/v1/auth/refresh").set("Cookie", cookie.split(";")[0]);
    assert.equal(reuse.status, 200);
    assert.ok(!(reuse.headers["set-cookie"] || []).some((c) => c.startsWith("refreshToken=") && !c.startsWith("refreshToken=;")));
  });

  test("sessions created in the same second get distinct tokens; logout ends only its own", async () => {
    const cookies = [];
    for (let i = 0; i < 2; i += 1) {
      const login = await api()
        .post("/api/v1/auth/login")
        .send({ email: "refresh@example.com", password: "Password123!" });
      cookies.push(login.headers["set-cookie"].find((c) => c.startsWith("refreshToken=")).split(";")[0]);
    }
    assert.notEqual(cookies[0], cookies[1]);
    await api().post("/api/v1/auth/logout").set("Cookie", cookies[0]).expect(200);
    assert.equal((await api().post("/api/v1/auth/refresh").set("Cookie", cookies[0])).status, 401);
    assert.equal((await api().post("/api/v1/auth/refresh").set("Cookie", cookies[1])).status, 200);
  });
});

describe("audit history guards", () => {
  let noteId;
  before(async () => {
    const res = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Guarded" });
    noteId = res.body.data._id;
    await api().put(`/api/v1/notes/${noteId}`).set(auth("owner")).send({ content: "<p>v1</p>", baseRevision: 0 });
  });

  test("document-level and bulk mutations are refused", async () => {
    const act = await NoteActivity.findOne({ note: noteId });
    await assert.rejects(act.deleteOne(), /cannot be changed/);
    await assert.rejects(act.updateOne({ actorName: "x" }), /cannot be changed/);
    await assert.rejects(
      NoteActivity.bulkWrite([{ deleteOne: { filter: { _id: act._id } } }]),
      /cannot be changed/
    );
    const ver = await NoteVersion.findOne({ note: noteId });
    await assert.rejects(ver.deleteOne(), /cannot be changed/);
    await assert.rejects(NoteVersion.updateMany({}, { content: "x" }), /cannot be changed/);
  });

  test("deleteMany only for exactly one note", async () => {
    await assert.rejects(NoteActivity.deleteMany({}), /cannot be changed/);
    await assert.rejects(
      NoteActivity.deleteMany({ note: { $ne: new mongoose.Types.ObjectId() } }),
      /cannot be changed/
    );
    await assert.rejects(
      NoteVersion.deleteMany({ note: noteId, revision: 0 }),
      /cannot be changed/
    );
    assert.ok((await NoteActivity.countDocuments({ note: noteId })) >= 2);
  });
});

describe("concurrency", () => {
  test("parallel saves from the same revision: exactly one wins", async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Race" });
    const noteId = created.body.data._id;
    const s = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "restricted", permission: "edit", recipients: [{ userId: users.ed1.id }, { userId: users.ed2.id }] });
    const token = s.body.data.token;

    const results = await Promise.all(
      ["owner", "ed1", "ed2", "ed1", "ed2"].map((who, i) =>
        api()
          .patch(`/api/v1/shares/public/${token}/note`)
          .set(auth(who))
          .send({ content: `<p>writer ${i}</p>`, baseRevision: 0 })
      )
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409, 409, 409, 409], JSON.stringify(statuses));

    const note = await Note.findById(noteId).lean();
    assert.equal(note.revision, 1);
    const winner = results.find((r) => r.status === 200);
    assert.equal(note.content, winner.body.data.note.content);
    assert.equal(await NoteVersion.countDocuments({ note: noteId }), 1);
    assert.equal(
      await NoteActivity.countDocuments({ note: noteId, action: "content_changed" }),
      1
    );
  });
});

describe("atomicity of a change and its history", () => {
  test(REPLSET
    ? "replica set: if the activity record fails, the change is rolled back"
    : "standalone: the change is kept and the missing record is logged", async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Atomic", content: "<p>before</p>" });
    const noteId = created.body.data._id;

    const original = NoteActivity.insertMany;
    NoteActivity.insertMany = async () => {
      throw new Error("simulated activity failure");
    };
    let res;
    try {
      res = await api()
        .put(`/api/v1/notes/${noteId}`)
        .set(auth("owner"))
        .send({ content: "<p>after</p>", baseRevision: 0 });
    } finally {
      NoteActivity.insertMany = original;
    }

    const note = await Note.findById(noteId).lean();
    const versions = await NoteVersion.countDocuments({ note: noteId });
    const changes = await NoteActivity.countDocuments({ note: noteId, action: "content_changed" });
    assert.equal(changes, 0);

    if (REPLSET) {
      assert.equal(res.status, 500, `status ${res.status}`);
      assert.doesNotMatch(res.body.message, /simulated/);
      assert.equal(note.content, "<p>before</p>");
      assert.equal(note.revision || 0, 0);
      assert.equal(versions, 0);
    } else {
      assert.equal(res.status, 200);
      assert.equal(note.content, "<p>after</p>");
      assert.equal(versions, 1);
    }
  });

  test("note deletion removes shares, codes and history together", async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Gone" });
    const noteId = created.body.data._id;
    await api().post("/api/v1/shares").set(auth("owner")).send({ noteId, access: "public", permission: "view" });
    await api().put(`/api/v1/notes/${noteId}`).set(auth("owner")).send({ content: "<p>x</p>", baseRevision: 0 });
    const del = await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner"));
    assert.equal(del.status, 200);
    assert.equal(await Share.countDocuments({ note: noteId }), 0);
    assert.equal(await NoteActivity.countDocuments({ note: noteId }), 0);
    assert.equal(await NoteVersion.countDocuments({ note: noteId }), 0);
    const again = await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner"));
    assert.equal(again.status, 404);
    const bad = await api().delete(`/api/v1/notes/not-an-id`).set(auth("owner"));
    assert.equal(bad.status, 404);
  });

  test("another user can't delete or read someone else's note", async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Mine" });
    const noteId = created.body.data._id;
    assert.equal((await api().delete(`/api/v1/notes/${noteId}`).set(auth("ed1"))).status, 404);
    assert.equal((await api().get(`/api/v1/notes/${noteId}`).set(auth("ed1"))).status, 404);
    assert.equal((await api().put(`/api/v1/notes/${noteId}`).set(auth("ed1")).send({ title: "x" })).status, 404);
    assert.ok(await Note.findById(noteId));
  });
});

/* --------------------- Production readiness additions -------------------- */

const PASSWORD = "Password123!";

const registerAndLogin = async (email, firstName = "Test") => {
  await api()
    .post("/api/v1/auth/register")
    .send({ firstName, lastName: "User", email, password: PASSWORD });
  const login = await api().post("/api/v1/auth/login").send({ email, password: PASSWORD });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const cookie = login.headers["set-cookie"]
    .find((c) => c.startsWith("refreshToken="))
    .split(";")[0];
  return { token: login.body.accessToken, cookie, id: String(login.body.user._id) };
};

const setStatus = (email, status) =>
  User.collection.updateOne({ email }, { $set: { status } });

const newCookie = (res) =>
  (res.headers["set-cookie"] || [])
    .find((c) => c.startsWith("refreshToken=") && !c.startsWith("refreshToken=;"))
    ?.split(";")[0];

describe("authentication regressions", () => {
  test("wrong password -> 401, unknown email -> 401, duplicate register -> 409", async () => {
    await registerAndLogin("auth-basic@example.com");
    const wrong = await api()
      .post("/api/v1/auth/login")
      .send({ email: "auth-basic@example.com", password: "nope-nope-1" });
    assert.equal(wrong.status, 401);
    const unknown = await api()
      .post("/api/v1/auth/login")
      .send({ email: "nobody@example.com", password: PASSWORD });
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.message, unknown.body.message);
    const dup = await api()
      .post("/api/v1/auth/register")
      .send({ firstName: "A", lastName: "B", email: "auth-basic@example.com", password: PASSWORD });
    assert.equal(dup.status, 409);
  });
});

describe("account status enforcement", () => {
  for (const status of ["blocked", "inactive"]) {
    test(`${status}: can't log in, refresh, or use an existing token`, async () => {
      const email = `${status}@example.com`;
      const { token, cookie } = await registerAndLogin(email);
      assert.equal((await api().get("/api/v1/notes").set("Authorization", `Bearer ${token}`)).status, 200);

      await setStatus(email, status);

      // Wrong password still looks like any wrong password
      const wrong = await api().post("/api/v1/auth/login").send({ email, password: "wrong-pass-1" });
      assert.equal(wrong.status, 401);
      const login = await api().post("/api/v1/auth/login").send({ email, password: PASSWORD });
      assert.equal(login.status, 403);
      assert.match(login.body.message, /disabled/);
      assert.ok(!newCookie(login));

      const used = await api().get("/api/v1/notes").set("Authorization", `Bearer ${token}`);
      assert.equal(used.status, 401);

      const refreshed = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
      assert.equal(refreshed.status, 401);

      // The session was revoked, not just refused: reactivating the
      // account doesn't bring the old session back
      await setStatus(email, "active");
      const again = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
      assert.equal(again.status, 401);
      assert.equal((await api().get("/api/v1/notes").set("Authorization", `Bearer ${token}`)).status, 200);
    });
  }

  test("a blocked recipient is treated as anonymous on a private share", async () => {
    const { token, id } = await registerAndLogin("blocked-recipient@example.com");
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "For B" });
    const share = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId: created.body.data._id, access: "restricted", permission: "edit", recipients: [{ userId: id }] });
    const link = share.body.data.token;
    const ok = await api().get(`/api/v1/shares/public/${link}`).set("Authorization", `Bearer ${token}`);
    assert.equal(ok.body.data.role, "editor");

    await setStatus("blocked-recipient@example.com", "blocked");
    const view = await api().get(`/api/v1/shares/public/${link}`).set("Authorization", `Bearer ${token}`);
    assert.equal(view.status, 403);
    assert.equal(view.body.requiresVerification, true);
    const edit = await api()
      .patch(`/api/v1/shares/public/${link}/note`)
      .set("Authorization", `Bearer ${token}`)
      .send({ title: "x" });
    assert.equal(edit.status, 401);
  });
});

describe("request body size", () => {
  let noteId;
  before(async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Big" });
    noteId = created.body.data._id;
  });

  test("a maximum-length note with non-Latin text is accepted", async () => {
    // 100,000 characters in total, ~300 KB of JSON (over the 100 KB default)
    const content = `<p>${"日".repeat(100_000 - 7)}</p>`;
    assert.equal(content.length, 100_000);
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ content, baseRevision: 0 });
    assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 200));
    assert.equal(res.body.data.content.length, 100_000);
  });

  test("one character over the limit -> 400 with a clear message", async () => {
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .send({ content: `<p>${"a".repeat(100_000 - 6)}</p>`, baseRevision: 1 });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /too long/);
  });

  test("oversized note bodies -> 413 before parsing", async () => {
    const res = await api()
      .put(`/api/v1/notes/${noteId}`)
      .set(auth("owner"))
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ content: "x".repeat(700 * 1024) }));
    assert.equal(res.status, 413);
    assert.equal(res.body.code, "PAYLOAD_TOO_LARGE");
    assert.match(res.body.message, /too large/);
  });

  test("other routes keep the 100 KB limit", async () => {
    const res = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ noteId, padding: "x".repeat(150 * 1024) }));
    assert.equal(res.status, 413);
  });
});

describe("cross-tab refresh coordination", () => {
  test("simultaneous refreshes with the same cookie both succeed; one rotation", async () => {
    const { cookie } = await registerAndLogin("tabs@example.com");
    const [a, b] = await Promise.all([
      api().post("/api/v1/auth/refresh").set("Cookie", cookie),
      api().post("/api/v1/auth/refresh").set("Cookie", cookie),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.ok(a.body.accessToken && b.body.accessToken);
    const rotated = [newCookie(a), newCookie(b)].filter(Boolean);
    assert.equal(rotated.length, 1, "exactly one response rotates the cookie");

    // The rotated cookie keeps working
    const next = await api().post("/api/v1/auth/refresh").set("Cookie", rotated[0]);
    assert.equal(next.status, 200);
  });

  test("a just-rotated token works within the grace period, without rotating", async () => {
    const { cookie } = await registerAndLogin("grace@example.com");
    const first = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    const current = newCookie(first);
    const late = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    assert.equal(late.status, 200);
    assert.equal(newCookie(late), undefined);
    assert.equal((await api().post("/api/v1/auth/refresh").set("Cookie", current)).status, 200);
  });

  test("replaying a rotated token after the grace period revokes the session", async () => {
    const { cookie } = await registerAndLogin("replay@example.com");
    const first = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    const current = newCookie(first);
    const UserSession = req("src/models/UserSession.js");
    await UserSession.collection.updateMany(
      {},
      { $set: { rotatedAt: new Date(Date.now() - 60_000) } },
    );
    const replay = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    assert.equal(replay.status, 401);
    // The thief's replay ended the session for the current token as well
    const legit = await api().post("/api/v1/auth/refresh").set("Cookie", current);
    assert.equal(legit.status, 401);
  });

  test("logout works with a just-rotated token", async () => {
    const { cookie } = await registerAndLogin("logout-tabs@example.com");
    const first = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    const current = newCookie(first);
    await api().post("/api/v1/auth/logout").set("Cookie", cookie).expect(200);
    assert.equal((await api().post("/api/v1/auth/refresh").set("Cookie", current)).status, 401);
  });
});

describe("note deletion audit record", () => {
  test("a minimal record is kept; content and history are not", async () => {
    const NoteDeletionLog = req("src/models/NoteDeletionLog.js");
    const created = await api()
      .post("/api/v1/notes")
      .set(auth("owner"))
      .send({ title: "Secret plans", content: "<p>very private</p>" });
    const noteId = created.body.data._id;
    await api().put(`/api/v1/notes/${noteId}`).set(auth("owner")).send({ content: "<p>v2</p>", baseRevision: 0 });
    await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner")).expect(200);

    const logs = await NoteDeletionLog.find({ note: noteId }).lean();
    assert.equal(logs.length, 1);
    const log = logs[0];
    assert.deepEqual(Object.keys(log).sort(), ["_id", "action", "deletedAt", "deletedBy", "note", "owner"]);
    assert.equal(log.action, "note_deleted");
    assert.equal(String(log.owner), users.owner.id);
    assert.equal(String(log.deletedBy), users.owner.id);
    assert.ok(!JSON.stringify(log).includes("Secret") && !JSON.stringify(log).includes("private"));
    assert.equal(await NoteActivity.countDocuments({ note: noteId }), 0);
    assert.equal(await NoteVersion.countDocuments({ note: noteId }), 0);

    await assert.rejects(NoteDeletionLog.updateOne({ _id: log._id }, { owner: users.ed1.id }), /cannot be changed/);
    await assert.rejects(NoteDeletionLog.deleteMany({}), /cannot be changed/);

    const indexes = await NoteDeletionLog.collection.indexes();
    const ttl = indexes.find((i) => i.key.deletedAt === 1);
    assert.equal(ttl.expireAfterSeconds, 365 * 24 * 60 * 60);
  });

  test("a failed delete (wrong owner) leaves no record", async () => {
    const NoteDeletionLog = req("src/models/NoteDeletionLog.js");
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Keep" });
    const noteId = created.body.data._id;
    assert.equal((await api().delete(`/api/v1/notes/${noteId}`).set(auth("ed1"))).status, 404);
    assert.equal(await NoteDeletionLog.countDocuments({ note: noteId }), 0);
  });
});

/* Keep these last: they use up the per-IP limits for this process. */

describe("verification codes: no enumeration, per-IP limits", () => {
  let link;
  before(async () => {
    const created = await api().post("/api/v1/notes").set(auth("owner")).send({ title: "Codes" });
    const share = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId: created.body.data._id, access: "restricted", permission: "view", recipients: ["member@example.com"] });
    link = share.body.data.token;
  });

  test("members and non-members get the same answer, also when throttled", async () => {
    sentEmails.length = 0;
    const member = await api().post(`/api/v1/shares/public/${link}/request-code`).send({ email: "member@example.com" });
    const stranger = await api().post(`/api/v1/shares/public/${link}/request-code`).send({ email: "stranger@example.com" });
    assert.equal(member.status, 200);
    assert.equal(stranger.status, 200);
    assert.equal(member.body.message, stranger.body.message);
    await waitForEmail(1);

    // Within the resend window: same 200, no second email
    const again = await api().post(`/api/v1/shares/public/${link}/request-code`).send({ email: "member@example.com" });
    assert.equal(again.status, 200);
    assert.equal(again.body.message, member.body.message);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(sentEmails.length, 1);
  });

  test("too many requests from one IP -> 429, whatever the email", async () => {
    let limited = null;
    for (let i = 0; i < 12 && !limited; i += 1) {
      const res = await api()
        .post(`/api/v1/shares/public/${link}/request-code`)
        .send({ email: i % 2 ? "member@example.com" : `someone${i}@example.com` });
      if (res.status === 429) limited = res;
      else assert.equal(res.status, 200);
    }
    assert.ok(limited, "the per-IP limit applied");
    assert.match(limited.body.message, /Too many code requests/);
    const member = await api().post(`/api/v1/shares/public/${link}/request-code`).send({ email: "member@example.com" });
    const stranger = await api().post(`/api/v1/shares/public/${link}/request-code`).send({ email: "x@example.com" });
    assert.equal(member.status, 429);
    assert.deepEqual(member.body, stranger.body);
  });
});
