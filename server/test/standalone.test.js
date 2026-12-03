/**
 * Integration suite on a standalone MongoDB (no transactions): changes
 * and their history are written in a safe order.
 */
process.env.TEST_TOPOLOGY = "standalone";
require("./helpers/isolation");
require("./collab.suite");
