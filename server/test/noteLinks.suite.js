/**
 * Integration suite: public note links ("Anyone with the link") with
 * Viewer or Editor permission, run against the real Express app.
 *
 * Not a test file itself: noteLinks.test.js (standalone MongoDB) and
 * noteLinks.replset.test.js (replica set, transactions on) run it. Runs
 * in its own process, so its per-IP rate limits don't affect the
 * collaboration suite. The rate-limit tests run last.
 */
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { TOPOLOGY, assertLocalDatabase } = require("./helpers/isolation");

// Never send email (before services load)
require("../src/config/mail").sendEmail = async () => ({});

const { MongoMemoryServer, MongoMemoryReplSet } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

const REPLSET = TOPOLOGY === "replset";
const req = (p) => require(`../${p}`);

let mongod;
let app;
let User, Note, Share, NoteActivity, NoteVersion, NoteShareLink;
let generateAccessToken;

const users = {};
const auth = (u) => ({ Authorization: `Bearer ${users[u].token}` });
const api = () => request(app);

const SHARED_LINK_EDITOR = "Shared-link editor";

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
    name: `${firstName} ${lastName}`.trim(),
    token: generateAccessToken({ id: user._id, email, role: "user" }),
  };
};

const createNote = async (who = "owner", body = {}) => {
  const res = await api()
    .post("/api/v1/notes")
    .set(auth(who))
    .send({ title: "Link note", content: "<p>Start</p>", ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data._id;
};

const uploadOwnerFile = async (noteId, name = "a.txt", text = "abc") => {
  const res = await api()
    .post(`/api/v1/notes/${noteId}/attachments`)
    .set(auth("owner"))
    .attach("file", Buffer.from(text), { filename: name, contentType: "text/plain" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return String(res.body.data.attachments.at(-1).fileId);
};

const createLink = async (noteId, body = {}, who = "owner") =>
  api()
    .post(`/api/v1/shares/note/${noteId}/links`)
    .set(auth(who))
    .send(body);

const newLink = async (noteId, body = {}) => {
  const res = await createLink(noteId, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};

const pub = (token, rest = "") => `/api/v1/shares/public/${token}${rest}`;

const viewNote = (token) => api().get(pub(token));

const editNote = (token, body) => api().patch(pub(token, "/note")).send(body);

const ownerActivity = async (token) => {
  const res = await api().get(pub(token, "/activity?limit=50")).set(auth("owner"));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data.items;
};

const randomToken = () => crypto.randomBytes(32).toString("base64url");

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
  NoteShareLink = req("src/models/NoteShareLink.js");
  ({ generateAccessToken } = req("src/utils/jwt.js"));

  await Promise.all([
    NoteActivity.init(),
    NoteVersion.init(),
    Share.init(),
    NoteShareLink.init(),
    req("src/models/NoteDeletionLog.js").init(),
  ]);

  await makeUser("owner", "Darshan", "", "darshan@example.com");
  await makeUser("editor", "Suresha", "Raju", "suresha@example.com");
  await makeUser("stranger", "Otto", "Side", "otto@example.com");
});

after(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
});

/* ------------------------------------------------------------------ */

describe("public Viewer link", () => {
  let noteId;
  let link;
  let fileId;

  before(async () => {
    noteId = await createNote();
    fileId = await uploadOwnerFile(noteId);
    link = await newLink(noteId, { permission: "view" });
  });

  test("the token and URL are returned once, and only a hash is stored", async () => {
    assert.match(link.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(link.url, `http://localhost:5173/s/${link.token}`);
    assert.equal(link.permission, "view");
    assert.equal(link.status, "active");

    const stored = await NoteShareLink.findById(link._id).lean();
    assert.equal(
      stored.tokenHash,
      crypto.createHash("sha256").update(link.token).digest("hex")
    );
    assert.ok(!JSON.stringify(stored).includes(link.token), "token not stored");

    // The link is not the note id, and the URL doesn't contain it
    assert.ok(!link.url.includes(noteId));

    // Listing never returns the token again
    const list = await api().get(`/api/v1/shares/note/${noteId}/links`).set(auth("owner"));
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].token, undefined);
    assert.equal(list.body.data[0].url, undefined);
    assert.equal(list.body.data[0].hint, link.token.slice(-4));
    assert.ok(!JSON.stringify(list.body).includes(link.token));
  });

  test("the create response isn't cached", async () => {
    const other = await createNote();
    const res = await createLink(other, { permission: "view" });
    assert.equal(res.status, 201);
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("opens without any account, login or code", async () => {
    const res = await viewNote(link.token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.equal(d.role, "viewer");
    assert.equal(d.accessType, "link");
    assert.equal(d.permission, "view");
    assert.equal(d.canEdit, false);
    assert.equal(d.canManageAttachments, false);
    assert.equal(d.canViewActivity, false);
    assert.equal(d.anonymousEditor, false);
    assert.equal(d.note.content, "<p>Start</p>");
    assert.equal(d.note.attachments.length, 1);
  });

  test("exposes no user information or internal ids", async () => {
    const res = await viewNote(link.token);
    const body = JSON.stringify(res.body);
    assert.ok(!body.includes("darshan@example.com"));
    assert.ok(!body.includes(users.owner.id), "owner id");
    assert.ok(!body.includes(noteId), "note id");
    assert.ok(!body.includes(String(link._id)), "link id");
    assert.equal(res.body.data.note.lastEditedBy, null);
  });

  test("counts opens for the owner", async () => {
    const list = await api().get(`/api/v1/shares/note/${noteId}/links`).set(auth("owner"));
    assert.ok(list.body.data[0].opens >= 2);
    assert.ok(list.body.data[0].lastOpenedAt);
  });

  test("can download attachments", async () => {
    const file = await api().get(pub(link.token, `/attachments/${fileId}`));
    assert.equal(file.status, 200);
    assert.equal(file.text ?? file.body.toString(), "abc");
  });

  test("cannot modify the note, its attachments or its history", async () => {
    const edit = await editNote(link.token, { title: "Hacked", content: "<p>x</p>" });
    assert.equal(edit.status, 403);
    assert.match(edit.body.message, /view-only/);

    const up = await api()
      .post(pub(link.token, "/attachments"))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 403);

    const rep = await api()
      .put(pub(link.token, `/attachments/${fileId}`))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(rep.status, 403);

    const del = await api().delete(pub(link.token, `/attachments/${fileId}`));
    assert.equal(del.status, 403);

    for (const path of ["/activity", "/versions", "/versions/0"]) {
      const res = await api().get(pub(link.token, path));
      assert.equal(res.status, 403, path);
    }

    const note = await Note.findById(noteId).lean();
    assert.equal(note.title, "Link note");
    assert.equal(note.attachments.length, 1);
  });

  test("the email-code endpoints don't apply to links", async () => {
    const code = await api()
      .post(pub(link.token, "/request-code"))
      .send({ email: "a@example.com" });
    assert.equal(code.status, 400);
    const verify = await api()
      .post(pub(link.token, "/verify"))
      .send({ email: "a@example.com", code: "123456" });
    assert.equal(verify.status, 400);
  });
});

describe("public Editor link", () => {
  let noteId;
  let link;
  let fileId;

  before(async () => {
    noteId = await createNote();
    fileId = await uploadOwnerFile(noteId, "plan.txt", "v1");
    link = await newLink(noteId, { permission: "edit" });
  });

  test("opens as an anonymous editor without signing in", async () => {
    const res = await viewNote(link.token);
    assert.equal(res.status, 200);
    const d = res.body.data;
    assert.equal(d.role, "editor");
    assert.equal(d.canEdit, true);
    assert.equal(d.canManageAttachments, true);
    assert.equal(d.anonymousEditor, true);
    // No history for anonymous visitors: it names people and keeps past text
    assert.equal(d.canViewActivity, false);
    assert.equal(d.canRestoreVersions, false);
  });

  test("edits title and content; input is validated and sanitized", async () => {
    const res = await editNote(link.token, {
      title: "  Edited by link  ",
      content: '<p>Hello</p><script>alert(1)</script><img src=x onerror="alert(1)">',
      baseRevision: 0,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.note.title, "Edited by link");
    assert.ok(!res.body.data.note.content.includes("<script"));
    assert.ok(!res.body.data.note.content.includes("onerror"));
    assert.equal(res.body.data.note.revision, 1);

    const empty = await editNote(link.token, { title: "   " });
    assert.equal(empty.status, 400);

    const long = await editNote(link.token, { title: "x".repeat(151) });
    assert.equal(long.status, 400);

    const nothing = await editNote(link.token, {});
    assert.equal(nothing.status, 400);
  });

  test("can't change ownership, category, colour, pin or sharing", async () => {
    const res = await editNote(link.token, {
      content: "<p>Second</p>",
      user: users.stranger.id,
      owner: users.stranger.id,
      category: "work",
      color: "#000000",
      isPinned: true,
      permission: "edit",
      access: "public",
    });
    assert.equal(res.status, 200);
    const note = await Note.findById(noteId).lean();
    assert.equal(String(note.user), users.owner.id);
    assert.equal(note.category, "personal");
    assert.equal(note.color, "#FFFFFF");
    assert.equal(note.isPinned, false);

    // Owner-only link management needs the owner's account
    const list = await api().get(`/api/v1/shares/note/${noteId}/links`);
    assert.equal(list.status, 401);
    const patch = await api().patch(`/api/v1/shares/links/${link._id}`).send({ permission: "view" });
    assert.equal(patch.status, 401);
    const revoke = await api().delete(`/api/v1/shares/links/${link._id}`);
    assert.equal(revoke.status, 401);
    const share = await api().post("/api/v1/shares").send({ noteId, access: "public" });
    assert.equal(share.status, 401);

    // Restoring versions is owner-only
    const restore = await api().post(pub(link.token, "/versions/0/restore")).send({});
    assert.equal(restore.status, 403);
  });

  test("manages attachments (upload, replace, delete)", async () => {
    const up = await api()
      .post(pub(link.token, "/attachments"))
      .attach("file", Buffer.from("new"), { filename: "new.txt", contentType: "text/plain" });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const added = up.body.data.note.attachments.find((a) => a.filename === "new.txt");
    assert.ok(added);

    const rep = await api()
      .put(pub(link.token, `/attachments/${fileId}`))
      .attach("file", Buffer.from("v2"), { filename: "plan-v2.txt", contentType: "text/plain" });
    assert.equal(rep.status, 200, JSON.stringify(rep.body));

    const del = await api().delete(pub(link.token, `/attachments/${added.fileId}`));
    assert.equal(del.status, 200);

    const note = await Note.findById(noteId).lean();
    assert.deepEqual(note.attachments.map((a) => a.filename), ["plan-v2.txt"]);
    fileId = String(note.attachments[0].fileId);
  });

  test("edits are recorded as 'Shared-link editor', never as a person", async () => {
    const acts = await NoteActivity.find({ note: noteId, actorType: "shared_link" })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    const actions = acts.map((a) => a.action);
    assert.ok(actions.includes("title_changed"));
    assert.ok(actions.includes("content_changed"));
    assert.ok(actions.includes("attachment_uploaded"));
    assert.ok(actions.includes("attachment_replaced"));
    assert.ok(actions.includes("attachment_deleted"));

    for (const a of acts) {
      assert.equal(a.actor, null);
      assert.equal(a.actorName, SHARED_LINK_EDITOR);
      assert.equal(String(a.link), String(link._id));
      assert.equal(a.share, null);
      assert.ok(a.createdAt instanceof Date);
    }

    const content = acts.find((a) => a.action === "content_changed");
    assert.equal(content.fromRevision, 0);
    assert.equal(content.toRevision, 1);
    assert.ok(content.meta.charsAfter >= 0);

    const upload = acts.find((a) => a.action === "attachment_uploaded");
    assert.equal(upload.meta.revision, 2);

    // The note and its archived version say the same
    const note = await Note.findById(noteId).lean();
    assert.equal(note.lastEditedBy.user, null);
    assert.equal(note.lastEditedBy.name, SHARED_LINK_EDITOR);
    assert.equal(note.lastEditedBy.actorType, "shared_link");

    const v1 = await NoteVersion.findOne({ note: noteId, revision: 1 }).lean();
    assert.equal(v1.author, null);
    assert.equal(v1.authorName, SHARED_LINK_EDITOR);
    assert.equal(v1.authorType, "shared_link");

    // The owner's history shows the type, and never "You"
    const items = await ownerActivity(link.token);
    const shown = items.find((i) => i.action === "content_changed");
    assert.equal(shown.actor.name, SHARED_LINK_EDITOR);
    assert.equal(shown.actor.type, "shared_link");
    assert.equal(shown.actor.isYou, false);
  });

  test("a signed-in non-owner using the link is still anonymous", async () => {
    const res = await api()
      .patch(pub(link.token, "/note"))
      .set(auth("stranger"))
      .send({ content: "<p>From a signed-in stranger</p>" });
    assert.equal(res.status, 200);
    const last = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(last.actorType, "shared_link");
    assert.equal(last.actor, null);
    assert.equal(last.actorName, SHARED_LINK_EDITOR);
    assert.ok(!JSON.stringify(last).includes("Otto"));

    // ...and gets no history either
    const acts = await api().get(pub(link.token, "/activity")).set(auth("stranger"));
    assert.equal(acts.status, 403);
  });

  test("the owner using their own link is recorded as themselves", async () => {
    const res = await api()
      .patch(pub(link.token, "/note"))
      .set(auth("owner"))
      .send({ content: "<p>Owner via link</p>" });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.role, "owner");
    const last = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(last.actorType, "user");
    assert.equal(String(last.actor), users.owner.id);
    assert.equal(last.actorName, "Darshan");
  });

  test("an expired login token gets 401 (so the app refreshes), not anonymous edits", async () => {
    const res = await api()
      .patch(pub(link.token, "/note"))
      .set({ Authorization: "Bearer not-a-valid-token" })
      .send({ content: "<p>stale</p>" });
    assert.equal(res.status, 401);
  });

  test("stale revision -> 409 with the latest text; parallel saves: one wins", async () => {
    const current = (await viewNote(link.token)).body.data.note.revision;

    const stale = await editNote(link.token, { content: "<p>old</p>", baseRevision: current - 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "NOTE_CONFLICT");
    assert.equal(stale.body.latest.revision, current);

    const results = await Promise.all(
      ["<p>A</p>", "<p>B</p>", "<p>C</p>"].map((content) =>
        editNote(link.token, { content, baseRevision: current })
      )
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409, 409]);

    const note = await Note.findById(noteId).lean();
    assert.equal(note.revision, current + 1);
    const winner = results.find((r) => r.status === 200);
    assert.equal(note.content, winner.body.data.note.content);
  });
});

describe("link management", () => {
  let noteId;
  let link;
  let fileId;

  before(async () => {
    noteId = await createNote();
    fileId = await uploadOwnerFile(noteId);
    link = await newLink(noteId, { permission: "view" });
  });

  test("input is validated", async () => {
    const other = await createNote();
    assert.equal((await createLink(other, { permission: "admin" })).status, 400);
    assert.equal((await createLink(other, { includeAttachments: "yes" })).status, 400);
    assert.equal(
      (await createLink(other, { expiresAt: new Date(Date.now() - 1000).toISOString() })).status,
      400
    );
    assert.equal((await createLink(other, { expiresAt: "soon" })).status, 400);
    assert.equal((await createLink("not-an-id", {})).status, 404);
    assert.equal(await NoteShareLink.countDocuments({ note: other }), 0);

    const nothing = await api().patch(`/api/v1/shares/links/${link._id}`).set(auth("owner")).send({});
    assert.equal(nothing.status, 400);
  });

  test("changing permission takes effect on the next request", async () => {
    const before = await editNote(link.token, { content: "<p>no</p>" });
    assert.equal(before.status, 403);

    const up = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "edit" });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.data.permission, "edit");
    assert.equal(up.body.data.token, undefined);

    const now = await editNote(link.token, { content: "<p>yes</p>" });
    assert.equal(now.status, 200);

    const down = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "view" });
    assert.equal(down.status, 200);

    const after = await editNote(link.token, { content: "<p>no again</p>" });
    assert.equal(after.status, 403);
    assert.equal((await viewNote(link.token)).body.data.role, "viewer");

    const acts = await NoteActivity.find({ note: noteId, action: "link_permission_changed" })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    assert.deepEqual(acts.map((a) => [a.from, a.to]), [["view", "edit"], ["edit", "view"]]);
    assert.ok(acts.every((a) => String(a.actor) === users.owner.id));
  });

  test("attachments can be withheld from a link (no separate bypass)", async () => {
    await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "edit", includeAttachments: false });

    const view = await viewNote(link.token);
    assert.deepEqual(view.body.data.note.attachments, []);
    assert.equal(view.body.data.canManageAttachments, false);

    const file = await api().get(pub(link.token, `/attachments/${fileId}`));
    assert.equal(file.status, 404);

    const up = await api()
      .post(pub(link.token, "/attachments"))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 403);

    const del = await api().delete(pub(link.token, `/attachments/${fileId}`));
    assert.equal(del.status, 403);

    await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "view", includeAttachments: true });
    const again = await api().get(pub(link.token, `/attachments/${fileId}`));
    assert.equal(again.status, 200);
  });

  test("expired links are refused everywhere; extending the expiry reactivates", async () => {
    const res = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "edit", expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "active");

    // Time passes
    await NoteShareLink.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(String(link._id)) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const view = await viewNote(link.token);
    assert.equal(view.status, 410);
    assert.match(view.body.message, /expired/);
    assert.equal((await editNote(link.token, { content: "<p>late</p>" })).status, 410);
    assert.equal((await api().get(pub(link.token, `/attachments/${fileId}`))).status, 410);
    const up = await api()
      .post(pub(link.token, "/attachments"))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 410);

    const list = await api().get(`/api/v1/shares/note/${noteId}/links`).set(auth("owner"));
    assert.equal(list.body.data[0].status, "expired");
    assert.equal(list.body.data[0].isExpired, true);

    const extend = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ expiresAt: null });
    assert.equal(extend.status, 200);
    assert.equal(extend.body.data.status, "active");
    assert.equal((await viewNote(link.token)).status, 200);
  });

  test("revoking works immediately, including attachments", async () => {
    // A download works right before...
    assert.equal((await api().get(pub(link.token, `/attachments/${fileId}`))).status, 200);

    const res = await api().delete(`/api/v1/shares/links/${link._id}`).set(auth("owner"));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "revoked");

    // ...and not right after
    assert.equal((await api().get(pub(link.token, `/attachments/${fileId}`))).status, 410);
    const view = await viewNote(link.token);
    assert.equal(view.status, 410);
    assert.match(view.body.message, /turned this link off/);
    assert.equal((await editNote(link.token, { content: "<p>x</p>" })).status, 410);

    // Can't be revived or changed
    const again = await api().delete(`/api/v1/shares/links/${link._id}`).set(auth("owner"));
    assert.equal(again.status, 404);
    const patch = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("owner"))
      .send({ permission: "edit" });
    assert.equal(patch.status, 404);

    const acts = await NoteActivity.find({ note: noteId, action: "link_revoked" }).lean();
    assert.equal(acts.length, 1);
    assert.equal(String(acts[0].actor), users.owner.id);
  });

  test("creating a new link replaces (revokes) the active one", async () => {
    const first = await newLink(noteId, { permission: "edit" });
    const second = await newLink(noteId, { permission: "view" });
    assert.notEqual(first.token, second.token);

    assert.equal((await viewNote(first.token)).status, 410);
    assert.equal((await viewNote(second.token)).status, 200);
    assert.equal(await NoteShareLink.countDocuments({ note: noteId, status: "active" }), 1);

    const replaced = await NoteActivity.findOne({
      note: noteId,
      action: "link_revoked",
      link: first._id,
    }).lean();
    assert.equal(replaced.meta.replaced, true);
    link = second;
  });

  test("other users can't see or manage the owner's links", async () => {
    const list = await api().get(`/api/v1/shares/note/${noteId}/links`).set(auth("stranger"));
    assert.equal(list.status, 404);
    const create = await createLink(noteId, { permission: "edit" }, "stranger");
    assert.equal(create.status, 404);
    const patch = await api()
      .patch(`/api/v1/shares/links/${link._id}`)
      .set(auth("stranger"))
      .send({ permission: "edit" });
    assert.equal(patch.status, 404);
    const revoke = await api().delete(`/api/v1/shares/links/${link._id}`).set(auth("stranger"));
    assert.equal(revoke.status, 404);
    assert.equal((await viewNote(link.token)).body.data.permission, "view");
  });

  test("deleting the note kills its links", async () => {
    const del = await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner"));
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(await NoteShareLink.countDocuments({ note: noteId }), 0);
    assert.equal((await viewNote(link.token)).status, 404);
  });
});

