/** Receipt resize math (integers only; the canvas part is browser-only). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MAX_SIDE, targetSize } from "./receiptImage.js";

test("small images keep their size; large ones shrink to ≤ MAX_SIDE keeping the ratio", () => {
  assert.deepEqual(targetSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(targetSize(4000, 3000), { width: MAX_SIDE, height: 1500 });
  assert.deepEqual(targetSize(3000, 4000), { width: 1500, height: MAX_SIDE });
  assert.deepEqual(targetSize(9000, 3), { width: MAX_SIDE, height: 1 });
  for (const [w, h] of [[4031, 3023], [2001, 2001], [12345, 678]]) {
    const out = targetSize(w, h);
    assert.ok(Number.isInteger(out.width) && Number.isInteger(out.height));
    assert.ok(out.width <= MAX_SIDE && out.height <= MAX_SIDE);
  }
});
