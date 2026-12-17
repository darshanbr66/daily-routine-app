/**
 * Public note links on a single-node replica set (transactions on).
 */
process.env.TEST_TOPOLOGY = "replset";
require("./helpers/isolation");
require("./noteLinks.suite");