describe("isolation from unrelated notes", () => {
  test("a link reaches only its own note and attachments", async () => {
    const noteA = await createNote("owner", { title: "A" });
    const noteB = await createNote("owner", { title: "B" });
    const fileB = await uploadOwnerFile(noteB, "b.txt", "secret B");
    const strangerNote = await createNote("stranger", { title: "Stranger" });
    const linkA = await newLink(noteA, { permission: "edit" });

    const file = await api().get(pub(linkA.token, `/attachments/${fileB}`));
    assert.equal(file.status, 404);
    const del = await api().delete(pub(linkA.token, `/attachments/${fileB}`));
    assert.equal(del.status, 404);
    const rep = await api()
      .put(pub(linkA.token, `/attachments/${fileB}`))
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(rep.status, 404);
    assert.equal((await Note.findById(noteB).lean()).attachments.length, 1);

    // The note-id routes still need the owner's account
    for (const id of [noteA, noteB, strangerNote]) {
      assert.equal((await api().get(`/api/v1/notes/${id}`)).status, 401);
    }

    const view = await viewNote(linkA.token);
    assert.equal(view.body.data.note.title, "A");
  });
});

describe("invalid tokens", () => {
  test("unknown, malformed and oversized tokens -> 404", async () => {
    for (const token of [randomToken(), "abc", "x".repeat(65), "%00", "a".repeat(43)]) {
      const res = await viewNote(encodeURIComponent(token));
      assert.equal(res.status, 404, token);
      assert.match(res.body.message, /invalid/);
    }
    assert.equal((await editNote(randomToken(), { content: "<p>x</p>" })).status, 404);
  });

  test("a link's hash can't be used as a token", async () => {
    const noteId = await createNote();
    const link = await newLink(noteId, { permission: "edit" });
    const stored = await NoteShareLink.findById(link._id).lean();
    assert.equal((await viewNote(stored.tokenHash)).status, 404);
    assert.equal((await viewNote(String(link._id))).status, 404);
    assert.equal((await viewNote(noteId)).status, 404);
  });

  test("tokens are unique and unpredictable", async () => {
    const tokens = new Set();
    for (let i = 0; i < 5; i += 1) {
      const noteId = await createNote();
      tokens.add((await newLink(noteId)).token);
    }
    assert.equal(tokens.size, 5);
    for (const t of tokens) assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  });
});

