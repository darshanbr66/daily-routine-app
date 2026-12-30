import assert from "node:assert/strict";
import { test } from "node:test";

import { changeListParams, readListParams, toQuery } from "./listParams.js";

const defaults = { search: "", role: "all" };
const params = (text) => new URLSearchParams(text);

test("reads the address, with defaults for what is missing or wrong", () => {
  assert.deepEqual(readListParams(params("role=admin&page=3&x=1"), defaults), { search: "", role: "admin", page: 3 });
  for (const page of ["0", "-1", "x", "1.5"]) {
    assert.equal(readListParams(params(`page=${page}`), defaults).page, 1);
  }
});

test("a new filter starts at page 1 and keeps the rest", () => {
  assert.equal(changeListParams(params("role=admin&page=3&tab=Notes"), defaults, { search: "a b" }).toString(), "role=admin&tab=Notes&search=a+b");
});

test("defaults are left out of the address", () => {
  assert.equal(changeListParams(params("role=admin&page=2"), defaults, { role: "all" }).toString(), "");
  assert.equal(changeListParams(params("role=admin&page=2"), defaults, { page: 1 }).toString(), "role=admin");
});

test("asks the API only for real filters", () => {
  assert.deepEqual(toQuery({ search: "", role: "all", status: "blocked", page: 2, from: null }), { status: "blocked", page: 2 });
});
