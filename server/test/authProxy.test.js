/**
 * Authentication through the production proxy chain:
 *
 *   browser -> Vercel rewrite (/api/*) -> nginx on the VPS -> Express
 *
 * Both hops are simulated with small HTTP proxies that behave like the
 * real ones for what matters here:
 *  - "Vercel" overwrites X-Forwarded-For with the visitor's IP (Vercel
 *    docs: it does not forward client-supplied values) and passes
 *    Cookie / Set-Cookie through;
 *  - "nginx" appends the address it was reached from
 *    ($proxy_add_x_forwarded_for) and sets X-Forwarded-Proto.
 *
 * NODE_ENV=production so the cookie gets its production attributes.
 * Real browser cookie policy (Safari ITP, third-party blocking) cannot be
 * tested here; see docs/10_Deployment.md for the production checks.
 */
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { assertLocalDatabase } = require("./helpers/isolation");

// After isolation (which sets NODE_ENV=test): production cookie attributes,
// and the two-hop proxy chain (Vercel + nginx) trusted.
process.env.NODE_ENV = "production";
process.env.TRUST_PROXY = "2";
delete process.env.COOKIE_SAMESITE;

require("../src/config/mail").sendEmail = async () => {};

const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const VERCEL_EGRESS_IP = "76.76.21.21";
const CLIENT_A = "198.51.100.10";
const CLIENT_B = "198.51.100.20";
const EMAIL = "proxy-user@example.com";
const PASSWORD = "Password123!";

let mongod;
let app;
let backend;
let nginx;
let vercel;

/** Minimal streaming reverse proxy; `rewriteHeaders` adjusts the forwarded request headers. */
const createProxy = (targetPort, rewriteHeaders) =>
  http.createServer((clientReq, clientRes) => {
    const headers = rewriteHeaders({ ...clientReq.headers });
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: targetPort,
        method: clientReq.method,
        path: clientReq.url,
        headers,
      },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode, upstreamRes.headers);
        upstreamRes.pipe(clientRes);
      }
    );
    upstream.on("error", () => {
      clientRes.writeHead(502);
      clientRes.end();
    });
    clientReq.pipe(upstream);
  });

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const close = (server) => new Promise((resolve) => (server ? server.close(resolve) : resolve()));

/** Requests as the browser makes them after the change: same origin, through Vercel. */
const viaVercel = () => request(`http://127.0.0.1:${vercel.address().port}`);

const refreshCookie = (res) =>
  (res.headers["set-cookie"] || []).find((c) => c.startsWith("refreshToken="));

const cookiePair = (setCookie) => setCookie.split(";")[0];

const login = async (clientIp = CLIENT_A) => {
  const res = await viaVercel()
    .post("/api/v1/auth/login")
    .set("x-test-client-ip", clientIp)
    .send({ email: EMAIL, password: PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res;
};

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);

  app = require("../src/app.js");

  backend = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => backend.once("listening", resolve));

  nginx = createProxy(backend.address().port, (headers) => {
    // $proxy_add_x_forwarded_for: append the peer nginx sees (Vercel's egress)
    headers["x-forwarded-for"] = headers["x-forwarded-for"]
      ? `${headers["x-forwarded-for"]}, ${VERCEL_EGRESS_IP}`
      : VERCEL_EGRESS_IP;
    headers["x-forwarded-proto"] = "https";
    return headers;
  });
  await listen(nginx);

  vercel = createProxy(nginx.address().port, (headers) => {
    // Vercel overwrites X-Forwarded-For with the visitor's IP
    const visitor = headers["x-test-client-ip"] || CLIENT_A;
    delete headers["x-test-client-ip"];
    headers["x-forwarded-for"] = visitor;
    headers["x-real-ip"] = visitor;
    headers["x-forwarded-host"] = "dbr-workspace.vercel.app";
    headers["x-forwarded-proto"] = "https";
    return headers;
  });
  await listen(vercel);

  const reg = await viaVercel()
    .post("/api/v1/auth/register")
    .send({ firstName: "Proxy", lastName: "User", email: EMAIL, password: PASSWORD });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
});

