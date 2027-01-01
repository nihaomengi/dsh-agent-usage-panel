/** 原生 Harness 插件。仅在已有的 webServer 注册一个本机同源端点，不启动额外监听器。 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createNative, createConversationIndex, nameSessions, nativePrices } from "./native.js";
import { createUpdater, harnessReload } from "./updater.js";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

export const name = "dsh-agent-usage-panel";
export const inject = ["webServer", "connection"];
const route = "/dsh-agent-usage-panel/v1/query";
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const dimensions = [
  "model",
  "session",
  "project",
  "agent",
  "provider",
  "role",
  "mode",
];

// 地址由本机安装器持久化。HTTP 参数不能选择程序、命令行、目录或任意 MCP 方法。
function dataHome() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}
function executable() {
  const file = join(dataHome(), "dsh-agent-usage.json");
  // 独立安装不查找或执行外部程序，只接受 Windows 现有安装器显式写入的绑定。
  if (process.platform !== "win32" || !existsSync(file)) return null;
  const exe = JSON.parse(
    readFileSync(file, "utf8").replace(/^\uFEFF/, ""),
  ).executable;
  if (
    typeof exe !== "string" ||
    !isAbsolute(exe) ||
    exe.startsWith("\\\\") ||
    basename(exe).toLowerCase() !== "agent-usage.exe" ||
    !existsSync(exe) ||
    !existsSync(join(dirname(exe), "_internal"))
  ) {
    throw new Error("install");
  }
  return exe;
}

function local(req) {
  const h = req.headers;
  const proto = req.socket.encrypted ? "https:" : "http:";
  return (
    loopback.has(req.socket.remoteAddress) &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(h.host || "") &&
    // Desktop 校验 dsh-app://app 后转发，移除 Origin 和 Fetch Metadata，保留宿主签名 Cookie。
    // Web 请求则必须同源。两条路径都要通过下方的 connection.admit 认证。
    (h.origin === proto + "//" + h.host ||
      (h.origin === undefined && !h["sec-fetch-site"])) &&
    Number(
      h.host.match(/\]?:([0-9]+)$/)?.[1] || (req.socket.encrypted ? 443 : 80),
    ) === req.socket.localPort &&
    (!h["sec-fetch-site"] || h["sec-fetch-site"] === "same-origin") &&
    !Object.keys(h).some(
      (k) => k === "forwarded" || k.startsWith("x-forwarded-"),
    ) &&
    h["x-agent-usage"] === "harness" &&
    h["content-type"] === "application/json"
  );
}

// 自定义日期必须成对传递。用 UTC 回读日历日期，拒绝 2 月 30 日之类会被 JS 自动进位的值。
function validDate(value) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}
function period(input) {
  const { days, from, to, from_time, to_time } = input;
  const timed = from_time !== undefined || to_time !== undefined;
  if (from === undefined && to === undefined && !timed)
    return [1, 7, 30].includes(days) ? { days } : null;
  if (days !== undefined || !validDate(from) || !validDate(to) || from > to) return null;
  if (!timed) return { from, to };
  if (![from_time, to_time].every((v) => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)))
    return null;
  if (from === to && from_time > to_time) return null;
  return { from, to, from_time, to_time };
}

function task(input) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) =>
        !["view", "scope", "days", "from", "to", "from_time", "to_time",
          "dimension", "model", "session", "project_id", "thread", "offset"].includes(k),
    )
  )
    return;
  const { view, scope, dimension, model, session } = input;
  if (view !== "session" && ("thread" in input || "offset" in input)) return;
  if (view === "scan") return { scan: true };
  if (!["dsh", "all"].includes(scope)) return;
  if (view === "quota")
    return {
      tool: "quota",
      args: scope === "dsh" ? { provider: "deepseek" } : {},
    };
  const range = period(input);
  if (!range || !dimensions.includes(dimension)) return;
  const args = { ...range, dimension, limit: 100 };
  if (input.project_id !== undefined) {
    if (typeof input.project_id !== "string" || !/^[a-f0-9]{12}$/.test(input.project_id)) return;
    args.project_id = input.project_id;
  }
  if (scope === "dsh") args.agent = "DeepSeek Harness";
  if (model !== undefined) {
    if (
      typeof model !== "string" ||
      !model ||
      model.length > 160 ||
      /[\x00-\x1f]/.test(model)
    )
      return;
    args.model = model;
  }
  if (view === "dashboard") return { tool: view, args };
  if (
    view === "session" &&
    typeof session === "string" &&
    /^[a-f0-9]{12}$/.test(session)
  ) {
    // 会话工具固定按模型汇总，它的 schema 不接受排行维度。
    delete args.dimension;
    const {offset = 0, thread = false} = input;
    if (typeof thread !== "boolean" || (thread && !args.project_id) ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 10_000_000 || offset % 100) return;
    return { tool: view, args: { ...args, session }, offset, thread };
  }
}

// 价目和日志同步使用固定的单次命令。长期查询通道保持离线，不能由请求传入命令或下载地址。
function launch(exe, command, signal) {
  return spawn(exe, [command], {
    windowsHide: true,
    shell: false,
    cwd: dirname(exe),
    signal,
    env: { ...process.env, ...(command !== "prices" && {AGENT_USAGE_OFFLINE:"1"}), PYTHONUTF8:"1" },
    stdio: ["pipe", "pipe", "ignore"],
  });
}
// 固定的公开汇率端点不接收本机信息。按美元取整张表，切换币种无需再次联网。
const dayMs = 86_400_000;
async function remoteJson(url, signal, headers = {}) {
  const response = await fetch(url, {redirect:"error", credentials:"omit", signal,
    headers:{Accept:"application/json", ...headers}});
  if (!response.ok || !response.body) throw new Error(String(response.status));
  const parts = [];
  let length = 0;
  for await (const chunk of response.body) {
    if ((length += chunk.length) > 128 * 1024) throw new Error("size");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

function dailyRates(lifetime) {
  let active, cached;
  async function update() {
    const signal = AbortSignal.any([lifetime,AbortSignal.timeout(9000)]);
    const rows = await remoteJson("https://api.frankfurter.dev/v2/rates?base=USD",signal);
    if (!Array.isArray(rows) || rows.length > 512) throw new Error("rates");
    const rates = {}, dates = {};
    for (const r of rows) {
      const at = Date.parse(r?.date);
      if (r?.base !== "USD" || typeof r.quote !== "string" || !/^[A-Z]{3,8}$/.test(r.quote) ||
          !Number.isFinite(r.rate) || r.rate <= 0 || r.rate > 1e14 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !Number.isFinite(at) || at > Date.now()+dayMs ||
          new Date(at).toISOString().slice(0,10) !== r.date) continue;
      if (!dates[r.quote] || dates[r.quote] < r.date) {
        rates[r.quote] = r.rate;
        dates[r.quote] = r.date;
      }
    }
    // 残缺响应不能取代上一次成功的整表。每种报价保留自己的交易日。
    if (!rates.CNY || !rates.EUR || !rates.JPY || Object.keys(rates).length < 30) throw new Error("rates");
    rates.USD = 1;
    return cached = {rates,dates,at:Date.now()};
  }
  return async force => {
    if (!force && cached && Date.now()-cached.at < dayMs) return cached;
    if (!active) active = update().finally(()=>{ active = null; });
    return active;
  };
}

// 账号操作使用独立的短生命周期进程。只允许预设字段和平台，密钥绝不进入 argv 或查询缓存。
function accountRequest(input) {
  const {id,action,fields} = input;
  const withFields = action === "once" || action === "save";
  if (typeof id !== "string" || !/^[a-z_]{2,24}$/.test(id) ||
      !["once","save","query","forget"].includes(action) ||
      Object.keys(input).some(k=>!["view","action","fields","id"].includes(k))) return;
  if (!withFields) return fields === undefined ? {id,action} : undefined;
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || !fields.token ||
      !Object.entries(fields).every(([k,v])=>["token","secret","project","product"].includes(k) &&
        typeof v === "string" && /^[!-~]{1,8192}$/.test(v))) return;
  if (id === "deepseek" && Object.keys(fields).length !== 1) return;
  return {id,action,fields};
}
function runAccount(exe, action, signal) {
  return new Promise((resolve,reject) => {
    const child = launch(exe,"panel-account",signal);
    const chunks = [];
    let size = 0;
    child.on("error",reject);
    child.stdin.on("error",reject);
    child.stdout.on("data",part=>{
      if ((size+=part.length)>8192) child.kill();
      else chunks.push(part);
    });
    child.on("close",code=>{
      try {
        if (code !== 0 || size > 8192) throw new Error("account");
        const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (result.ok === true) resolve({ok:true});
        else resolve({error:typeof result.error === "string" ? result.error : "账号操作未完成。"});
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(action));
  });
}

// 没有绑定账本时允许单次查询官方 API。固定主机，禁止跳转，不保存密钥和余额。
async function oneBalance(token, signal) {
  const data = await remoteJson("https://api.deepseek.com/user/balance",signal,{Authorization:"Bearer "+token});
  if (!Array.isArray(data.balance_infos) || !data.balance_infos.length) throw new Error("balance");
  const items = data.balance_infos.map(row=>{
    const read = v=>{
      if (typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v) || !Number.isFinite(Number(v))) throw new Error("balance");
      return Number(v);
    };
    if (!["CNY","USD"].includes(row.currency)) throw new Error("balance");
    return {kind:"balance",source:"DeepSeek",name:"DeepSeek API · "+row.currency,
      unit:row.currency,remaining:read(row.total_balance),recharged:read(row.topped_up_balance),
      granted:read(row.granted_balance),at:Date.now()/1000};
  });
  return {ok:true, items};
}

const responseLimit = 4 * 1024 * 1024;
function runSources(exe, command, signal) {
  return new Promise((resolve, reject) => {
    const child = launch(exe, command, signal);
    const chunks = [];
    let bytes = 0;
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.on("data", (part) => {
      bytes += part.length;
      if (bytes <= responseLimit) chunks.push(part);
      else child.kill();
    });
    child.on("close", (code) => {
      try {
        if (code !== 0 || bytes > responseLimit) throw new Error("child");
        const sources = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!Array.isArray(sources)) throw new Error("sources");
        resolve(sources);
      } catch (error) { reject(error); }
    });
    child.stdin.end();
  });
}

async function scan(exe, signal) {
  const sources = await runSources(exe, "scan", signal);
  const harness = sources.find((s) => s.source === "dsh");
  return {
    added: harness?.added ?? 0,
    issues: harness?.issues ?? 0,
    exists: !!harness?.exists,
    total: sources.reduce((a, s) => a + s.added, 0),
    warnings: sources.reduce((a, s) => a + s.issues, 0),
  };
}

function ledgerKey(exe) {
  // MCP 初始化时会挂载配置指定的其他账本。切换目录、更新配置或替换程序后必须重建连接。
  const home = process.env.AGENT_USAGE_HOME || join(dirname(exe), "data");
  const stamp = (path) => {
    const s = statSync(path, {throwIfNoEntry:false});
    return s && [s.ino, s.size, s.mtimeMs];
  };
  return JSON.stringify([exe, home, stamp(exe), stamp(join(home,"config.json")),
    statSync(join(home,"ledger.sqlite"), {throwIfNoEntry:false})?.ino]);
}

// 价格只跟随宿主生命周期更新，与面板查询、每分钟刷新和 npm 更新互相独立。
// 使用一次性定时器，等本轮完成后再计时。休眠或跨日后按本机自然日补查。
export function watchPrices({signal, prices, changed, locate = executable, run = runSources,
  schedule = setTimeout, now = Date.now}) {
  let timer, key, lastDay, ledgerNote = "";
  const date = ms => new Date(ms).toDateString();
  function arm(ms) {
    if (signal.aborted) return;
    timer = schedule(tick, ms);
    timer?.unref?.();
  }
  async function tick() {
    if (signal.aborted) return;
    try {
      if (process.env.AGENT_USAGE_OFFLINE === "1") return;
      const exe = locate();
      if (exe) {
        const current = ledgerKey(exe), today = date(now());
        if (key === current && lastDay === today) return;
        // 不加 --force，复用工作台的跨进程锁、每日去重、分源失败退避与手动价格覆盖。
        const sources = await run(exe,"prices",AbortSignal.any([signal,AbortSignal.timeout(90000)]));
        if (signal.aborted || !sources.length) return;
        const count = sources.filter(s=>s.success && !s.error && date(s.success*1000) === today).length;
        // 新安装首次执行 prices 才会创建 ledger.sqlite，记录建库后的文件标识。
        key = ledgerKey(exe);
        lastDay = count === sources.length ? today : undefined;
        ledgerNote = new Date(now()).toLocaleDateString("zh-CN") + " 价格源已更新 " + count + "/" + sources.length +
          (lastDay ? "。" : "，其余沿用上次可用价格。");
        changed();
      } else {
        const before = prices.snapshot();
        await prices.update(signal);
        if (!signal.aborted && before !== prices.snapshot()) changed();
      }
    } catch { /* 绑定暂不可用时不切换数据源，下一轮继续检查。 */ }
    finally { arm(30*60*1000); }
  }
  signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  arm(15000);
  return exe => {
    if (process.env.AGENT_USAGE_OFFLINE === "1") return "已关闭价格联网更新。";
    if (exe) return ledgerNote;
    const {success,attempt} = prices.snapshot();
    return (success ? "DeepSeek 官网价目更新于 " + new Date(success).toLocaleDateString("zh-CN") + "。" :
      "当前使用内置价目。") + (attempt > success ? "最近一次更新未成功，将自动重试。" : "");
  };
}

