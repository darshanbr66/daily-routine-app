const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const cookieParser = require("cookie-parser");
const morgan = require("morgan");

const apiRoutes = require("./routes");
const webhookRoutes = require("./routes/webhook.routes");
const { redactUrl } = require("./utils/redactUrl");

const app = express();

/**
 * Behind a reverse proxy (Render, nginx) the client's IP is in
 * X-Forwarded-For. TRUST_PROXY = number of proxy hops to trust; it
 * defaults to 1 on Render (which sets RENDER=true) and to none
 * elsewhere, so a direct client can't spoof its IP. Per-IP rate limits
 * depend on this being right.
 */
const trustProxy = process.env.TRUST_PROXY ?? (process.env.RENDER ? "1" : "");
if (trustProxy !== "" && trustProxy !== "false") {
  app.set(
    "trust proxy",
    /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy
  );
}

/**
 * Security Middleware
 */
app.use(helmet());

/**
 * CORS
 */
app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
  })
);

/**
 * Signed over their exact bytes, so before the body parsers
 */
app.use("/api/v1/webhooks", webhookRoutes);

/**
 * Body Parsers
 */
/**
 * Note content may be 100,000 characters (see utils/richText.js). As
 * JSON that is ~300 KB for non-Latin text and at most ~600 KB if every
 * character is escaped (\uXXXX), so only the note-writing routes accept
 * up to 640 KB. Everything else keeps the 100 KB default. Larger bodies
 * are refused with 413 before being parsed.
 */
const NOTE_BODY_LIMIT = "640kb";
const DEFAULT_BODY_LIMIT = "100kb";

const NOTE_WRITE_ROUTES = [
  ["POST", /^\/api\/v1\/notes\/?$/],
  ["PUT", /^\/api\/v1\/notes\/[^/]+\/?$/],
  ["PATCH", /^\/api\/v1\/shares\/public\/[^/]+\/note\/?$/],
];

const noteJson = express.json({ limit: NOTE_BODY_LIMIT });
const defaultJson = express.json({ limit: DEFAULT_BODY_LIMIT });

app.use((req, res, next) => {
  const isNoteWrite = NOTE_WRITE_ROUTES.some(
    ([method, pattern]) => req.method === method && pattern.test(req.path)
  );
  return (isNoteWrite ? noteJson : defaultJson)(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: DEFAULT_BODY_LIMIT }));

/**
 * Cookie Parser
 */
app.use(cookieParser());

/**
 * Compress Response
 */
app.use(compression());

/**
 * HTTP Request Logger. Same fields as morgan's "dev" format, but link
 * tokens in the URL are never written to the log (see redactUrl).
 */
morgan.token("safe-url", (req) => redactUrl(req.originalUrl || req.url));
app.use(
  morgan(":method :safe-url :status :response-time ms - :res[content-length]")
);

/**
 * Root Route
 */
app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "🚀 Daily Routine API is running...",
    version: "v1",
  });
});

/**
 * API Routes
 */
app.use("/api/v1", apiRoutes);

/**
 * 404 Route Handler
 */
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

/**
 * Global Error Handler
 */
app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      code: "PAYLOAD_TOO_LARGE",
      message:
        "This request is too large. A note can have up to 100,000 characters; split long notes into smaller ones.",
    });
  }

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "The request body is not valid JSON.",
    });
  }

  const status = err.status || 500;

  if (status >= 500) {
    console.error(err);
  }

  res.status(status).json({
    success: false,
    // Internal error details stay in the server log, unless the code that
    // threw wrote the message for the user (expose)
    message:
      status >= 500 && err.expose !== true
        ? "Something went wrong. Please try again."
        : err.message || "Request failed.",
  });
});

module.exports = app;