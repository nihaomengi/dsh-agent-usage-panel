/** 只访问本插件在 npm 的稳定版。更新与计量查询互相独立，不向外传递任何用量或用户配置。 */
import { createHash, randomUUID, verify } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { gunzipSync } from "node:zlib";

const name = "dsh-agent-usage-panel";
const registry = "https://registry.npmjs.org";
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const day = 86_400_000;
const errors = new Set(["network","signature","digest","invalid","incompatible","write","restore",
  "modified","manual","manager","locked","settings"]);
const receipt = ".agent-usage-link.json";
const paths = ["LICENSE", "README.md", "client.js", "host.js", "native.js", "updater.js",
  "locale/en.json", "locale/zh.json", "package.json", "icon.svg", "cordis.patch.yml"];
// npm 官方注册表公钥，来源 https://registry.npmjs.org/-/npm/v1/keys 。
// 密钥轮换时保持旧版并提示，不能让响应自带的公钥为自身背书。
const npmKey = {
  keyid: "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
  key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==",
};

function ensure(ok, code = "invalid") {
  if (!ok) throw new Error(code);
}

function compare(next, current) {
  const [base, tag] = current.split("-");
  ensure(stable.test(next) && stable.test(base));
  const a = next.split("."), b = base.split(".");
  // 正式版高于同号的 local 预览版。按数字比较，避免把 1.0.10 判成比 1.0.9 旧。
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return Number(a[i]) - Number(b[i]);
  return tag ? 1 : 0;
}

async function download(url, limit, signal, request) {
  const response = await request(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    redirect: "error", credentials: "omit", cache: "no-store",
  });
  ensure(response.ok && response.body, "network");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    ensure(size <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 仅主机端测试可以注入网络和公钥。面板不能指定包名、版本、地址、目标路径或命令。
export async function release(signal, request = fetch, key = npmKey) {
  const raw = await download(registry + "/" + name + "/latest", 256 * 1024, signal, request);
  const {name: id, version, dist, deprecated} = JSON.parse(raw);
  ensure(id === name && typeof version === "string" && stable.test(version) && !deprecated);
  const url = registry + "/" + name + "/-/" + name + "-" + version + ".tgz";
  ensure(dist?.tarball === url && /^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity));
  const signed = Buffer.from(name + "@" + version + ":" + dist.integrity);
  const signature = dist.signatures?.find(s => s.keyid === key.keyid);
  ensure(signature && verify("sha256", signed,
    {key: Buffer.from(key.key, "base64"), type: "spki", format: "der"},
    Buffer.from(signature.sig, "base64")), "signature");
  return {version, async archive() {
    const tar = await download(url, 2 * 1024 * 1024, signal, request);
    ensure("sha512-" + createHash("sha512").update(tar).digest("base64") === dist.integrity, "digest");
    return tar;
  }};
}

// 本插件的 npm 包只有下列小文件。限定标准 tar 的普通文件子集，拒绝软硬链接、
// 扩展路径、重复项、目录跳转和过大的解压内容；只向预设路径写入数据。
function unpack(tar, version, current) {
  const raw = gunzipSync(tar, {maxOutputLength: 4 * 1024 * 1024});
  const files = new Map();
  let at = 0;
  while (raw[at]) {
    const header = raw.subarray(at, at + 512);
    ensure(header.length === 512 && [0,48].includes(header[156]) && !header[345]);
    const field = (from, to) => header.toString("utf8", from, to).split("\0")[0].trimEnd();
    const sum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    ensure(sum === parseInt(field(148,156), 8));
    const path = field(0,100).slice(8);
    ensure(field(0,100) === "package/" + path && paths.includes(path) && !files.has(path));
    const length = field(124,136);
    ensure(/^[0-7]+$/.test(length));
    const size = parseInt(length, 8);
    at += 512;
    ensure(size > 0 && at + size <= raw.length);
    files.set(path, raw.subarray(at, at + size));
    at += Math.ceil(size / 512) * 512;
  }
  ensure(files.size === paths.length && raw.length >= at + 1024 && !raw.subarray(at).some(Boolean));
  const pkg = JSON.parse(files.get("package.json"));
  // 新权限、额外依赖或运行环境变化都需要人工升级，不能静默扩大安装范围。
  ensure(pkg.name === name && pkg.version === version && pkg.type === "module" &&
    !pkg.scripts && !pkg.dependencies && !pkg.optionalDependencies && !pkg.peerDependencies &&
    ["engines","exports","dsh"].every(k => JSON.stringify(pkg[k]) === JSON.stringify(current[k])),
    "incompatible");
  for (const path of ["locale/en.json","locale/zh.json"]) JSON.parse(files.get(path));
  return files;
}

