/** 使用 Node 自带测试器校验插件边界。路由的有效数据另用 Harness + 成品程序集成验收。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { apply, name } from "../host.js";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
test("清单、补丁、翻译和宿主槽位指向同一个可用面板", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, name);
  assert.ok(read(pkg.dsh.bundle.patch).includes("name: " + name));
  for (const lang of ["zh", "en"])
    assert.ok(JSON.parse(read("locale/" + lang + ".json")).meta.title);
  const slots = new Map();
  const ctx = {
    slots: {
      inject: (_, fn) => fn(),
      register: (slot, component) => slots.set(slot.name, { slot, component }),
    },
  };
  const window = {
    __ModuleLoader__: {
      load(module) {
        assert.equal(module.id, name);
        module
          .factory((id) => {
            assert.equal(id, "react");
            return {};
          })
          .apply(ctx);
      },
    },
  };
  runInNewContext(read(pkg.exports["./client"]), { window });
  assert.equal(slots.get("main").slot.key, name);
  assert.equal(slots.get("sidebar.panellist").slot.id, name);
  assert.equal(slots.get("sidebar.panellist").slot.label(), "用量分析");
  assert.equal(typeof slots.get("main").component, "function");
});

function bridge() {
  let route, stop;
  const browserPeer = {};
  const ctx = {
    effect: (fn) => {
      stop = fn();
    },
    connection: {
      browserPeer,
      admit: (req) =>
        req.auth === "reject"
          ? { rejection: 401 }
          : { peer: req.auth === "owner" ? browserPeer : {} },
    },
    webServer: {
      register: (value) => {
        route = value;
        return () => {
          route = null;
        };
      },
    },
  };
  apply(ctx);
  assert.equal(route.kind, "exact");
  assert.equal(route.path, "/dsh-agent-usage-panel/v1/query");
  async function send({
    body = {},
    address = "127.0.0.1",
    method = "POST",
    auth = "owner",
    headers = {},
  } = {}) {
    const req = {
      method,
      auth,
      socket: { remoteAddress: address, localPort: 8123 },
      headers: {
        host: "127.0.0.1:8123",
        origin: "http://127.0.0.1:8123",
        "content-type": "application/json",
        "x-agent-usage": "harness",
        ...headers,
      },
      async *[Symbol.asyncIterator]() {
        const buf = Buffer.from(JSON.stringify(body));
        yield buf.subarray(0, 3);
        yield buf.subarray(3);
      },
    };
    let result;
    const res = {
      writeHead(status, h) {
        assert.equal(h["Cache-Control"], "no-store");
        result = status;
      },
      end() {},
    };
    await route.handler(req, res);
    return result;
  }
  return {
    send,
    close() {
      stop();
      assert.equal(route, null);
    },
  };
}
test("拒绝跨站、未认证、转发和非所有者请求，卸载后释放路由", async () => {
  const server = bridge();
  try {
    assert.equal(await server.send({ method: "GET" }), 405);
    for (const opts of [
      { address: "192.0.2.1" },
      { auth: "reject" },
      { auth: "api" },
      ...[
        { origin: "null" },
        { origin: "https://other.invalid" },
        { host: "example.org" },
        { "sec-fetch-site": "cross-site" },
        { "x-forwarded-for": "127.0.0.1" },
        { "x-agent-usage": "" },
        { "content-type": "text/plain" },
      ].map((headers) => ({ headers })),
    ])
      assert.equal(await server.send(opts), 403);
  } finally {
    server.close();
  }
});
test("桌面流式请求与浏览器请求均限制长度、时间范围和可调用能力", async () => {
  const server = bridge();
  try {
    assert.equal(
      await server.send({
        headers: { origin: undefined },
        body: { padding: "x".repeat(2050) },
      }),
      413,
    );
    const q = { scope: "dsh", view: "dashboard", days: 7, dimension: "model" };
    for (const extra of [
      { cmd: "scan" },
      { view: "exec" },
      { days: 31 },
      { scope: "other" },
      { dimension: "unknown" },
      { model: "a".repeat(161) },
      { view: "session", session: "invalid" },
    ]) {
      assert.equal(await server.send({ body: { ...q, ...extra } }), 400);
    }
  } finally {
    server.close();
  }
});
