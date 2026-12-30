/** 使用 Node 自带测试器校验插件边界。路由的有效数据另用 Harness + 成品程序集成验收。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { apply, name } from "../host.js";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
test("清单、补丁、翻译和宿主槽位指向同一个可用面板", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, name);
  assert.ok(read("client.js").includes('const clientVersion = "' + pkg.version + '"'));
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
    readBody = false,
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
    let result, value;
    const res = {
      on() {},
      writeHead(status, h) {
        assert.equal(h["Cache-Control"], "no-store");
        result = status;
      },
      end(raw) { if (readBody) value = JSON.parse(raw); },
    };
    await route.handler(req, res);
    return readBody ? { status: result, value } : result;
  }
  return {
    send,
    close() {
      stop();
      assert.equal(route, null);
    },
  };
}
test("更新接口只接受本机所有者和固定操作，不允许传入地址、路径或版本", async () => {
  const server = bridge();
  try {
    const body = {view:"update", op:"status"};
    const {status,value} = await server.send({body,readBody:true});
    assert.equal(status,200);
    assert.equal(value.version,JSON.parse(read("package.json")).version);
    for (const auth of ["reject","api"])
      assert.equal(await server.send({auth,body:{...body,op:"install"}}),403);
    assert.equal(await server.send({body,headers:{origin:"https://other.invalid"}}),403);
    for (const extra of [{url:"https://other.invalid"},{path:".."}, {version:"3.0.0"},
      {op:"mode",mode:"bogus"}, {op:"activate"}, {op:"run"}, {op:"install",cmd:"start"}])
      assert.equal(await server.send({body:{...body,...extra}}),400);
  } finally { server.close(); }
});

test("公开汇率只取固定地址，同步合并、按日复用，异常整表不覆盖缓存", async t => {
  const server = bridge();
  t.after(()=>server.close());
  const calls=[];
  let bad=false;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls.push(url);
    assert.equal(url,"https://api.frankfurter.dev/v2/rates?base=USD");
    assert.equal(init.redirect,"error");
    assert.equal(init.credentials,"omit");
    assert.deepEqual(Object.keys(init.headers),["Accept"]);
    const row=(quote,rate,date="2025-12-30")=>({base:"USD",quote,rate,date});
    const codes=Intl.supportedValuesOf("currency").slice(0,36);
    const rows=bad ? [row("CNY",0)] : [...codes.map(k=>row(k,1)),row("EUR",0.91),row("JPY",154),
      row("CNY",6.5,"2025-12-31"),row("CNY",12,"2025-12-28"),row("TEST",-1),row("BOGUS","10"),
      row("BAD",3,"2025-13-32"),row("ABC",4,"2099-01-02"),{...row("XYZ",6),base:"EUR"}];
    return Response.json(rows);
  });
  const body={view:"rates",op:"latest"};
  for (const extra of [{url:"https://example.net"},{key:"none"},{op:"install"}])
    assert.equal(await server.send({body:{...body,...extra}}),400);
  assert.equal(await server.send({auth:"api",body}),403);
  assert.equal(calls.length,0);
  const read=async()=>server.send({body,readBody:true});
  const [a,b]=await Promise.all([read(),read()]);
  assert.equal(a.status,200);assert.deepEqual(a.value,b.value);assert.equal(calls.length,1);
  assert.equal(a.value.rates.CNY,6.5);
  assert.equal(a.value.rates.USD,1);
  for(const k of ["XYZ","ABC","BAD","TEST","BOGUS"]) assert.ok(!(k in a.value.rates));
  await read();assert.equal(calls.length,1);
  bad=true;
  assert.equal(await server.send({body:{...body,op:"refresh"}}),502);
  assert.deepEqual((await read()).value,a.value);assert.equal(calls.length,2);
});

test("独立模式只允许所有者发起 DeepSeek 单次查询，限域且不回显凭据和额外响应字段", async t => {
  const prev=process.env.DSH_HOME;
  const dir=await mkdtemp(join(tmpdir(),"usage-funds-"));
  process.env.DSH_HOME=dir;
  const server=bridge();
  t.after(async()=>{
    server.close();
    if (prev==null) delete process.env.DSH_HOME; else process.env.DSH_HOME=prev;
    await rmdir(dir);
  });
  const fake="fake-credential-for-standalone-tests";
  const body={view:"account",id:"deepseek",action:"once",fields:{token:fake}};
  const headers={"x-agent-usage-account":"1"};
  let calls=0,reply;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls++;
    assert.equal(url,"https://api.deepseek.com/user/balance");
    assert.equal(init.redirect,"error");
    assert.equal(init.headers.Authorization,"Bearer "+fake);
    return reply();
  });
  assert.equal(await server.send({body}),400);
  assert.equal(await server.send({body,headers,auth:"api"}),403);
  assert.equal(await server.send({body,headers:{...headers,origin:"https://example.com"}}),403);
  for (const extra of [{action:"forget"},{action:"save"},{action:"query",fields:undefined},
    {id:"unknown"},{fields:{token:" "}}, {fields:{token:fake,url:"https://example.org"}},
    {url:"https://example.org"},{fields:{token:"a".repeat(8200)}}])
    assert.equal(await server.send({body:{...body,...extra},headers}),400);
  assert.equal(calls,0);
  const send=()=>server.send({body,headers,readBody:true});
  reply=()=>Response.json({extra:fake,balance_infos:[{
    currency:"CNY",total_balance:"10.32",topped_up_balance:"9.32",granted_balance:"1",key:fake}]});
  const {status,value}=await send();
  assert.equal(status,200);assert.equal(value.items[0].remaining,10.32);
  assert.equal(value.items[0].granted,1);assert.equal(value.items[0].recharged,9.32);
  assert.ok(!JSON.stringify(value).includes(fake));
  for (const [code,error] of [[401,"credentials"],[403,"credentials"],[429,"limited"],[500,"account"]]){
    reply=()=>new Response(fake,{status:code});
    assert.deepEqual(await send(),{status:502,value:{error}});
  }
  reply=()=>Response.json({balance_infos:[{currency:"USD",total_balance:null}]});
  assert.equal((await send()).status,502);
  const quota=await server.send({body:{view:"quota",scope:"all"},readBody:true});
  assert.deepEqual(quota.value.items,[]);
});

test("总览缓存受鉴权保护，分开统计时段和项目，强制刷新与日志同步使旧值失效", async (t) => {
  const prev = process.env.DSH_HOME;
  const dir = await mkdtemp(join(tmpdir(), "usage-cache-"));
  process.env.DSH_HOME = dir;
  const sessions = join(dir, "sessions"), log = join(sessions, "session.jsonl");
  await mkdir(sessions);
  const server = bridge();
  t.after(async () => {
    server.close();
    if (prev == null) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    await unlink(log);
    await rmdir(sessions);
    await rmdir(dir);
  });
  const query = async (extra = {}, age = "60") => {
    const { status, value } = await server.send({
      body: {view:"dashboard", scope:"dsh", days:7, dimension:"model", ...extra},
      headers: { "x-agent-usage-max-age": age }, readBody:true,
    });
    assert.equal(status, 200);
    return value;
  };
  // 改写样本以区分真实读取与缓存命中，避免用墙钟延时来推断是否命中。
  async function seed(n) {
    const events = [{type:"session", id:"local", cwd:"/example"}];
    for (let i = 0; i < n; i++)
      events.push({type:"assistant/message", time:Date.now(),
        data:{message:{id:String(i),source:{model:"deepseek-flash",provider:"deepseek"}},
          usage:{inputTokens:300,outputTokens:20}}});
    await writeFile(log, events.map(x => JSON.stringify(x)).join("\n") + "\n");
  }
  await seed(1);
  const first = await query();
  assert.equal(first.summary.records, 1);
  await seed(2);
  assert.equal((await query()).summary.records, 1);
  assert.equal(await server.send({ auth:"reject",
    body:{view:"dashboard",scope:"dsh",days:7,dimension:"model"},
    headers:{"x-agent-usage-max-age":"60"} }), 403);
  assert.equal((await query({days:30})).summary.records, 2);
  assert.equal((await query({project_id:first.projects[0].id})).summary.records, 2);
  assert.equal((await query({}, "0")).summary.records, 2);
  await seed(3);
  assert.equal((await query()).summary.records, 2);
  assert.equal(await server.send({body:{view:"scan"}}), 200);
  assert.equal((await query()).summary.records, 3);
});

test("按父子关系合并同项目对话，保留同名、跨时段和多级子任务，逐页核对请求", async t => {
  const prev = process.env.DSH_HOME;
  const dir = await mkdtemp(join(tmpdir(),"usage-thread-"));
  process.env.DSH_HOME = dir;
  const sessions = join(dir,"sessions"), files = [];
  await mkdir(sessions);
  const server = bridge();
  t.after(async () => {
    server.close();
    if (prev == null) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    for (const file of files) await unlink(file);
    await rmdir(sessions);
    await rmdir(dir);
  });
  // 不依赖标题缓存。故意让所有日志同名，并让一个主对话只有时段以外的用量。
  const now = Date.now();
  async function seed(id, parentSession, count, time = now) {
    const file = join(sessions,"session-" + id + ".jsonl");
    const events = [{type:"session",id,cwd:"/private-dir/project",parentSession},
      {type:"session/title",data:{title:"同名测试"}}];
    for (let i=0; i<count; i++) events.push({type:"assistant/message",time:time-i*1000,
      data:{message:{id:id+i,content:"不要输出这段正文",source:{model:"deepseek-flash",provider:"deepseek"}},
        usage:{inputTokens:320,outputTokens:20}}});
    await writeFile(file, events.map(e=>JSON.stringify(e)).join("\n")+"\n");
    files.push(file);
  }
  await seed("private-root",undefined,101);
  await seed("private-child","private-root",2,now-120000);
  await seed("private-grand","private-child",1,now-140000);
  await seed("private-other",undefined,3);
  await seed("private-earlier",undefined,1,now-12*86400000);
  await seed("private-today","private-earlier",5);
  const q = {view:"dashboard",scope:"dsh",days:7,dimension:"model"};
  async function readPage(extra) {
    const {status,value} = await server.send({body:{...q,...extra},readBody:true});
    assert.equal(status,200);
    assert.doesNotMatch(JSON.stringify(value),/private-|不要输出这段正文|sessionRef|threadRef/);
    return value;
  }
  const result = await readPage({});
  const project = result.projects[0];
  assert.equal(result.summary.records,112);
  assert.equal(project.conversations.length,3);
  const thread = project.conversations.find(row=>row.parts?.length === 3);
  assert.ok(thread.thread);
  assert.equal(thread.records,104);
  assert.equal(thread.tokens,104*340);
  assert.equal(thread.parts.filter(s=>s.subagent).length,2);
  assert.equal(project.conversations.find(s=>!s.thread).records,3);
  const detail = {view:"session",project_id:project.id,thread:true,session:thread.label};
  const first = await readPage(detail), second = await readPage({...detail,offset:100});
  assert.equal(first.summary.records,104);
  assert.ok(Math.abs(first.summary.priced_subtotal_usd-thread.usd) < 1e-7);
  assert.equal(first.summary.tokens,second.summary.tokens);
  assert.equal(first.items.length,100);
  assert.equal(second.items.length,4);
  assert.ok(first.items.at(-1).stamp > second.items[0].stamp);
  const main = thread.parts.find(s=>!s.subagent);
  const alone = await readPage({...detail,thread:false,session:main.label});
  assert.equal(alone.summary.records,101);
  const childOnly = project.conversations.find(s=>s.parts?.length === 1);
  assert.ok(childOnly.parts[0].subagent);
  assert.equal((await readPage({...detail,session:childOnly.label})).summary.records,5);
  for (const change of [{project_id:undefined},{offset:75},{offset:-100},{offset:"100"},
    {view:"dashboard"},{thread:1},{family:[main.label]}])
    assert.equal(await server.send({body:{...q,...detail,...change}}),400);
});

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
    const custom = { scope: "dsh", view: "dashboard", dimension: "model",
      from: "2024-02-29", to: "2024-02-29" };
    // 无效、冲突或不完整的时段须在任何日志读取或进程启动前被拒绝。
    for (const change of [
      { days: 7 }, { from: "2024-02-30" }, { to: "2024-02-28" },
      { from: "2023-02-29" }, { from: null }, { to: undefined },
      { from_time: "08:00" }, { from_time: "24:00", to_time: "24:01" },
      { from_time: "10:00", to_time: "09:59" },
    ])
      assert.equal(await server.send({ body: { ...custom, ...change } }), 400);
    const q = { scope: "dsh", view: "dashboard", days: 7, dimension: "model" };
    for (const extra of [
      { cmd: "scan" },
      { view: "exec" },
      { days: 31 },
      { scope: "other" },
      { project_id: "D:\\private" },
      { project_id: ["0123456789ab"] },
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