const json = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const hash = data => createHash("sha256").update(data).digest("hex");

// 只有安装器登记过的独立目录可以原地升级。核对原版哈希，保留用户的本地修改和额外文件。
export function linkReceipt(root) {
  const entries = [...readdirSync(root).filter(x => x !== "locale" && x !== receipt),
    ...readdirSync(join(root,"locale")).map(x => "locale/" + x)];
  ensure(entries.length === paths.length && entries.every(x => paths.includes(x)), "modified");
  ensure(lstatSync(join(root,"locale")).isDirectory(), "modified");
  const hashes = {};
  for (const path of paths) {
    const file = join(root, path);
    ensure(lstatSync(file).isFile(), "modified");
    hashes[path] = hash(readFileSync(file));
  }
  return JSON.stringify(hashes);
}

function replaceLinked(root, store, files, version, move) {
  const original = join(root, receipt);
  ensure(lstatSync(original).isFile() && linkReceipt(root) === readFileSync(original, "utf8"), "modified");
  const stage = mkdtempSync(join(store, "stage-"));
  const backup = join(store, "backup-" + version + "-" + Date.now());
  try {
    mkdirSync(join(stage,"locale"));
    for (const [file, data] of files) {
      const to = join(stage, file);
      writeFileSync(to, data, {flag:"wx"});
      ensure(hash(readFileSync(to)) === hash(data), "write");
    }
    writeFileSync(join(stage,receipt), linkReceipt(stage), {flag:"wx"});
    // 同盘改名，只在最后切换插件目录。第二步失败就把整个旧目录放回，不动 Harness 的目录链接。
    move(root, backup);
    try { move(stage, root); }
    catch {
      try { renameSync(backup, root); }
      catch { throw new Error("restore"); }
      throw new Error("write");
    }
  } finally {
    if (existsSync(stage)) rmSync(stage, {recursive:true, force:true});
  }
}

// Harness 负责清理旧实例、重建依赖图和通知已经打开的窗口。不要在插件内执行下载的
// 脚本文本，也不要靠开关整个 profile 或刷新浏览器来模拟热更新。
export function harnessReload(ctx, signal, idle) {
  const get = key => ctx.get?.(key);
  const hmr = get("hmr"), modules = get("clientModules");
  if (!get("profileContext") || typeof hmr?.runExclusive !== "function" ||
      typeof hmr.reconcileProfile !== "function" || typeof modules?.rebuilt !== "function") return null;
  return async (verifyFiles, stateFile) => {
    if (!idle()) return "waiting";
    let entered = false;
    const apply = async () => {
      entered = true;
      if (signal.aborted) return "restart";
      if (!idle()) return "waiting";
      verifyFiles();
      const result = await hmr.reconcileProfile([name]);
      // 成功替换时旧实例的 effect 一定会销毁。单凭 API 返回成功不能判定已加载。
      if (result.restartReason || result.pending?.length || !signal.aborted) return "restart";
      modules.rebuilt(name);
      return "switching";
    };
    try {
      return await hmr.runExclusive(apply);
    } catch (error) {
      // 在上一次热加载中创建的定时器可能继承宿主事务。仅在队列尚未接纳操作时，
      // 通过 Harness 的配置监听重新入队。它会在事务外注册，并报告已有的本插件状态文件。
      // 不修改用户的 profile。已进入的安装尝试无论成功或失败都不能执行第二次。
      if (entered || signal.aborted || error.message !== "HMR transactions cannot be nested" ||
          typeof hmr.watchConfig !== "function") throw error;
      const ready = Promise.withResolvers();
      let failed;
      let active = true;
      const dispose = await hmr.watchConfig(stateFile, async () => {
        if (!active) return;
        active = false;
        try { ready.resolve(await apply()); } catch (e) { failed = e; ready.resolve("restart"); }
      });
      const timer = setTimeout(() => {
        if (active) { active = false; ready.resolve("restart"); }
      }, 10_000);
      timer.unref();
      try {
        const outcome = await ready.promise;
        if (failed) throw failed;
        return outcome;
      } finally { clearTimeout(timer); await dispose(); }
    }
  };
}