describe("existing people sharing keeps working alongside a public link", () => {
  test("registered editors still edit under their own name; legacy rules unchanged", async () => {
    const noteId = await createNote();
    const publicLink = await newLink(noteId, { permission: "edit" });

    const share = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({
        noteId,
        access: "restricted",
        permission: "edit",
        recipients: [{ userId: users.editor.id }, "guest@example.com"],
      });
    assert.equal(share.status, 200, JSON.stringify(share.body));
    const shareToken = share.body.data.token;
    assert.equal(shareToken.length, 32, "share links keep their format");

    const view = await api().get(pub(shareToken)).set(auth("editor"));
    assert.equal(view.body.data.role, "editor");
    assert.equal(view.body.data.accessType, "share");
    assert.equal(view.body.data.canViewActivity, true);

    const edit = await api()
      .patch(pub(shareToken, "/note"))
      .set(auth("editor"))
      .send({ content: "<p>By Suresha</p>" });
    assert.equal(edit.status, 200);

    const last = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(last.actorType, "user");
    assert.equal(String(last.actor), users.editor.id);
    assert.equal(last.actorName, "Suresha Raju");
    assert.equal(String(last.share), share.body.data._id);
    assert.equal(last.link, null);

    // Anonymous visitors still can't edit through the people link
    const anon = await api().patch(pub(shareToken, "/note")).send({ content: "<p>x</p>" });
    assert.equal(anon.status, 401);
    // ...and still can't make the people link public + Editor
    const refused = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "public", permission: "edit" });
    assert.equal(refused.status, 400);

    // Registered editor's history shows both kinds of actor, correctly labelled
    const acts = await api().get(pub(shareToken, "/activity?limit=50")).set(auth("editor"));
    assert.equal(acts.status, 200);
    const created = acts.body.data.items.find((i) => i.action === "link_created");
    assert.equal(created.actor.type, "user");

    // Revoking the public link leaves the people link alone
    await api().delete(`/api/v1/shares/links/${publicLink._id}`).set(auth("owner"));
    assert.equal((await viewNote(publicLink.token)).status, 410);
    assert.equal((await api().get(pub(shareToken)).set(auth("editor"))).status, 200);

    // Stopping people sharing leaves a public link alone
    const second = await newLink(noteId, { permission: "view" });
    await api().delete(`/api/v1/shares/${share.body.data._id}`).set(auth("owner"));
    assert.equal((await api().get(pub(shareToken)).set(auth("editor"))).status, 404);
    assert.equal((await viewNote(second.token)).status, 200);
  });

  test("records written before actor types existed read as accounts", async () => {
    const noteId = await createNote();
    await NoteActivity.collection.insertOne({
      note: new mongoose.Types.ObjectId(noteId),
      share: null,
      actor: new mongoose.Types.ObjectId(users.owner.id),
      actorName: "Darshan",
      action: "pin_changed",
      field: "isPinned",
      from: false,
      to: true,
      createdAt: new Date(),
    });
    const link = await newLink(noteId, { permission: "view" });
    const items = await ownerActivity(link.token);
    const legacy = items.find((i) => i.action === "pin_changed");
    assert.equal(legacy.actor.type, "user");
    assert.equal(legacy.actor.isYou, true);
  });

  test("a shared-link activity record without an account is valid; a user one isn't", async () => {
    const noteId = new mongoose.Types.ObjectId();
    await NoteActivity.create({
      note: noteId,
      actorType: "shared_link",
      actorName: SHARED_LINK_EDITOR,
      action: "title_changed",
    });
    await assert.rejects(
      NoteActivity.create({ note: noteId, actorName: "Nobody", action: "title_changed" }),
      /account is required/
    );
    await NoteActivity.deleteMany({ note: noteId });
  });
});

