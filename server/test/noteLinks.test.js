/**
 * Public note links on a standalone MongoDB (no transactions).
 */
process.env.TEST_TOPOLOGY = "standalone";
require("./helpers/isolation");
require("./noteLinks.suite");