// 一个进程同一时间只处理一条查询。遇到超时、取消、断管或异常输出就丢弃整个通道，
// 这样上一个慢请求的响应不会被误用到新筛选条件。按字节限制整次响应，支持 UTF-8 跨块。
function worker(exe, key) {
  const child = launch(exe, "mcp");
  let id = 1, pending, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (child.exitCode == null && !child.killed) child.kill();
    pending?.reject(new Error("transport"));
    pending = null;
  }
  child.on("error", close);
  child.on("close", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.stdout.on("data", chunk => {
    const p = pending;
    if (!p || (p.bytes += chunk.length) > responseLimit) return close();
    let pos = 0;
    while (pos < chunk.length) {
      const end = chunk.indexOf(10,pos);
      if (end === -1) { p.parts.push(chunk.subarray(pos)); return; }
      p.parts.push(chunk.subarray(pos,end));
      pos = end+1;
      let msg;
      try {
        msg = JSON.parse(Buffer.concat(p.parts).toString("utf8"));
      } catch { return close(); }
      p.parts = [];
      if (msg.id === 1 && id === 2 && msg.result) continue;
      if (msg.id !== id || pos !== chunk.length) return close();
      pending = null;
      const value = msg.result?.structuredContent;
      if (!value || msg.result.isError) p.reject(new Error("response"));
      else p.resolve(value);
    }
  });
  async function read(job, signal, fresh) {
    signal.throwIfAborted();
    if (closed || pending) throw new Error("transport");
    const messages = [];
    if (id === 1) messages.push({
      id, method:"initialize", params:{
        protocolVersion:"2025-06-18", capabilities:{}, clientInfo:{name,version:"1.0.12"},
      },
    }, {method:"notifications/initialized"});
    messages.push({
      id:++id, method:"tools/call", params:{
        name:"agent_usage_" + job.tool, arguments:job.args,
        ...(["dashboard","session","quota"].includes(job.tool) && { _meta: {
          "io.github.nihaomengi/usage-panel":1,
          // 只由宿主解析亲缘和分页。普通 MCP 客户端仍沿用原有的响应结构与上限。
          "io.github.nihaomengi/conversations":{family:job.family, offset:job.offset},
          ...(fresh && {"io.github.nihaomengi/fresh":1}),
        }}),
      },
    });
    signal.addEventListener("abort",close,{once:true});
    try {
      return await new Promise((resolve,reject)=>{
        pending = { resolve, reject, parts:[], bytes:0 };
        child.stdin.write(messages.map(m=>JSON.stringify({jsonrpc:"2.0",...m})).join("\n")+"\n");
      });
    } finally { signal.removeEventListener("abort",close); }
  }
  return { key, read, close, get closed(){return closed;} };
}

