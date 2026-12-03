/**
 * A real SMTP server on 127.0.0.1 for tests: authenticates, records
 * every message it accepts, and never relays anything.
 *
 *   mode "starttls": plain connection upgraded with STARTTLS (like
 *                    Brevo or Resend on port 587)
 *   mode "tls":      TLS from the first byte (like Resend on port 465)
 *
 * It uses smtp-server's built-in self-signed certificate, so test files
 * using it set NODE_TLS_REJECT_UNAUTHORIZED=0 for their own process.
 */
const { SMTPServer } = require("smtp-server");

const startSmtpServer = async ({ mode = "starttls", user, pass }) => {
  const messages = [];

  const server = new SMTPServer({
    secure: mode === "tls",
    authMethods: ["PLAIN", "LOGIN"],
    // Credentials are only accepted over TLS, like real providers
    allowInsecureAuth: false,
    disableReverseLookup: true,
    logger: false,
    onAuth(auth, session, callback) {
      if (auth.username === user && auth.password === pass) {
        return callback(null, { user: auth.username });
      }
      const error = new Error("5.7.8 Authentication failed");
      error.responseCode = 535;
      return callback(error);
    },
    onData(stream, session, callback) {
      let raw = "";
      stream.on("data", (chunk) => {
        raw += chunk.toString("utf8");
      });
      stream.on("end", () => {
        messages.push({
          raw,
          secure: session.secure,
          user: session.user,
          from: session.envelope.mailFrom?.address,
          to: session.envelope.rcptTo.map((r) => r.address),
        });
        callback();
      });
    },
  });

  // Broken handshakes are expected in some tests; don't crash on them
  server.on("error", () => {});

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    port: server.server.address().port,
    messages,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

/** Decode a quoted-printable message body enough to read links. */
const decodeBody = (raw) =>
  raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16))
  );

module.exports = { startSmtpServer, decodeBody };
