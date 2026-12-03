/**
 * Test isolation. Required first by every test entry file, before any
 * application module is loaded.
 *
 * - The tests only ever use a throwaway in-memory MongoDB they start
 *   themselves. MONGO_URI (which points at production Atlas in .env) is
 *   removed from the environment, .env is never loaded, and any database
 *   address other than this machine is refused.
 * - Secrets are fixed test values, never the real ones.
 * - Email is never sent (the suite replaces the mailer).
 */
const TOPOLOGY = process.env.TEST_TOPOLOGY === "replset" ? "replset" : "standalone";

delete process.env.MONGO_URI;

Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-access-secret",
  JWT_REFRESH_SECRET: "test-refresh-secret",
  ACCESS_TOKEN_EXPIRE: "1h",
  REFRESH_TOKEN_EXPIRE: "7d",
  CLIENT_URL: "http://localhost:5173",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "9",
  TRUST_PROXY: "",
});
delete process.env.RENDER;

const LOCAL_URI = /^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(,(127\.0\.0\.1|localhost|\[::1\])(:\d+)?)*\//;

/** Throws unless the URI is a local, non-SRV MongoDB address. */
const assertLocalDatabase = (uri) => {
  if (!LOCAL_URI.test(String(uri))) {
    throw new Error(
      `Refusing to run tests against a non-local database: ${String(uri).replace(/\/\/[^@]*@/, "//***@")}`
    );
  }
};

module.exports = { TOPOLOGY, assertLocalDatabase };
