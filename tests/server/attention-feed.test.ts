import assert from "node:assert/strict";
import test from "node:test";
import { formatAttentionAge } from "../../src/lib/attentionFeed";

test("attention age labels stay compact for an operator queue", () => {
  const now = Date.parse("2026-07-15T12:00:00.000Z");
  assert.equal(formatAttentionAge("2026-07-15T11:59:40.000Z", now), "now");
  assert.equal(formatAttentionAge("2026-07-15T11:55:00.000Z", now), "5m");
  assert.equal(formatAttentionAge("2026-07-15T09:00:00.000Z", now), "3h");
  assert.equal(formatAttentionAge("2026-07-13T12:00:00.000Z", now), "2d");
});