// 每个宿主实例最多保留一个空闲读进程。并发读取分别使用独立通道，退出面板后不再续期。
function ledgerReader() {
  let idle, timer;
  function clear() {
    clearTimeout(timer);
    idle?.close();
    idle = null;
  }
  async function read(exe, key, job, signal, fresh) {
    if (job.scan) return scan(exe,signal);
    if (idle && (idle.key !== key || idle.closed)) clear();
    let current = idle;
    idle = null;
    clearTimeout(timer);
    try {
      let value;
      try {
        if (!current) current = worker(exe,key);
        value = await current.read(job,signal,fresh);
      } catch (e) {
        // 进程可能在复用前被系统关闭。只对断开的只读查询重试一次，绝不重复同步或重试取消。
        if (signal.aborted || e.message !== "transport") throw e;
        current.close();
        current = worker(exe,key);
        value = await current.read(job,signal,true);
      }
      signal.throwIfAborted();
      if (!idle && !current.closed) {
        idle = current;
        current = null;
        timer = setTimeout(clear,75000);
        timer.unref();
      }
      if (job.tool !== "quota") return value;
      // 仅传递计量字段和内置平台的接入提示，不传递凭据、用户标识、备注或平台原始响应。
      const fields = ["source","name","kind","at","used","limit","remaining","amount","amount_unit",
        "unit","reset","expired","disabled","shared","models","recharged","granted"];
      const profiles = ["id","name","kind","note","host","url","saved","legacy","login"];
      const pick = (row, keys) => Object.fromEntries(keys.filter(k=>k in row).map(k=>[k,row[k]]));
      return {items:value.items.map(row=>pick(row,fields)),fx:value.fx,canSave:value.canSave === true,
        accounts:value.accounts?.map(row=>pick(row,profiles))};
    } finally { current?.close(); }
  }
  return {read,clear};
}

