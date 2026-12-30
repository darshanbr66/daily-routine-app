/**
 * Stands in for Resend's API: replaces fetch in this process, records what
 * would be sent and never uses the network. Any other address is refused.
 *
 *   fake.messages    accepted emails: the JSON body, plus key and headers
 *   fake.fail(...)   answer(s) for the next requests: { status, name,
 *                    message, retryAfter } or an Error to throw from fetch
 */
const KEY = "re_test_key";

const startFakeResend = () => {
  const original = globalThis.fetch;
  const fake = { messages: [], requests: 0, KEY };
  let failures = [];
  let always = null;
  const seen = new Map();

  const answer = (status, body, headers = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  const refuse = ({ status, name, message = "refused", retryAfter }) =>
    answer(status, { statusCode: status, name, message }, retryAfter ? { "retry-after": String(retryAfter) } : {});

  globalThis.fetch = async (url, options = {}) => {
    if (String(url) !== "https://api.resend.com/emails" || options.method !== "POST") {
      throw new Error(`Unexpected request in a test: ${options.method} ${url}`);
    }
    fake.requests += 1;
    const failure = failures.shift() ?? always;
    if (failure instanceof Error) throw failure;
    if (failure) return refuse(failure);

    const headers = new Headers(options.headers);
    if (!headers.get("user-agent")) return refuse({ status: 403, name: "1010" });
    if (headers.get("authorization") !== `Bearer ${KEY}`) {
      return refuse({ status: 401, name: "validation_error", message: "API key is invalid" });
    }
    const key = headers.get("idempotency-key");
    if (key && seen.has(key)) {
      const earlier = seen.get(key);
      return earlier.body === options.body
        ? answer(200, { id: earlier.id })
        : refuse({ status: 409, name: "invalid_idempotent_request" });
    }
    const id = `email-${fake.messages.length + 1}`;
    if (key) seen.set(key, { id, body: options.body });
    fake.messages.push({ ...JSON.parse(options.body), idempotencyKey: key });
    return answer(200, { id });
  };

  fake.fail = (...list) => { failures = list; };
  fake.failAlways = (failure) => { always = failure; };
  fake.reset = () => { failures = []; always = null; };
  fake.stop = () => { globalThis.fetch = original; };
  /** What fetch throws when the connection fails. */
  fake.networkError = (code, syscall) =>
    Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code, syscall }) });
  return fake;
};

module.exports = { startFakeResend, KEY };
