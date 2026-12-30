import { test } from "node:test";
import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, unlink, readdir, rmdir } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import { createNative, nameSessions } from "../native.js";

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

test("纯输入记录的费用不会因浮点尾差产生输出分项", async (t) => {
  const { write, query } = await fixture(t);
  const event = msg("only-input", Date.parse("2026-03-14T12:00:00Z"));
  event.data.usage.outputTokens = event.data.usage.reasoningTokens = 0;
  await write("session.jsonl", encode([header, event]));
  const { summary } = await query({from:"2026-03-13", to:"2026-03-15"});
  assert.equal(summary.costs.cost_out, 0);
  assert.equal(summary.costs.cost_read, 16 * 3 / 1e9);
  assert.equal(summary.priced_subtotal_usd, (123 * 150 + 16 * 3) / 1e9);
});

test("时段保留未定价用量，逐次报价包含请求发生时有效的高峰倍率", async (t) => {
  const {write,query} = await fixture(t);
  const time = Date.parse("2026-03-16T02:30:00Z");
  await write("session.jsonl",encode([header,msg("peak",time),msg("base",time+3*3600*1000),
    msg("unknown",time+10,"unknown-model")]));
  const range = {from:"2026-03-15",to:"2026-03-17"};
  const data = await query(range);
  assert.equal(data.trend.reduce((n,p)=>n+p.unpriced_tokens,0),164);
  assert.equal(data.trend.reduce((n,p)=>n+p.tokens,0),data.summary.tokens);
  const {items} = await query({...range,session:data.rankings.session[0].label},"session");
  assert.equal(items.find(r=>r.unknown).unit_price,null);
  const priced = items.filter(r=>!r.unknown);
  assert.deepEqual(priced.map(r=>r.unit_price),[[.15,.003,.15,.6],[.3,.006,.3,1.2]]);
  for (const row of priced) {
    const counts = [row.inp-row.cache-row.writing,row.cache,row.writing,row.out];
    const usd = counts.reduce((v,n,i)=>v + n * row.unit_price[i],0) / 1e6;
    assert.ok(Math.abs(usd-row.usd)<1e-12);
  }
  assert.doesNotMatch(JSON.stringify(items),/EXCLUDED/);
});

test("同名项目能独立筛选，项目栏、会话、费用组成保持一致", async (t) => {
  const { write, query } = await fixture(t);
  const now = Date.now();
  await write("session.jsonl", encode([
    header, msg("one", now - 2000),
    { type: "working-directory/change", time: now - 1000, data: { cwd: "/other/example" } },
    msg("two", now, "deepseek-v4-pro"),
  ]));
  const all = await query();
  assert.equal(all.projects.length, 2);
  assert.equal(all.projects[0].name, all.projects[1].name);
  assert.notEqual(all.projects[0].id, all.projects[1].id);
  const project_id = all.projects[1].id;
  const part = await query({ project_id });
  assert.equal(part.summary.records, 1);
  assert.deepEqual(part.projects, all.projects);
  assert.equal(part.rows[0].label, "deepseek-v4-pro");
  const detail = await query({ project_id, session: part.rankings.session[0].label }, "session");
  assert.equal(detail.items.length, 1);
  assert.ok(Math.abs(Object.values(part.summary.costs).reduce((a,b)=>a+b,0) -
    detail.summary.priced_subtotal_usd) < 1e-9);
});

test("自定义时段按本地时间包含结束分钟，日、月、会话与账本口径一致", async (t) => {
  const { write, query } = await fixture(t);
  const moments = [
    "2024-02-28T23:29:59", "2024-02-28T23:30:00", "2024-02-29T13:00:00",
    "2024-03-01T00:15:59", "2024-03-01T00:16:00",
  ];
  await write("session.jsonl", encode([
    header, ...moments.map((at, i) => msg("m" + i, new Date(at).getTime())),
  ]));
  const range = { from: "2024-02-28", to: "2024-03-01", from_time: "23:30", to_time: "00:15" };
  const result = await query(range);
  assert.deepEqual(result.trend.map((p) => p.records), [1, 1, 1]);
  const group = result.rankings.session[0];
  const detail = await query({ ...range, session: group.label }, "session");
  assert.equal(detail.summary.tokens, group.tokens);
  assert.deepEqual(detail.items.map((r) => r.stamp),
    moments.slice(1, 4).reverse().map((at) => Date.parse(at) / 1000));
  const fullDay = await query({ from: range.to, to: range.to });
  assert.equal(fullDay.grain, "hour");
  assert.equal(fullDay.summary.records, 2);
  const month = await query({ from: "2023-01-01", to: range.to });
  assert.equal(month.grain, "month");
  assert.deepEqual(month.trend.map((p) => p.records), [3, 2]);
  const old = await query({ from: "2024-01-01", to: "2024-02-29" });
  assert.equal(old.trend.length, 60);
  assert.equal(old.summary.records, 3);
});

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
  assert.equal(result.projects[0].unpriced_tokens, 328);
  // 模型筛选只影响右侧汇总，项目栏保留整个时段中的未知部分。
  const filtered = await query({ model:"deepseek-flash" });
  assert.equal(filtered.summary.unpriced_tokens,164);
  assert.equal(filtered.projects[0].unpriced_tokens,328);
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