after(async () => {
  await close(vercel);
  await close(nginx);
  await close(backend);
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("refresh cookie through the Vercel -> nginx -> Express chain", () => {
  test("login sets a first-party, HttpOnly, Secure cookie with no Domain", async () => {
    const res = await login();
    const cookie = refreshCookie(res);
    assert.ok(cookie, "Set-Cookie reaches the browser through both proxies");
    assert.match(cookie, /;\s*HttpOnly/i);
    assert.match(cookie, /;\s*Secure/i);
    assert.match(cookie, /;\s*SameSite=None/i);
    assert.match(cookie, /;\s*Path=\/(;|$)/i);
    assert.doesNotMatch(cookie, /;\s*Domain=/i, "host-only: belongs to the Vercel host");
    assert.match(cookie, /;\s*Max-Age=2592000/i);
    // The refresh token never appears in the JSON body (only the access token)
    assert.ok(res.body.accessToken);
    assert.equal(JSON.stringify(res.body).includes(cookiePair(cookie).split("=")[1]), false);
  });

  test("page reload: refresh with the cookie, then /auth/me", async () => {
    const cookie = cookiePair(refreshCookie(await login()));
    const refreshed = await viaVercel()
      .post("/api/v1/auth/refresh")
      .set("Origin", "https://dbr-workspace.vercel.app")
      .set("Cookie", cookie);
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.ok(refreshed.body.accessToken);
    assert.notEqual(cookiePair(refreshCookie(refreshed)), cookie, "rotated");

    const me = await viaVercel()
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, EMAIL);
  });

  test("either Vercel domain works: Origin is not checked for same-origin calls", async () => {
    const cookie = cookiePair(refreshCookie(await login()));
    const res = await viaVercel()
      .post("/api/v1/auth/refresh")
      .set("Origin", "https://daily-routine-app-zeta.vercel.app")
      .set("Cookie", cookie);
    assert.equal(res.status, 200);
  });

  test("no cookie (what a blocked third-party cookie looks like): 401", async () => {
    const res = await viaVercel().post("/api/v1/auth/refresh");
    assert.equal(res.status, 401);
    assert.equal(res.body.message, "No refresh session.");
  });

  test("expired access token: 401 on /auth/me, then refresh recovers", async () => {
    const loginRes = await login();
    const expired = jwt.sign(
      { id: loginRes.body.user._id || loginRes.body.user.id, email: EMAIL, role: "user" },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: -10 }
    );
    const denied = await viaVercel().get("/api/v1/auth/me").set("Authorization", `Bearer ${expired}`);
    assert.equal(denied.status, 401);

    const refreshed = await viaVercel()
      .post("/api/v1/auth/refresh")
      .set("Cookie", cookiePair(refreshCookie(loginRes)));
    assert.equal(refreshed.status, 200);
    const me = await viaVercel()
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    assert.equal(me.status, 200);
  });

  test("expired refresh token: 401 and the cookie is cleared", async () => {
    const loginRes = await login();
    const userId = loginRes.body.user._id || loginRes.body.user.id;
    const stale = jwt.sign({ id: userId }, process.env.JWT_REFRESH_SECRET, { expiresIn: -10 });
    const res = await viaVercel().post("/api/v1/auth/refresh").set("Cookie", `refreshToken=${stale}`);
    assert.equal(res.status, 401);
    assert.match(refreshCookie(res), /^refreshToken=;/);
    assert.match(refreshCookie(res), /Expires=Thu, 01 Jan 1970/);
  });

  test("logout and logout-all revoke: later refreshes get 401", async () => {
    const a = await login();
    const b = await login();
    const out = await viaVercel()
      .post("/api/v1/auth/logout")
      .set("Cookie", cookiePair(refreshCookie(a)));
    assert.equal(out.status, 200);
    assert.match(refreshCookie(out), /^refreshToken=;/);
    assert.equal(
      (await viaVercel().post("/api/v1/auth/refresh").set("Cookie", cookiePair(refreshCookie(a)))).status,
      401
    );

    const all = await viaVercel()
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${b.body.accessToken}`)
      .set("Cookie", cookiePair(refreshCookie(b)));
    assert.equal(all.status, 200);
    assert.equal(
      (await viaVercel().post("/api/v1/auth/refresh").set("Cookie", cookiePair(refreshCookie(b)))).status,
      401
    );
  });

  test("two tabs refreshing at once through the proxy: both succeed, one rotation", async () => {
    const cookie = cookiePair(refreshCookie(await login()));
    const [r1, r2] = await Promise.all([
      viaVercel().post("/api/v1/auth/refresh").set("Cookie", cookie),
      viaVercel().post("/api/v1/auth/refresh").set("Cookie", cookie),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const rotated = [r1, r2].map(refreshCookie).filter((c) => c && !c.startsWith("refreshToken=;"));
    assert.equal(rotated.length, 1, "exactly one response sets the new cookie");
    const next = await viaVercel().post("/api/v1/auth/refresh").set("Cookie", cookiePair(rotated[0]));
    assert.equal(next.status, 200);
  });
});

describe("client IP for rate limits behind Vercel + nginx", () => {
  const forgot = (clientIp, extraHeaders = {}) =>
    viaVercel()
      .post("/api/v1/auth/forgot-password")
      .set("x-test-client-ip", clientIp)
      .set(extraHeaders)
      .send({ email: `nobody-${Math.random()}@example.com` });

  test("TRUST_PROXY=2: each visitor has their own limit; spoofed X-Forwarded-For is ignored", async () => {
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await forgot(CLIENT_A)).status, 200);
    }
    assert.equal((await forgot(CLIENT_A)).status, 429);
    // A client-supplied header can't move A into a fresh bucket: Vercel overwrites it
    assert.equal((await forgot(CLIENT_A, { "X-Forwarded-For": "203.0.113.250" })).status, 429);
    // Another visitor is unaffected
    assert.equal((await forgot(CLIENT_B)).status, 200);
  });

  test("TRUST_PROXY=1 (one hop too few) would put every visitor behind Vercel's IP", async () => {
    const previous = app.get("trust proxy fn");
    app.set("trust proxy", 1);
    try {
      const C = "198.51.100.30";
      const D = "198.51.100.40";
      for (let i = 0; i < 5; i += 1) {
        await forgot(C);
      }
      // D never sent a request, yet shares C's (Vercel egress) bucket
      assert.equal((await forgot(D)).status, 429);
    } finally {
      app.set("trust proxy fn", previous);
    }
  });
});

describe("COOKIE_SAMESITE", () => {
  const loadAppWith = (value) => {
    if (value === undefined) delete process.env.COOKIE_SAMESITE;
    else process.env.COOKIE_SAMESITE = value;
    for (const file of ["controllers/auth.controller.js", "routes/auth.routes.js", "routes/index.js", "app.js"]) {
      delete require.cache[require.resolve(`../src/${file}`)];
    }
    return require("../src/app.js");
  };

  const sameSiteFor = async (value) => {
    const fresh = loadAppWith(value);
    const res = await request(fresh)
      .post("/api/v1/auth/login")
      .send({ email: EMAIL, password: PASSWORD });
    assert.equal(res.status, 200);
    return /SameSite=(\w+)/i.exec(refreshCookie(res))[1].toLowerCase();
  };

  after(() => loadAppWith(undefined));

  test("unset keeps the production default (None)", async () => {
    assert.equal(await sameSiteFor(undefined), "none");
  });

  test("lax and strict are honoured", async () => {
    assert.equal(await sameSiteFor("lax"), "lax");
    assert.equal(await sameSiteFor(" Strict "), "strict");
  });

  test("an invalid value falls back to the default", async () => {
    assert.equal(await sameSiteFor("relaxed"), "none");
  });
});
