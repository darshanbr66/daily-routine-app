require("dotenv").config();

const dns = require("dns");

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const app = require("./app");
const connectDB = require("./config/db");

connectDB().then(() => {
    // Split & Settle background workers: each is off unless its own flag is
    // set AND its prerequisites pass (see docs/split-settle/split-settle-deployment.md).
    require("./services/split/workers").startAll().catch((error) => {
        console.error("[split] worker start failed:", error.message);
    });
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
});