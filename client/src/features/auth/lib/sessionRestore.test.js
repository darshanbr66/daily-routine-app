import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { isAuthFailure, restoreSession } from "./sessionRestore.js";

const httpError = (status) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: {} },
  });

const networkError = () =>
  Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" });

const timeoutError = () =>
  Object.assign(new Error("timeout exceeded"), { code: "ECONNABORTED" });

const noSleep = async () => {};

/** refresh() that answers from a script, one entry per call */
const scripted = (...answers) => {
  const calls = { count: 0 };
  const fn = async () => {
    const answer = answers[Math.min(calls.count, answers.length - 1)];
    calls.count += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { fn, calls };
};

const okMe = async () => ({ user: { id: "u1", role: "user" } });

describe("isAuthFailure", () => {
  test("only a 401 response is an auth failure", () => {
    assert.equal(isAuthFailure(httpError(401)), true);
    for (const status of [400, 403, 404, 429, 500, 502, 503, 504]) {
      assert.equal(isAuthFailure(httpError(status)), false, String(status));
    }
    assert.equal(isAuthFailure(networkError()), false);
    assert.equal(isAuthFailure(timeoutError()), false);
    assert.equal(isAuthFailure(undefined), false);
  });
});

describe("restoreSession", () => {
  test("refresh + /auth/me succeed: authenticated", async () => {
    const refresh = scripted({ accessToken: "a1" });
    let tokenSeenByMe = null;
    const result = await restoreSession({
      refresh: refresh.fn,
      getCurrentUser: async (token) => {
        tokenSeenByMe = token;
        return okMe();
      },
      sleep: noSleep,
    });
    assert.deepEqual(result, {
      status: "authenticated",
      accessToken: "a1",
      user: { id: "u1", role: "user" },
    });
    assert.equal(tokenSeenByMe, "a1");
    assert.equal(refresh.calls.count, 1);
  });

  test("genuine 401 from refresh: unauthenticated, no retry", async () => {
    const refresh = scripted(httpError(401));
    const result = await restoreSession({
      refresh: refresh.fn,
      getCurrentUser: okMe,
      sleep: noSleep,
    });
    assert.deepEqual(result, { status: "unauthenticated" });
    assert.equal(refresh.calls.count, 1);
  });

  test("401 from /auth/me: unauthenticated", async () => {
    const result = await restoreSession({
      refresh: scripted({ accessToken: "a1" }).fn,
      getCurrentUser: async () => {
        throw httpError(401);
      },
      sleep: noSleep,
    });
    assert.equal(result.status, "unauthenticated");
  });

  for (const [name, make] of [
    ["network error", networkError],
    ["timeout", timeoutError],
    ["500", () => httpError(500)],
    ["502", () => httpError(502)],
    ["503", () => httpError(503)],
    ["504", () => httpError(504)],
    ["429", () => httpError(429)],
  ]) {
    test(`${name} every time: unavailable after bounded retries`, async () => {
      const refresh = scripted(make());
      const delays = [];
      const result = await restoreSession({
        refresh: refresh.fn,
        getCurrentUser: okMe,
        retryDelaysMs: [10, 20],
        sleep: async (ms) => {
          delays.push(ms);
        },
      });
      assert.equal(result.status, "unavailable");
      assert.ok(result.error);
      assert.equal(refresh.calls.count, 3, "1 try + 2 retries, then stop");
      assert.deepEqual(delays, [10, 20]);
    });
  }

  test("transient failure then success: recovers", async () => {
    const refresh = scripted(networkError(), httpError(503), { accessToken: "a2" });
    const result = await restoreSession({
      refresh: refresh.fn,
      getCurrentUser: okMe,
      sleep: noSleep,
    });
    assert.equal(result.status, "authenticated");
    assert.equal(result.accessToken, "a2");
    assert.equal(refresh.calls.count, 3);
  });

  test("transient failure then 401: unauthenticated (stops retrying)", async () => {
    const refresh = scripted(httpError(502), httpError(401), { accessToken: "never" });
    const result = await restoreSession({
      refresh: refresh.fn,
      getCurrentUser: okMe,
      sleep: noSleep,
    });
    assert.equal(result.status, "unauthenticated");
    assert.equal(refresh.calls.count, 2);
  });

  test("/auth/me 5xx after a good refresh: unavailable, not signed out", async () => {
    const result = await restoreSession({
      refresh: scripted({ accessToken: "a1" }).fn,
      getCurrentUser: async () => {
        throw httpError(500);
      },
      retryDelaysMs: [],
      sleep: noSleep,
    });
    assert.equal(result.status, "unavailable");
  });

  test("2xx without an access token is treated as transient", async () => {
    const result = await restoreSession({
      refresh: scripted({}).fn,
      getCurrentUser: okMe,
      retryDelaysMs: [],
      sleep: noSleep,
    });
    assert.equal(result.status, "unavailable");
  });

  test("cancelled before a retry: stops without calling refresh again", async () => {
    const refresh = scripted(networkError(), { accessToken: "a1" });
    let cancelled = false;
    const result = await restoreSession({
      refresh: refresh.fn,
      getCurrentUser: okMe,
      sleep: async () => {
        cancelled = true;
      },
      isCancelled: () => cancelled,
    });
    assert.equal(result.status, "cancelled");
    assert.equal(refresh.calls.count, 1);
  });

  test("never rejects", async () => {
    await assert.doesNotReject(
      restoreSession({
        refresh: async () => {
          throw new TypeError("boom");
        },
        getCurrentUser: okMe,
        retryDelaysMs: [],
        sleep: noSleep,
      })
    );
  });
});
