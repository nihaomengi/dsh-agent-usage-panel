/** 原生 Harness 插件。仅在已有的 webServer 注册一个本机同源端点，不启动额外监听器。 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createNative } from "./native.js";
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

function task(input) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) =>
        !["view", "scope", "days", "dimension", "model", "session"].includes(k),
    )
  )
    return;
  const { view, scope, days, dimension, model, session } = input;
  if (view === "scan") return { scan: true };
  if (!["dsh", "all"].includes(scope)) return;
  if (view === "quota")
    return {
      tool: "quota",
      args: scope === "dsh" ? { provider: "deepseek" } : {},
    };
  if (![1, 7, 30].includes(days) || !dimensions.includes(dimension)) return;
  const args = { days, dimension, limit: 100 };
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
    return { tool: view, args: { ...args, session } };
  }
}

// 只在用户按下“同步日志”时执行原有的本地增量扫描。查询和扫描都不发起额度或模型网络请求。
function run(exe, job, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [job.scan ? "scan" : "mcp"], {
      windowsHide: true,
      shell: false,
      cwd: dirname(exe),
      signal,
      env: { ...process.env, AGENT_USAGE_OFFLINE: "1", PYTHONUTF8: "1" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks = [];
    let bytes = 0;
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.on("data", (part) => {
      bytes += part.length;
      if (bytes <= 4 * 1024 * 1024) chunks.push(part);
      else child.kill();
    });
    child.on("close", (code) => {
      try {
        if (code !== 0 || bytes > 4 * 1024 * 1024) throw new Error("child");
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (job.scan) {
          const sources = JSON.parse(raw);
          const harness = sources.find((s) => s.source === "dsh");
          resolve({
            added: harness?.added ?? 0,
            issues: harness?.issues ?? 0,
            exists: !!harness?.exists,
            total: sources.reduce((a, s) => a + s.added, 0),
            warnings: sources.reduce((a, s) => a + s.issues, 0),
          });
          return;
        }
        const msg = raw
          .split(/\r?\n/)
          .map((line) => JSON.parse(line))
          .find((x) => x.id === 2);
        const value = msg?.result?.structuredContent;
        if (!value || msg.result.isError) throw new Error("response");
        if (job.tool === "quota") {
          // 不向渲染器传递凭据、账号配置、备注、原始接口内容等扩展字段。
          const fields = [
            "source",
            "name",
            "kind",
            "at",
            "used",
            "limit",
            "remaining",
            "unit",
            "reset",
            "expired",
            "disabled",
            "shared",
            "models",
          ];
          resolve({
            items: value.items.map((item) =>
              Object.fromEntries(
                fields.filter((k) => k in item).map((k) => [k, item[k]]),
              ),
            ),
          });
        } else resolve(value);
      } catch (error) {
        reject(error);
      }
    });
    const messages = [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name, version: "1.0.0" },
        },
      },
      { method: "notifications/initialized" },
      {
        id: 2,
        method: "tools/call",
        params: { name: "agent_usage_" + job.tool, arguments: job.args },
      },
    ];
    child.stdin.end(
      job.scan
        ? ""
        : messages
            .map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }))
            .join("\n") + "\n",
    );
  });
}

export function apply(ctx) {
  ctx.effect(() => {
    const lifetime = new AbortController();
    const localReader = createNative(join(dataHome(), "sessions"));
    let running = 0,
      scanning = false;
    async function handler(req, res) {
      const send = (status, doc) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        });
        res.end(JSON.stringify(doc));
      };
      if (req.method !== "POST") return send(405, { error: "method" });
      if (!local(req)) return send(403, { error: "local" });
      // 使用 Harness 自身的签名会话校验，仅允许本机浏览器所有者，拒绝 API 代理和远程 Peer。
      const gate = ctx.connection.admit(req);
      if ("rejection" in gate || gate.peer !== ctx.connection.browserPeer)
        return send(403, { error: "login" });
      // Electron 转发 ReadableStream 时可以使用分块传输，读入过程中再次限制总字节数。
      if (Number(req.headers["content-length"]) > 2048)
        return send(413, { error: "size" });
      let job;
      try {
        const parts = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > 2048) return send(413, { error: "size" });
          parts.push(part);
        }
        job = task(JSON.parse(Buffer.concat(parts).toString("utf8")));
      } catch {
        /* 请求体损坏时与不支持的参数使用同一错误，不回显输入。 */
      }
      if (!job) return send(400, { error: "input" });
      if (running >= 3 || (job.scan && scanning))
        return send(429, { error: "busy" });
      let exe;
      try {
        exe = executable();
      } catch {
        return send(503, { error: "install" });
      }
      running++;
      if (job.scan) scanning = true;
      const cancel = new AbortController();
      res.on("close", () => cancel.abort());
      const signal = AbortSignal.any([
        lifetime.signal,
        cancel.signal,
        AbortSignal.timeout(job.scan ? 120000 : 30000),
      ]);
      try {
        const data = exe
          ? await run(exe, job, signal)
          : await localReader(job, signal);
        send(200, { ...data, engine: exe ? "ledger" : "native" });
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
      unregister();
    };
  }, "Agent Usage · 本地账本");
}