// 只缓存完成的用量总览。命中前仍须走宿主鉴权，缓存不会写磁盘或改变 HTTP no-store。
// 时间戳属于实际读取时刻，反复命中不能延长有效期。旧客户端未指定最大年龄时照常直读。
function dashboardCache() {
  const entries = new Map();
  let bytes = 0, revision = 0;
  function drop(key) {
    bytes -= entries.get(key)?.size ?? 0;
    entries.delete(key);
  }
  return {
    clear() {
      revision++;
      entries.clear();
      bytes = 0;
    },
    request(job, exe, header) {
      if (job.tool !== "dashboard" || !/^\d{1,5}$/.test(header ?? "")) return null;
      const age = Math.min(300, Number(header)), now = Date.now() / 1000;
      const key = JSON.stringify([exe, job.args]);
      const old = entries.get(key);
      // 同一查询被强制刷新时，旧的慢响应不得覆盖新值。
      if (old && now >= old.at && now - old.at < age &&
          new Date(now * 1000).toDateString() === new Date(old.at * 1000).toDateString()) {
        entries.delete(key);
        entries.set(key, old);
        return { hit: old.body };
      }
      drop(key);
      const version = revision;
      return {
        save(body, at) {
          if (version !== revision || entries.get(key)?.started > now) return;
          drop(key);
          const size = Buffer.byteLength(body);
          entries.set(key, { body, size, at, started: now });
          bytes += size;
          while (entries.size > 24 || bytes > 12 * 1024 * 1024)
            drop(entries.keys().next().value);
        },
      };
    },
  };
}