// 仅在同一个宿主生命周期中启动一个定时器；时间和选择随安装保存，避免每次切换页面联网。
export function createUpdater({root = import.meta.dirname, home, manager, signal, hotReload,
  request, key, move = renameSync, now = Date.now, schedule = setTimeout}) {
  root = realpathSync(root);
  const current = json(join(root, "package.json"));
  ensure(current.name === name);
  const {version} = current;
  const managed = root.split(sep).includes("node_modules");
  const linked = !managed && basename(root) === name && existsSync(join(root, receipt));
  const store = linked ? join(dirname(root), name + "-updates") : join(home, name + "-updates");
  const stateFile = join(store, "state.json");
  const modes = ["auto","notify","off"];
  let busy = null, timer, error, pending, next = 0;
  let hot, expected;
  const developer = !linked && !managed && existsSync(join(root, ".git"));

  function load() {
    try {
      const state = existsSync(stateFile) ? json(stateFile) : {};
      if (state.mode !== undefined) ensure(modes.includes(state.mode));
      return {
        mode: state.mode ?? (developer ? "off" : linked || managed ? "auto" : "notify"),
        at: Number.isSafeInteger(state.at) ? state.at : 0,
        latest: typeof state.latest === "string" && stable.test(state.latest) ? state.latest : undefined,
        error: errors.has(state.error) ? state.error : undefined,
      };
    } catch { return {mode:"off", at:0, error:"settings"}; }
  }
  function prepare() {
    mkdirSync(store, {recursive:true});
    ensure(lstatSync(store).isDirectory(), "settings");
  }
  function save(state) {
    prepare();
    const temp = join(store, randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(state), {flag:"wx", mode:0o600});
    try { renameSync(temp, stateFile); }
    finally { rmSync(temp, {force:true}); }
  }
  function status() {
    const data = load();
    const delta = data.latest ? compare(data.latest, version) : 0;
    return {...data, version, pending, error:error || data.error, busy:!!busy,
      hot:hot ?? (managed ? "managed" : linked && hotReload?.() ? "ready" : "unsupported"),
      retry:hot === "restart" && linked && !!expected && !!hotReload?.(),
      kind:linked ? "linked" : managed ? "registry" : "manual",
      available:!pending && delta > 0, ahead:delta < 0,
      next: data.mode !== "off" && !pending ? next : 0};
  }
  function due(data) {
    return data.at > 0 && data.at <= now() ? data.at + day : 0;
  }
  function arm() {
    if (pending) return;
    clearTimeout(timer);
    const data = load();
    next = 0;
    // 设置不可写时停止定时任务，避免每 15 秒重复联网；修复权限后可手动检查恢复。
    if (signal.aborted || data.mode === "off" || error === "settings") return;
    // 首次或错过检查时，给宿主的启动和首屏统计留出 15 秒。
    const delay = Math.max(15_000, due(data) - now());
    next = now() + delay;
    timer = schedule(() => run("daily"), delay);
    timer?.unref?.();
  }

  // 等安装响应返回、锁释放后再请求替换。更新期间仍可查询用量，繁忙时最多等两分钟。
  // 不把“已写到磁盘”当作“已生效”，由重新加载的前端和宿主分别报告运行版本。
  function activate() {
    if (!pending || !linked || !expected || signal.aborted ||
        hot === "waiting" || hot === "switching") return;
    const reload = hotReload?.();
    if (!reload) { hot = "restart"; return; }
    hot = "waiting";
    const deadline = now() + 120_000;
    const attempt = async () => {
      if (signal.aborted) return;
      hot = "switching";
      try {
        hot = await reload(() => {
          // 排队时安装目录可能又被替换。只允许刚刚从已签名包中核对过的那组文件。
          ensure(linkReceipt(root) === expected && readFileSync(join(root,receipt),"utf8") === expected, "modified");
        }, stateFile);
        if (hot === "waiting" && now() < deadline && !signal.aborted) {
          timer = schedule(attempt, 1000);
          timer?.unref?.();
        } else if (!signal.aborted) hot = "restart";
      } catch (e) {
        if (e.message === "modified") error = "modified";
        hot = "restart";
      }
    };
    timer = schedule(attempt, 250);
    timer?.unref?.();
  }

  async function perform(op) {
    const before = load();
    if (pending || (op === "daily" && (before.mode === "off" || due(before) > now()))) return;
    let latest = before.latest;
    error = undefined;
    try {
      const target = await release(signal, request, key);
      latest = target.version;
      const shouldInstall = () => op === "install" || (before.mode === "auto" && load().mode === "auto");
      if (!signal.aborted && compare(latest, version) > 0 && shouldInstall()) {
        ensure(linked || managed, "manual");
        const files = unpack(await target.archive(), latest, current);
        ensure(files.get("cordis.patch.yml").equals(readFileSync(join(root,"cordis.patch.yml"))), "incompatible");
        // 查询期间可能关闭了自动安装或卸载了插件，最终写入前再次核对。
        if (signal.aborted || !shouldInstall()) return;
        if (linked) {
          prepare();
          // 另一个宿主可能已在下载期间完成升级。跨进程互斥并复核磁盘版本，防止覆盖。
          const lock = join(store, "install.lock");
          try { mkdirSync(lock); } catch { throw new Error("locked"); }
          try {
            const disk = json(join(root,"package.json")).version;
            if (disk === version) replaceLinked(root, store, files, version, move);
            else ensure(disk === latest, "modified");
          } finally { rmdirSync(lock); }
          expected = JSON.stringify(Object.fromEntries(paths.map(p => [p, hash(files.get(p))])));
        } else {
          // npm 安装由 Harness 维护锁文件、兼容性检查与回退。绝不改写 pnpm 的共享存储。
          const service = manager?.();
          const bundle = (await service?.listBundles())?.find(b => b.name === name);
          ensure(bundle?.update === "registry" && bundle.version === version, "manual");
          if (signal.aborted || !shouldInstall()) return;
          const result = await service.updateBundle(name, latest, {registry});
          ensure(result.step === "install" && ["applied","restart-required"].includes(result.result.application), "manager");
          // npm 来源已由插件管理器执行一次热加载，不重复进入 HMR 队列。
          hot = result.result.application === "applied" && signal.aborted ? "switching" : "restart";
        }
        pending = latest;
      }
    } catch (e) {
      if (signal.aborted) return;
      // 只返回预定义状态码，不把本机路径、异常堆栈或远程响应发给渲染器。
      error = errors.has(e.message) ? e.message : e.code?.startsWith?.("E") ? "write"
          : e instanceof TypeError || e.name === "TimeoutError" ? "network" : "invalid";
    }
    if (!signal.aborted) {
      save({...load(), at:now(), latest, error});
      if (pending && linked) activate();
    }
  }
  async function run(op) {
    if (pending) return status();
    if (!busy) {
      clearTimeout(timer);
      busy = perform(op).catch(() => { error = "settings"; })
        .finally(() => { busy = null; arm(); });
    }
    await busy;
    return status();
  }
  signal.addEventListener("abort", () => clearTimeout(timer), {once:true});
  arm();
  return async input => {
    const {op, mode} = input;
    if (Object.keys(input).some(k => !["view","op","mode"].includes(k))) return null;
    if (op === "mode" && modes.includes(mode)) {
      if (!linked && !managed && mode === "auto") return null;
      try {
        const state = load();
        if (state.error === "settings") delete state.error;
        save({...state, mode});
        error = undefined;
        if (!busy) arm();
      } catch { error = "settings"; }
      return status();
    }
    if (mode !== undefined) return null;
    if (op === "status") return status();
    if (op === "activate" && pending && linked && expected && hotReload?.()) {
      activate();
      return status();
    }
    if (op === "check" || op === "install") return run(op);
    return null;
  };
}