describe("logs", () => {
  test("tokens are redacted from logged URLs", () => {
    const { redactUrl } = req("src/utils/redactUrl.js");
    const token = randomToken();
    const out = redactUrl(`/api/v1/shares/public/${token}/attachments/abc?x=1`);
    assert.ok(!out.includes(token));
    assert.equal(out, "/api/v1/shares/public/[redacted]/attachments/abc?x=1");
    assert.equal(redactUrl("/api/v1/notes/123"), "/api/v1/notes/123");
  });
});

describe("device and request metadata of anonymous edits", () => {
  const ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

  let NoteLinkEditIp;
  let noteId;
  let link;
  let shareToken;

  before(async () => {
    NoteLinkEditIp = req("src/models/NoteLinkEditIp.js");
    await NoteLinkEditIp.init();
    noteId = await createNote();
    link = await newLink(noteId, { permission: "edit" });

    const share = await api()
      .post("/api/v1/shares")
      .set(auth("owner"))
      .send({ noteId, access: "restricted", permission: "edit", recipients: [{ userId: users.editor.id }] });
    assert.equal(share.status, 200);
    shareToken = share.body.data.token;
  });

  test("an anonymous edit records device details, the link and a server timestamp", async () => {
    const before = Date.now();
    const res = await api()
      .patch(pub(link.token, "/note"))
      .set("User-Agent", ANDROID)
      // Not trusted (TRUST_PROXY is off): must not become the recorded IP
      .set("X-Forwarded-For", "203.0.113.77")
      .send({ title: "Edited on a phone", content: "<p>phone</p>" });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const acts = await NoteActivity.find({ note: noteId, actorType: "shared_link" }).lean();
    assert.equal(acts.length, 2); // title + content
    for (const a of acts) {
      assert.equal(a.actor, null);
      assert.equal(a.actorName, SHARED_LINK_EDITOR);
      assert.equal(String(a.link), String(link._id));
      assert.ok(a.createdAt.getTime() >= before - 1000);
      assert.deepEqual(a.client, {
        deviceType: "mobile",
        os: "Android",
        osVersion: "14",
        browser: "Chrome",
        browserVersion: "131",
        location: null,
      });
      // The IP is never part of the audit record
      assert.ok(!JSON.stringify(a).match(/127\.0\.0\.1|::1|203\.0\.113/));
    }

    // The IP is kept apart, time-limited, linked to those records
    const ips = await NoteLinkEditIp.find({ note: noteId }).lean();
    assert.equal(ips.length, 1);
    assert.match(ips[0].ip, /^(127\.0\.0\.1|::1)$/);
    assert.notEqual(ips[0].ip, "203.0.113.77");
    assert.equal(String(ips[0].link), String(link._id));
    assert.deepEqual(ips[0].activities.map(String).sort(), acts.map((a) => String(a._id)).sort());
    const days = (ips[0].expiresAt - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30, `retention ${days} days`);

    const ttl = (await NoteLinkEditIp.collection.indexes()).find((i) => i.key.expiresAt === 1);
    assert.equal(ttl.expireAfterSeconds, 0);
  });

  test("attachment edits record the same metadata", async () => {
    const up = await api()
      .post(pub(link.token, "/attachments"))
      .set("User-Agent", WINDOWS)
      .attach("file", Buffer.from("x"), { filename: "x.txt", contentType: "text/plain" });
    assert.equal(up.status, 201);
    const a = await NoteActivity.findOne({ note: noteId, action: "attachment_uploaded" }).lean();
    assert.equal(a.client.deviceType, "desktop");
    assert.equal(a.client.os, "Windows");
    assert.equal(a.client.browser, "Edge");
    assert.equal(await NoteLinkEditIp.countDocuments({ note: noteId }), 2);
  });

  test("missing or malformed User-Agent -> fields unavailable, nothing invented", async () => {
    for (const ua of ["", "%%%garbage%%%"]) {
      const res = await api()
        .patch(pub(link.token, "/note"))
        .set("User-Agent", ua)
        .send({ content: `<p>ua ${ua.length}</p>` });
      assert.equal(res.status, 200);
      const a = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      assert.deepEqual(a.client, {
        deviceType: null,
        os: null,
        osVersion: null,
        browser: null,
        browserVersion: null,
        location: null,
      });
    }
  });

  test("registered and owner edits keep their identity and record no device or IP", async () => {
    const ipsBefore = await NoteLinkEditIp.countDocuments({ note: noteId });

    const byEditor = await api()
      .patch(pub(shareToken, "/note"))
      .set(auth("editor"))
      .set("User-Agent", ANDROID)
      .send({ content: "<p>by the registered editor</p>" });
    assert.equal(byEditor.status, 200);
    const editorAct = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(editorAct.actorType, "user");
    assert.equal(String(editorAct.actor), users.editor.id);
    assert.equal(editorAct.actorName, "Suresha Raju");
    assert.equal(editorAct.client, undefined);

    const byOwner = await api()
      .patch(pub(link.token, "/note"))
      .set(auth("owner"))
      .set("User-Agent", WINDOWS)
      .send({ content: "<p>by the owner via the link</p>" });
    assert.equal(byOwner.status, 200);
    const ownerAct = await NoteActivity.findOne({ note: noteId, action: "content_changed" })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    assert.equal(String(ownerAct.actor), users.owner.id);
    assert.equal(ownerAct.client, undefined);

    assert.equal(await NoteLinkEditIp.countDocuments({ note: noteId }), ipsBefore);
  });

  test("link visitors never see device details or IPs", async () => {
    const visitor = await api().get(pub(link.token)).set("User-Agent", ANDROID);
    assert.equal(visitor.status, 200);
    const body = JSON.stringify(visitor.body);
    for (const leak of ["deviceType", "Android", "client", "127.0.0.1", "::1"]) {
      assert.ok(!body.includes(leak), leak);
    }

    const edit = await api()
      .patch(pub(link.token, "/note"))
      .set("User-Agent", ANDROID)
      .send({ content: "<p>visitor again</p>" });
    assert.ok(!JSON.stringify(edit.body).includes("deviceType"));

    // History is closed to anonymous and signed-in non-owner visitors
    assert.equal((await api().get(pub(link.token, "/activity"))).status, 403);
    assert.equal((await api().get(pub(link.token, "/activity")).set(auth("stranger"))).status, 403);
  });

  test("the owner sees device details (never the IP); registered editors don't", async () => {
    const items = await ownerActivity(link.token);
    const anon = items.filter((i) => i.actor.type === "shared_link");
    assert.ok(anon.length >= 3);
    const phone = anon.find((i) => i.action === "title_changed");
    assert.deepEqual(phone.actor.client, {
      deviceType: "mobile",
      os: "Android",
      osVersion: "14",
      browser: "Chrome",
      browserVersion: "131",
      location: null,
    });
    const owned = items.filter((i) => i.actor.type === "user");
    assert.ok(owned.every((i) => i.actor.client === undefined));

    const ownerBody = JSON.stringify(items);
    assert.ok(!ownerBody.match(/"ip"|127\.0\.0\.1|::1/));

    const editorView = await api().get(pub(shareToken, "/activity?limit=50")).set(auth("editor"));
    assert.equal(editorView.status, 200);
    const editorBody = JSON.stringify(editorView.body);
    assert.ok(!editorBody.includes("deviceType"), "registered editors don't see device details");
    assert.ok(editorView.body.data.items.some((i) => i.actor.type === "shared_link"));
  });

  test("audit records stay append-only, device details included", async () => {
    const a = await NoteActivity.findOne({ note: noteId, actorType: "shared_link" });
    await assert.rejects(
      NoteActivity.updateOne({ _id: a._id }, { $set: { "client.os": "Fake" } }),
      /cannot be changed/
    );
    a.client.os = "Fake";
    await assert.rejects(a.save(), /cannot be changed/);
    await assert.rejects(NoteActivity.deleteMany({ actorType: "shared_link" }), /cannot be changed/);
    const again = await NoteActivity.findById(a._id).lean();
    assert.equal(again.client.os, "Android");
  });

  test("deleting the note removes its IP records with its history", async () => {
    const del = await api().delete(`/api/v1/notes/${noteId}`).set(auth("owner"));
    assert.equal(del.status, 200);
    assert.equal(await NoteLinkEditIp.countDocuments({ note: noteId }), 0);
    assert.equal(await NoteActivity.countDocuments({ note: noteId }), 0);
  });
});

/* ------------------- Rate limits (keep these last) ------------------- */

describe("brute-force protection", () => {
  test("repeated invalid tokens from one IP -> 429, then even valid ones wait", async () => {
    const noteId = await createNote();
    const link = await newLink(noteId, { permission: "view" });

    let limited = null;
    for (let i = 0; i < 40 && !limited; i += 1) {
      const res = await viewNote(randomToken());
      if (res.status === 429) limited = res;
      else assert.equal(res.status, 404);
    }
    assert.ok(limited, "the failed-lookup limit applied");
    assert.match(limited.body.message, /Too many invalid links/);
    assert.ok(limited.headers["ratelimit-policy"] || limited.headers.ratelimit);

    const valid = await viewNote(link.token);
    assert.equal(valid.status, 429);
  });
});