export function apply(ctx) {
  ctx.effect(() => {
    const lifetime = new AbortController();
    // 更新器初始化失败也不影响本地账本和日志读取。
    let updates, running = 0, scanning = false;
    try {
      updates = createUpdater({signal:lifetime.signal,
        hotReload:() => harnessReload(ctx, lifetime.signal, () => !running && !scanning),
        home:ctx.get?.("profileContext")?.dir || dataHome(), manager:() => ctx.get?.("pluginManager")});
    } catch { /* 插件残缺或路径不可读时，仅停用更新功能。 */ }
    const rates = dailyRates(lifetime.signal);
    let accountBusy = false;
    const cache = dashboardCache();
    const ledger = ledgerReader();
    const prices = nativePrices(dataHome());
    const localReader = createNative(join(dataHome(), "sessions"), prices);
    const priceNote = watchPrices({signal:lifetime.signal, prices, changed() {
      cache.clear();
      ledger.clear();
    }});
    const tree = createConversationIndex(join(dataHome(), "sessions"));
    async function handler(req, res) {
      const send = (status, doc) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        });
        res.end(typeof doc === "string" ? doc : JSON.stringify(doc));
      };
      if (req.method !== "POST") return send(405, { error: "method" });
      if (!local(req)) return send(403, { error: "local" });
      // 使用 Harness 自身的签名会话校验，仅允许本机浏览器所有者，拒绝 API 代理和远程 Peer。
      const gate = ctx.connection.admit(req);
      if ("rejection" in gate || gate.peer !== ctx.connection.browserPeer)
        return send(403, { error: "login" });
      // Electron 转发 ReadableStream 时可以使用分块传输，读入过程中再次限制总字节数。
      // 云账号可能包含两个长字段。仅专用请求头可以提高上限，且不得复用其他路由。
      const accountHeader = req.headers["x-agent-usage-account"] === "1";
      const limit = accountHeader ? 20480 : 2048;
      if (Number(req.headers["content-length"]) > limit)
        return send(413, { error: "size" });
      let job;
      try {
        const parts = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > limit) return send(413, { error: "size" });
          parts.push(part);
        }
        const input = JSON.parse(Buffer.concat(parts).toString("utf8"));
        if (input?.view === "rates") {
          if (Object.keys(input).length !== 2 || !["latest","refresh"].includes(input.op))
            return send(400,{error:"input"});
          try { return send(200,await rates(input.op === "refresh")); }
          catch { return send(502,{error:"rates"}); }
        }
        if (input?.view === "account") {
          const action = accountRequest(input);
          if (!action || !accountHeader) return send(400,{error:"input"});
          if (accountBusy || running >= 3) return send(429,{error:"busy"});
          accountBusy = true;
          running++;
          try {
            const target = executable();
            const signal = AbortSignal.any([lifetime.signal,AbortSignal.timeout(35000)]);
            if (!target && (action.id !== "deepseek" || action.action !== "once"))
              return send(400,{error:"input"});
            const result = target ? await runAccount(target,action,signal)
              : await oneBalance(action.fields.token,signal);
            if (target && result.ok) ledger.clear();
            return send(200,result);
          } catch (e) {
            return send(502,{error:["401","403"].includes(e.message) ? "credentials" :
              e.message === "429" ? "limited" : "account"});
          } finally { running--; accountBusy = false; }
        }
        if (accountHeader) return send(400,{error:"input"});
        // 复用本机所有者鉴权，更新操作不读取会话，也不占用统计进程或使用查询缓存。
        if (input?.view === "update") {
          if (!updates) return send(503, {error:"updater"});
          const result = await updates(input);
          return result ? send(200, result) : send(400, {error:"input"});
        }
        job = task(input);
      } catch {
        /* 请求体损坏时与不支持的参数使用同一错误，不回显输入。 */
      }
      if (!job) return send(400, { error: "input" });
      let exe, key;
      try {
        exe = executable();
        if (exe) key = ledgerKey(exe);
        else ledger.clear();
      } catch {
        return send(503, { error: "install" });
      }
      const age = req.headers["x-agent-usage-max-age"];
      const lookup = scanning ? null : cache.request(job, key, age);
      if (lookup?.hit) return send(200, lookup.hit);
      if (running >= 3 || (job.scan && scanning)) return send(429, { error: "busy" });
      running++;
      if (job.scan) {
        scanning = true;
        cache.clear();
      }
      const cancel = new AbortController();
      res.on("close", () => cancel.abort());
      const signal = AbortSignal.any([
        lifetime.signal,
        cancel.signal,
        AbortSignal.timeout(job.scan ? 120000 : 30000),
      ]);
      try {
        // 对话合计每次由本机索引解析，刷新后也能包含新建子任务，不接受前端指定任意成员列表。
        let roots;
        if (job.thread) {
          roots = await tree(signal, !Number(age));
          job.family = [job.args.session];
          for (const [ref, root] of roots)
            if (root === job.args.session && ref !== root) job.family.push(ref);
        }
        const data = exe
          ? await ledger.read(exe, key, job, signal, !Number(age))
          : await localReader(job, signal);
        if (job.tool === "dashboard" || job.tool === "session") {
          data.note = [data.note,priceNote(exe)].filter(Boolean).join(" ");
          if (!roots && data.projects?.some(p => p.conversations?.some(s => s.sessionRef)))
            roots = await tree(signal, !Number(age));
          await nameSessions(data, dataHome(), signal, roots);
          if (data.rankings) data.rows = data.rankings[data.dimension];
        }
        const answer = { ...data, engine: exe ? "ledger" : "native" };
        if (lookup) {
          answer.readAt = Date.now() / 1000;
          const body = JSON.stringify(answer);
          if (!signal.aborted && !data.warning) lookup.save(body, answer.readAt);
          send(200, body);
        } else send(200, answer);
      } catch {
        send(502, { error: signal.aborted ? "timeout" : "ledger" });
      } finally {
        running--;
        if (job.scan) scanning = false;
      }
    }
    const unregister = ctx.webServer.register({
      kind: "exact",
      path: route,
      handler,
    });
    return () => {
      lifetime.abort();
      ledger.clear();
      cache.clear();
      unregister();
    };
  }, "Agent Usage · 本地账本");
}
