import { test } from "node:test";
import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, writeFile, unlink, readdir, rmdir } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import { createNative } from "../native.js";

const msg = (id, time, model = "deepseek-flash", provider = "deepseek") => ({
  type: "assistant/message",
  time,
  data: {
    message: { id, source: { model, provider }, content: "EXCLUDED_MESSAGE" },
    usage: {
      inputTokens: 120,
      outputTokens: 25,
      cacheReadTokens: 16,
      cacheWriteTokens: 3,
      reasoningTokens: 7,
    },
  },
});
const encode = (rows) =>
  Buffer.from(rows.map((i) => JSON.stringify(i) + "\n").join(""));
const header = {
  type: "session",
  id: "EXCLUDED_PARENT_ID",
  cwd: "/EXCLUDED_ROOT/example",
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "usage-panel-"));
  // 只清除这个测试自己写入的样本文件。
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir, file));
    await rmdir(dir);
  });
  const read = createNative(dir);
  return {
    write: (file, content) => writeFile(join(dir, file), content),
    query: (args = {}, tool = "dashboard") =>
      read(
        { tool, args: { days: 7, dimension: "model", ...args } },
        AbortSignal.timeout(8000),
      ),
  };
}

test("多帧、跨帧 JSON、损坏尾帧恢复及缓存失效", async (t) => {
  const { write, query } = await fixture(t),
    now = Date.now();
  const second = encode([msg("b", now)]);
  const blocks = [
    encode([header, msg("a", now)]),
    second.subarray(0, 38),
    second.subarray(38),
  ].map((b) => zstdCompressSync(b));
  const log = Buffer.concat(blocks);
  await write("session.v4.jsonl.zstd", log.subarray(0, -2));
  const first = await query();
  assert.equal(first.summary.records, 1);
  assert.ok(first.warning);
  await write("session.v4.jsonl.zstd", log);
  const next = await query();
  assert.equal(next.summary.records, 2);
  assert.equal(next.warning, "");
  assert.equal(next.summary.tokens, 328);
  assert.equal(next.summary.cached_input, 32);
  assert.equal(next.summary.cache_write, 6);
  assert.equal(next.summary.reasoning, 14);
  assert.equal(next.trend.length, 7);
  assert.equal((await query({ days: 1 })).trend.length, 24);
});
test("派生会话去掉父历史和重复记录，结果不包含原文或原目录", async (t) => {
  const { write, query } = await fixture(t),
    now = Date.now();
  await write(
    "session.jsonl",
    encode([header, msg("a", now - 5000), msg("a", now - 5000)]),
  );
  await write(
    "session-child.jsonl.zst",
    zstdCompressSync(
      encode([
        {
          ...header,
          id: "EXCLUDED_CHILD_ID",
          isSeeded: true,
          parentSession: header.id,
          createdAt: now - 1000,
        },
        msg("history", now - 5000),
        msg("b", now),
      ]),
    ),
  );
  const result = await query({ dimension: "session" });
  assert.equal(result.summary.records, 2);
  assert.equal(result.summary.sessions, 2);
  assert.equal(result.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /EXCLUDED/);
  const detail = await query({ session: result.rows[0].label }, "session");
  assert.equal(detail.items.length, 1);
  assert.doesNotMatch(JSON.stringify(detail), /EXCLUDED/);
  assert.ok(
    (await query({ dimension: "project" })).rows[0].label.startsWith(
      "example · ",
    ),
  );
});
test("未定价模型和来源不明的同名模型不套用 DeepSeek 报价", async (t) => {
  const { write, query } = await fixture(t),
    now = Date.now();
  await write(
    "session.v4.jsonl",
    encode([
      header,
      msg("a", now, "unknown"),
      msg("b", now, "deepseek-flash", "example"),
      msg("c", now),
    ]),
  );
  const result = await query();
  assert.equal(result.summary.unpriced_tokens, 328);
  assert.ok(result.summary.estimated_usd > 0);
  assert.equal((await query({ model: "unknown" })).summary.estimated_usd, 0);
  assert.equal((await query({ days: 30 })).trend.length, 30);
});
test("汇总不被最近 100 条请求的显示上限截断", async (t) => {
  const { write, query } = await fixture(t);
  await write(
    "session.jsonl",
    encode([
      header,
      ...Array.from({ length: 105 }, (_, i) => msg(String(i), Date.now() - i)),
    ]),
  );
  const { rows } = await query({ dimension: "session" });
  const doc = await query({ session: rows[0].label }, "session");
  assert.equal(doc.items.length, 100);
  assert.equal(doc.summary.records, 105);
});
test("空目录和无关文件不会产生虚构的账单", async (t) => {
  const { write, query } = await fixture(t);
  await write("other.jsonl", encode([header, msg("unused", Date.now())]));
  const res = await query();
  assert.equal(res.summary.records, 0);
  assert.equal(res.rows.length, 0);
  assert.equal((await query({}, "quota")).items.length, 0);
});