test("同一项目下保留不同会话，标题可晚于计量事件，切换维度不重新聚合", async (t) => {
  const { write, query } = await fixture(t);
  const now = Date.now();
  for (const [index, title] of ["校准镜头", "测量功率"].entries()) {
    await write("session-" + index + ".jsonl", encode([
      { ...header, id: "EXCLUDED_" + index, cwd: "D:\\EXCLUDED_DIR\\光学平台\\" },
      msg(String(index), now - index * 1000),
      { type: "session/title", data: { title } },
    ]));
  }
  const doc = await query();
  assert.equal(Object.keys(doc.rankings).length, 7);
  assert.deepEqual(doc.rows, doc.rankings.model);
  const rows = doc.rankings.session;
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(r => r.label)).size, 2);
  assert.deepEqual(rows.map(r => r.projectName), ["光学平台", "光学平台"]);
  assert.deepEqual(rows.map(r => r.sessionTitle).sort(), ["校准镜头", "测量功率"].sort());
  assert.doesNotMatch(JSON.stringify(doc), /EXCLUDED/);
  for (const row of rows) {
    const s = await query({ session: row.label }, "session");
    assert.equal(s.items.length, 1);
  }
});

test("宿主工作区名、默认工作区子任务和标题去路径，忽略未匹配的内容", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "panel-titles-"));
  const bucket = join(home, "storages", "session_projcache", "bucket");
  await mkdir(bucket, {recursive: true});
  const file = join(bucket, "DO_NOT_SEND.json");
  const workspaces = join(home, "storages", "workspace.json");
  t.after(async () => {
    await unlink(file);
    await unlink(workspaces);
    await rmdir(bucket);
    await rmdir(join(home, "storages", "session_projcache"));
    await rmdir(join(home, "storages"));
    await rmdir(home);
  });
  await writeFile(file, JSON.stringify({record:{rows:{
    title:{val:"调整趋势图，D:\\DO_NOT_SEND\\temp"},
    subagent:{val:{identity:{label:"解析日志"}}},
    titleInput:{val:"DO_NOT_SEND"},
  }}}));
  const sessionRef = createHash("sha256").update("DO_NOT_SEND").digest("hex").slice(0,12);
  for (const workspace of ["默认工作区","仪器控制"]) {
    await writeFile(workspaces,JSON.stringify({tables:{workspaces:{one:{
      path:"D:\\DO_NOT_SEND\\default-workspace",title:workspace,sessionIds:["DO_NOT_SEND"]
    }}}}));
    const row={label:"123456789abc",projectName:"default-workspace",sessionRef};
    await nameSessions({rankings:{session:[row]}},home,AbortSignal.timeout(5000));
    assert.equal(row.projectName,workspace==="默认工作区"?"":"仪器控制");
    assert.equal(row.subagent,true);
    assert.equal(row.taskLabel,"解析日志");
    assert.match(row.sessionTitle,/调整趋势图/);
    assert.doesNotMatch(JSON.stringify(row),/DO_NOT_SEND|sessionRef|default-workspace/);
  }
});

test("空目录和无关文件不会产生虚构的账单", async (t) => {
  const { write, query } = await fixture(t);
  await write("other.jsonl", encode([header, msg("unused", Date.now())]));
  const res = await query();
  assert.equal(res.summary.records, 0);
  assert.equal(res.rows.length, 0);
  assert.equal((await query({}, "quota")).items.length, 0);
});
