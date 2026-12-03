/**
 * Integration suite on a single-node replica set (like MongoDB Atlas):
 * changes and their history are committed in one transaction.
 */
process.env.TEST_TOPOLOGY = "replset";
require("./helpers/isolation");
require("./collab.suite");
