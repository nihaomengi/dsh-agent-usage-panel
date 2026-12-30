/** 独立模式只流式处理 Harness 会话的计量字段。内存缓存不保存提示、回答、原始会话编号或完整路径。 */
import { createHash } from "node:crypto";
import { lstat, open, opendir, readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { constants, zstdDecompressSync } from "node:zlib";
import { pipeline } from "node:stream/promises";

const label = "DeepSeek Harness";
const hash = (raw) =>
  createHash("sha256").update(raw).digest("hex").slice(0, 12);
const text = (s) =>
  typeof s === "string"
    ? s
        .replace(/[\x00-\x1f]/g, "")
        .trim()
        .slice(0, 160)
    : "";
const number = (v) => (Number.isSafeInteger(v) && v >= 0 && v < 1e12 ? v : 0);
const pad = (n) => String(n).padStart(2, "0");
const day = (d) =>
  [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
const shortProject = (p) =>
  !p
    ? "未指定项目"
    : (text(p.replaceAll("\\", "/").split("/").filter(Boolean).at(-1)) ||
        "项目") +
      " · " +
      hash(p).slice(0, 5);


// 标题仅取 Harness 明确保存的元数据，不回退到对话原文。路径、密钥和内部编号不适合作为显示名。
function displayText(raw) {
  const value = typeof raw === "string" ? raw
    .replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|~\/|(?:^|\s)\/)[^\n，。；！？、"“”'‘’\x60（）()<>《》]+/gi, " ")
    .replace(/\s+/g, " ").trim() : "";
  if (!value || /(?:[\\/]|(?:sk-|ghp_|npm_)[\w-]{8,}|\b(?:token|password|api[_ -]?key)\s*[:=])/i.test(value) ||
    /^(?:[a-f0-9-]{12,}|未指定项目|未指定|未知项目|default-workspace|默认工作区|default workspace|\.{1,2}|[a-z]:)$/i.test(value)) return "";
  return Array.from(value).slice(0, 96).join("");
}
const leafName = (path) => displayText(typeof path === "string" ? path.split(/[\\/]/).filter(Boolean).at(-1) : "");

// 可选投影只读本机小型 JSON。不存在、损坏或被替换为链接时仍使用日志和账本字段。
async function readMeta(file, maxBytes = 256 * 1024) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return;
    return JSON.parse(await readFile(file, "utf8"));
  } catch { return; }
}
// 关联只依据会话头中的 parentSession，绝不靠标题猜测。按文件签名缓存短引用，
// 绑定模式也只需解开首帧，不用为项目栏再扫描数千次请求。
export function createConversationIndex(dir) {
  let saved = new Map(), latest, loaded = 0;
  async function header(file) {
    const handle = await open(file, "r");
    try {
      const input = Buffer.alloc(64 * 1024);
      const {bytesRead} = await handle.read(input, 0, input.length, 0);
      let data = input.subarray(0, bytesRead);
      if (/\.zstd?$/i.test(file)) {
        const n = frameLength(data);
        if (n <= 0) return;
        data = zstdDecompressSync(data.subarray(0,n), {maxOutputLength:1024 * 1024,
          params:{[constants.ZSTD_d_windowLogMax]:25}});
      }
      const end = data.indexOf(10);
      const row = JSON.parse(data.toString("utf8",0,end < 0 ? data.length : end));
      if (row.type !== "session" || !text(row.id)) return;
      return {id:hash(text(row.id)), parent:text(row.parentSession) ? hash(text(row.parentSession)) : ""};
    } finally { await handle.close(); }
  }
  return async (signal, fresh = false) => {
    // 频繁切换项目时不重复枚举目录。手动或定时刷新传入 fresh，始终核对新文件。
    signal.throwIfAborted();
    if (!fresh && latest && performance.now() - loaded < 60_000) return latest;
    const listing = {files:[], issues:0}, next = new Map(), parents = new Map();
    await filesAt(dir,listing,signal);
    for (let i = 0; i < listing.files.length; i += 8) {
      signal.throwIfAborted();
      await Promise.all(listing.files.slice(i,i+8).map(async ({file,signature})=>{
        const key = hash(file), old = saved.get(key);
        try {
          const info = old?.signature === signature ? old.info : await header(file);
          if (info) {
            next.set(key,{signature,info});
            parents.set(info.id,info.parent);
          }
        } catch { signal.throwIfAborted(); } // 文件未完整写入时保留独立会话，下次刷新重试。
      }));
    }
    saved = next;
    const roots = new Map();
    for (const id of parents.keys()) {
      let parent = id;
      const seen = new Set();
      while (parents.get(parent)) {
        // 损坏的循环引用不合并，避免把无关费用算给其他对话。
        if (seen.has(parent)) { parent = id; break; }
        seen.add(parent);
        parent = parents.get(parent);
      }
      roots.set(id,parent);
    }
    latest = roots;
    loaded = performance.now();
    return roots;
  };
}

// 按项目分别折叠子任务。汇总仅相加已计价部分，未定价用量和缺计量记录另计。
// 没有父会话元数据时保留单条入口；同名、跨目录和无会话号的数据均不强行合并。
function foldConversations(project, titles) {
  if (!project.conversations) return;
  const groups = new Map();
  for (const item of project.conversations) {
    const root = item.threadRef;
    delete item.threadRef;
    const key = root || item;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(item);
  }
  project.conversations = Array.from(groups, ([root,parts])=>{
    if (typeof root !== "string" || (parts.length === 1 && !parts[0].subagent)) return parts[0];
    const main = parts.find(s=>!s.subagent);
    const row = {label:root, thread:true, agent:label, parts,
      sessionTitle:titles.get(root)?.sessionTitle || main?.sessionTitle || parts[0].sessionTitle,
      models:[...new Set(parts.flatMap(s=>s.models))].sort(),
      tokens:0, records:0, usd:0, unpriced_tokens:0, unmetered_records:0, last:0};
    for (const part of parts) {
      row.tokens += part.tokens;
      row.records += part.records;
      row.usd += Math.round(part.usd*1e9);
      row.unpriced_tokens += part.unpriced_tokens;
      row.unmetered_records += part.unmetered_records || 0;
      row.last = Math.max(row.last,part.last);
    }
    row.usd /= 1e9;
    return row;
  });
}

export async function nameSessions(data, home, signal, roots = new Map()) {
  const projects = data.projects ?? [], titles = new Map();
  const conversations = projects.flatMap(p => p.conversations ?? []);
  // 排行榜只列前 100 条，左侧目录始终使用完整的项目会话索引。
  const rankings = data.rankings?.session ?? (data.dimension === "session" ? data.rows : []);
  const sessions = [...(rankings || []), ...conversations];
  if (!sessions?.length) return;
  const refs = new Map();
  for (const row of conversations) {
    const root = roots.get(row.sessionRef);
    if (!root) continue;
    row.threadRef = root;
    if (root !== row.sessionRef) row.subagent = true;
    if (!titles.has(root)) {
      const title = {};
      titles.set(root,title);
      refs.set(root,[title]);
    }
  }
  for (const row of sessions) {
    row.projectName = leafName(row.projectName);
    if (row.sessionRef) {
      if (!refs.has(row.sessionRef)) refs.set(row.sessionRef, []);
      refs.get(row.sessionRef).push(row);
      delete row.sessionRef;
    }
  }
  if (!refs.size) return;
  const storage = join(home, "storages"), cache = join(storage, "session_projcache");
  try {
    const dir = await lstat(storage);
    if (!dir.isDirectory() || dir.isSymbolicLink()) return;
    const ws = await readMeta(join(storage, "workspace.json"), 2 * 1024 * 1024);
    // 用明确的工作区名覆盖目录简称；默认工作区优先显示各自的会话标题。
    for (const w of Object.values(ws?.tables?.workspaces ?? {})) {
      if (!Array.isArray(w?.sessionIds)) continue;
      for (const id of w.sessionIds) {
        if (typeof id !== "string") continue;
        for (const row of refs.get(hash(id)) ?? [])
          row.projectName = displayText(w.title) || row.projectName || leafName(w.path);
      }
    }
    const dirStat = await lstat(cache);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
    const reads = [];
    let visited = 0;
    // 兼容分桶和平铺的缓存，只读取当前排行、项目会话及其父对话的元数据。
    async function find(dir, nested) {
      for await (const f of await opendir(dir)) {
        signal.throwIfAborted();
        if (++visited > 8192) return;
        if (f.isSymbolicLink()) continue;
        if (f.isDirectory() && !nested) {
          await find(join(dir, f.name), true);
          continue;
        }
        if (!f.isFile() || !f.name.endsWith(".json")) continue;
        const id = hash(f.name.slice(0, -5)), matching = refs.get(id);
        if (!matching) continue;
        refs.delete(id);
        reads.push(readMeta(join(dir, f.name)).then((entry) => {
          const rows = entry?.record?.rows;
          if (!rows) return;
          for (const row of matching) {
            row.projectName ||= leafName(rows.workingDirectory?.val) || leafName(entry.record.identity?.cwd);
            row.sessionTitle = displayText(rows.title?.val) || row.sessionTitle;
            // 派生会话可能继承同一父标题，使用子任务标签区分并行工作。
            const child = rows.subagent?.val?.identity;
            if (child) {
              row.subagent = true;
              row.taskLabel = displayText(child.label);
            }
          }
        }));
        if (!refs.size) return;
      }
    }
    await find(cache, false);
    await Promise.all(reads);
  } catch { signal.throwIfAborted(); }
  finally { for (const p of projects) foldConversations(p,titles); }
}

// 美元 / 百万 Token，按公开标价做参考估算。https://api-docs.deepseek.com/quick_start/pricing/
// 时段由 UTC 判断。未纳入中国法定节假日与渠道折扣，不把其他平台的同名模型套入官方价格。
function reference(model, provider, date) {
  if (
    !["deepseek", "deepseek-account", "deepseek-api", "deepseek api"].includes(
      provider.toLowerCase(),
    )
  )
    return null;
  const rates = [
    "deepseek-flash",
    "deepseek-v4-flash",
    "deepseek-v4-flash-vision-exp",
  ].includes(model)
    ? [0.15, 0.003, 0.6]
    : model === "deepseek-v4-pro"
      ? [0.66, 0.022, 1.98]
      : null;
  if (!rates) return null;
  const h = date.getUTCHours(),
    d = date.getUTCDay();
  const peak = d >= 1 && d <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
  return { rates, peak };
}

function estimate(model, provider, date, input, cache, writing, out) {
  const quote = reference(model, provider, date);
  if (!quote) return null;
  const {rates, peak} = quote;
  // 单价从每百万 Token 美元换算为每 Token 纳美元。按整纳美元分别计价，
  // 避免用总额减其他分项时出现极小的虚假输出费用。写入沿用普通输入单价。
  const unit = (rate) => Math.round(rate * 1000) * (peak ? 2 : 1);
  const normal = (input - cache - writing) * unit(rates[0]);
  const read = cache * unit(rates[1]), write = writing * unit(rates[0]);
  const output = out * unit(rates[2]);
  return {
    usd: (normal + read + write + output) / 1e9,
    costs: { cost_in: normal / 1e9, cost_read: read / 1e9, cost_write: write / 1e9,
      cost_out: output / 1e9 },
    source: peak ? "API 高峰估算" : "API 空闲估算",
  };
}

// 单个文件独立跟踪 header。派生会话会重复写入父会话历史，不能把旧响应再计一次。
function parseRow(row, ctx) {
  if (row?.type === "session") {
    ctx.id = text(row.id) || ctx.file;
    const cwd = typeof row.cwd === "string" ? row.cwd : "";
    ctx.project = shortProject(cwd);
    ctx.projectId = hash(cwd);
    ctx.created = Number(row.createdAt) || 0;
    ctx.seeded = Boolean(row.isSeeded);
    ctx.role = row.parentSession || row.delegationDepth ? "subagent" : "main";
    ctx.model = "";
    return;
  }
  const r = row?.data;
  if (row?.type === "session/title") {
    if (!ctx.seeded || Number(row.time) >= ctx.created) ctx.title = displayText(r?.title);
    return;
  }
  if (row?.type === "working-directory/change") {
    const dir = typeof r === "string" ? r : r?.cwd;
    if (typeof dir === "string" && dir) {
      ctx.project = shortProject(dir);
      ctx.projectId = hash(dir);
    }
    return;
  }
  if (row?.type === "request/context" || row?.type === "model/selection") {
    if (text(r?.model)) ctx.model = text(r.model);
    return;
  }
  if (row?.type !== "assistant/message" || !r?.usage) return;
  const time = Number(row.time),
    date = new Date(time);
  if (
    !Number.isFinite(date.valueOf()) ||
    time <= 0 ||
    (ctx.seeded && time < ctx.created)
  )
    return;
  const u = r.usage,
    m = r.message,
    source = m?.source;
  const model = text(source?.model) || ctx.model || "未知模型";
  const provider = text(source?.provider) || "未标注平台";
  const sid = ctx.id || ctx.file;
  const id = text(m?.id) || sid + ":" + (row.seq ?? ctx.line);
  // DSH 的 inputTokens 只含未缓存输入。缓存读取、写入各合计一次，推理包含在输出中。
  const cache = number(u.cacheReadTokens),
    writing = number(u.cacheWriteTokens);
  const out = number(u.outputTokens),
    inp = number(u.inputTokens) + cache + writing;
  const tokens = inp + out;
  if (!tokens) return;
  const cost = estimate(model, provider, date, inp, cache, writing, out);
  return {
    uid: hash(provider + "\u001f" + id),
    agent: label,
    provider,
    model,
    project: ctx.project || "未指定项目",
    projectId: ctx.projectId ?? hash(""),
    costs: cost?.costs,
    session: hash([label, provider, sid].join("\u001f")),
    sessionRef: hash(sid),
    role: ctx.role || "main",
    mode: "本机会话",
    stamp: Math.floor(time / 1000),
    day: day(date),
    hr: pad(date.getHours()),
    inp,
    cache,
    writing,
    out,
    tokens,
    reason: Math.min(number(u.reasoningTokens), out),
    status: "ok",
    latency: null,
    usd: cost?.usd ?? 0,
    price_source: cost?.source || "未定价",
    unknown: cost ? 0 : tokens,
  };
}

// Harness 把多个 Zstandard 帧连续追加到同一文件。Node 22 / 24 的流解码会在首帧结束，
// 所以按 RFC 8878 3.1 遍历块头找到真实边界，不在压缩数据里搜索可能碰巧出现的魔数。
function frameLength(buf) {
  if (buf.length < 5) return 0;
  const magic = buf.readUInt32LE(0);
  if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
    if (buf.length < 8) return 0;
    const end = 8 + buf.readUInt32LE(4);
    return buf.length >= end ? -end : 0;
  }
  if (magic !== 0xfd2fb528) throw new Error("frame");
  const flags = buf[4],
    single = !!(flags & 32);
  const dictionary = [0, 1, 2, 4][flags & 3],
    contentSize = [single ? 1 : 0, 2, 4, 8][flags >>> 6];
  let pos = 5 + (single ? 0 : 1) + dictionary + contentSize;
  while (pos + 3 <= buf.length) {
    const block = buf.readUIntLE(pos, 3),
      type = (block >>> 1) & 3;
    if (type === 3) throw new Error("block");
    pos += 3 + (type === 1 ? 1 : block >>> 3);
    if (block & 1) {
      if (flags & 4) pos += 4;
      return pos <= buf.length ? pos : 0;
    }
  }
  return 0;
}

async function* frames(source) {
  let tail = Buffer.alloc(0),
    n = 0;
  for await (const chunk of source) {
    let data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    while (data.length) {
      const bytes = frameLength(data);
      if (!bytes) break;
      if (bytes > 0)
        yield zstdDecompressSync(data.subarray(0, bytes), {
          maxOutputLength: 32 * 1024 * 1024,
          params: { [constants.ZSTD_d_windowLogMax]: 25 },
        });
      data = data.subarray(Math.abs(bytes));
      // 许多短帧会连续触发同步解码，定期让出事件循环供客户端交互和中止处理。
      if (++n % 128 === 0)
        await new Promise((resolve) => setImmediate(resolve));
    }
    if (data.length > 32 * 1024 * 1024) throw new Error("frame size");
    tail = data;
  }
  // 文件还在追加时保留前面的完整记录，不缓存残帧，下一次刷新重读。
  if (tail.length) throw new Error("partial frame");
}

async function readLog(file, signal, remaining) {
  const rows = [],
    ctx = { file: hash(file), line: 0 };
  let issues = 0,
    size = 0,
    skipping = false,
    partial = [];
  // 对超长行和解压总量设上限，跳过异常附件，避免把完整的会话文件载入内存。
  function consume() {
    ctx.line++;
    if (!skipping && size) {
      try {
        const data = Buffer.concat(partial, size).toString("utf8").trim();
        if (data) {
          const item = parseRow(JSON.parse(data), ctx);
          if (item) rows.push(item);
        }
      } catch {
        issues++;
      }
    }
    skipping = false;
    size = 0;
    partial = [];
  }
  try {
    const stream = createReadStream(file);
    const stages = file.endsWith(".jsonl") ? [stream] : [stream, frames];
    await pipeline(
      ...stages,
      async function (source) {
        let expanded = 0;
        for await (const chunk of source) {
          signal.throwIfAborted();
          expanded += chunk.length;
          if (expanded > 512 * 1024 * 1024) throw new Error("size");
          let from = 0;
          while (from < chunk.length) {
            const end = chunk.indexOf(10, from);
            const part = chunk.subarray(from, end < 0 ? chunk.length : end);
            if (!skipping) {
              size += part.length;
              if (size > 16 * 1024 * 1024) {
                issues++;
                skipping = true;
                partial = [];
              } else partial.push(part);
            }
            if (end < 0) break;
            consume();
            if (rows.length >= remaining) throw new Error("limit");
            from = end + 1;
          }
        }
        if (size) consume();
      },
      { signal },
    );
  } catch {
    signal.throwIfAborted();
    issues++;
  }
  // 允许标题事件出现在最后一个计量事件之后，缓存里只存清理后的显示字段。
  if (ctx.title) for (const row of rows) row.sessionTitle = ctx.title;
  return { rows, issues };
}

// 只遍历已知会话目录，忽略符号链接和联接。不读取登录配置、附件数据库或网页缓存。
async function filesAt(dir, listing, signal, depth = 0) {
  if (depth > 10 || listing.files.length >= 4096) {
    listing.issues++;
    return;
  }
  try {
    const stat = await lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    if (depth === 0) listing.exists = true;
    for await (const item of await opendir(dir)) {
      signal.throwIfAborted();
      if (item.isSymbolicLink()) continue;
      const file = join(dir, item.name);
      if (item.isDirectory()) await filesAt(file, listing, signal, depth + 1);
      if (
        item.isFile() &&
        /^session[^/\\]*\.jsonl(?:\.zstd?)?$/i.test(item.name)
      ) {
        try {
          const meta = await lstat(file);
          if (meta.isFile() && !meta.isSymbolicLink())
            listing.files.push({
              file,
              signature: meta.size + ":" + meta.mtimeMs,
              mtime: meta.mtimeMs,
            });
        } catch {
          listing.issues++;
        }
      }
      if (listing.files.length >= 4096) {
        listing.issues++;
        break;
      }
    }
  } catch (e) {
    signal.throwIfAborted();
    if (depth || e.code !== "ENOENT") listing.issues++;
  }
}

function empty() {
  return {
    tokens: 0,
    input: 0,
    cached_input: 0,
    cache_write: 0,
    output: 0,
    reasoning: 0,
    sessions: 0,
    records: 0,
    reported_usd: 0,
    estimated_usd: 0,
    unmetered_records: 0,
    priced_subtotal_usd: 0,
    unpriced_tokens: 0,
    errors: 0,
    first: null,
    last: null,
    seen: new Set(),
  };
}
function append(s, row) {
  s.records++;
  s.tokens += row.tokens;
  s.input += row.inp;
  s.output += row.out;
  s.cached_input += row.cache;
  s.cache_write += row.writing;
  s.reasoning += row.reason;
  s.unpriced_tokens += row.unknown;
  s.priced_subtotal_usd += row.usd;
  s.seen.add(row.session);
  s.first = Math.min(s.first ?? row.stamp, row.stamp);
  s.last = Math.max(s.last ?? row.stamp, row.stamp);
}
// 仅对页面展示的最近请求展开报价，日志缓存中不逐条复制单价表。
function requestPrices(model, provider, stamp) {
  const quote = reference(model, provider, new Date(stamp * 1000));
  if (!quote) return null;
  const {rates:[normal, read, output], peak} = quote;
  return [normal,read,normal,output].map(n=>peak ? n * 2 : n);
}
function finish(s) {
  s.sessions = s.seen.size;
  delete s.seen;
  s.estimated_usd = s.priced_subtotal_usd =
    Math.round(s.priced_subtotal_usd * 1e9) / 1e9;
  return s;
}

// 窗口使用本地自然日，按日历回退可正确跨月及夏令时切换。
function report(rows, job, warning) {
  const { days, model, dimension = "model", session, from_time, to_time } = job.args;
  const start = new Date();
  if (days) start.setDate(start.getDate() - days + 1);
  const from = job.args.from ?? day(start), to = job.args.to ?? day(new Date());
  // ISO 日期在这里仅用于日历差值，事件仍按本机时区归属。跨年长区间按月聚合，与账本一致。
  const first = Date.parse(from);
  const span = (Date.parse(to) - first) / 86400000;
  const hourly = span === 0, monthly = span > 365;
  const keys = hourly
    ? Array.from({ length: 24 }, (_, i) => pad(i))
    : monthly ? [] : Array.from({ length: span + 1 }, (_, i) =>
        new Date(first + i * 86400000).toISOString().slice(0, 10));
  const buckets = new Map(
    keys.map((k) => [k, { label: k, tokens: 0, usd: 0, records: 0, unpriced_tokens: 0 }]),
  );
  const projects = new Map(), family = job.family && new Set(job.family);
  const summary = empty(),
    groups = Object.fromEntries(
      (session ? [dimension] : ["model", "session", "project", "agent", "provider", "role", "mode"])
        .map((kind) => [kind, new Map()]),
    ),
    items = [];
  summary.costs = { cost_in: 0, cost_read: 0, cost_write: 0, cost_out: 0, reported: 0 };
  const kinds = Object.keys(groups);
  for (const r of rows) {
    if (r.day < from || r.day > to) continue;
    // 两端都包含整分钟，跨午夜时只需要检查首日和末日。
    if (from_time && (r.day === from || r.day === to)) {
      const at = r.hr + ":" + pad(new Date(r.stamp * 1000).getMinutes());
      if ((r.day === from && at < from_time) || (r.day === to && at > to_time)) continue;
    }
    // 与账本相同，侧栏按整个时段统计，模型、会话和项目筛选仅作用于右侧内容。
    if (!projects.has(r.projectId)) projects.set(r.projectId, {
      id: r.projectId, name: r.project.replace(/ · [0-9a-f]{5}$/, ""),
      models: new Set(), tokens: 0, usd: 0, unpriced_tokens: 0, last: 0, conversations:new Map(),
    });
    const project = projects.get(r.projectId);
    project.models.add(r.model);
    project.tokens += r.tokens;
    project.usd += r.usd;
    project.unpriced_tokens += r.unknown;
    project.last = Math.max(project.last, r.stamp);
    if (!project.conversations.has(r.session)) project.conversations.set(r.session, {
      label:r.session, sessionRef:r.sessionRef, agent:label, subagent:r.role==="subagent",
      sessionTitle:r.sessionTitle, models:new Set(), records:0, tokens:0, usd:0, unpriced_tokens:0, last:0,
    });
    const item = project.conversations.get(r.session);
    item.tokens += r.tokens;
    item.usd += Math.round(r.usd*1e9);
    item.records++;
    item.unpriced_tokens += r.unknown;
    item.models.add(r.model);
    item.last = Math.max(item.last,r.stamp);
    if ((job.args.project_id && job.args.project_id !== r.projectId) ||
        (model && model !== r.model) ||
        (session && (family ? !family.has(r.sessionRef) : session !== r.session))) continue;
    if (r.costs) for (const [key, value] of Object.entries(r.costs)) summary.costs[key] += value;
    append(summary, r);
    // 同一窗口只走一次日志，维度切换直接取已汇总的表格。
    for (const kind of kinds) {
      const group = r[kind], table = groups[kind];
      if (!table.has(group)) table.set(group, empty());
      const stats = table.get(group);
      if (kind === "session" && (!stats.last || r.stamp >= stats.last)) {
        stats.projectName = displayText(r.project.replace(/ · [0-9a-f]{5}$/, ""));
        stats.sessionTitle = r.sessionTitle;
        stats.sessionRef = r.sessionRef;
        stats.subagent = r.role === "subagent";
      }
      append(stats, r);
    }
    const tick = hourly ? r.hr : monthly ? r.day.slice(0, 7) : r.day;
    if (!buckets.has(tick))
      buckets.set(tick, { label: tick, tokens: 0, usd: 0, records: 0, unpriced_tokens: 0 });
    const point = buckets.get(tick);
    point.tokens += r.tokens;
    point.usd += r.usd;
    point.unpriced_tokens += r.unknown;
    point.records++;
    if (session) items.push(r);
  }
  if (session && !summary.records) throw new Error("session");
  const rankings = {};
  for (const kind of kinds) rankings[kind] = Array.from(groups[kind], ([label, s]) => ({ label, ...finish(s) }))
    .sort(
      (a, b) =>
        b.priced_subtotal_usd - a.priced_subtotal_usd || b.tokens - a.tokens,
    )
    .slice(0, 100);
  const data = {
    summary: finish(summary),
    projects: Array.from(projects.values(), p => ({...p, models:[...p.models].sort(),
      conversations:Array.from(p.conversations.values(), s=>({...s, usd:s.usd/1e9, models:[...s.models].sort()}))})),
    from,
    to,
    dimension,
    warning,
    rows: rankings[dimension],
    ...(!session && { rankings }),
    grain: hourly ? "hour" : monthly ? "month" : "day",
    trend: [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label)),
    note: "按当前 DeepSeek API 美元参考价估算，高峰时段按 UTC 工作日计算，未扣除中国法定节假日，也未计入折扣。其他平台及未知模型不计价。",
  };
  if (session) data.offset = job.offset || 0;
  if (session)
    data.items = items
      .sort((a, b) => b.stamp - a.stamp)
      .slice(data.offset, data.offset + 100)
      .map(
        ({
          stamp,
          provider,
          model,
          role,
          inp,
          cache,
          writing,
          out,
          reason,
          status,
          latency,
          usd,
          price_source,
          unknown,
        }) => ({
          stamp,
          unit_price: requestPrices(model,provider,stamp),
          model,
          role,
          inp,
          cache,
          writing,
          out,
          reason,
          status,
          latency,
          usd,
          price_source,
          unknown,
        }),
      );
  return data;
}

export function createNative(root) {
  let cache = new Map();
  return async function read(job, signal) {
    if (job.tool === "quota") return { items: [] };
    const listing = { files: [], issues: 0, exists: false };
    await filesAt(root, listing, signal);
    const next = new Map(),
      seen = new Map();
    let remaining = 250000;
    for (const { file, signature } of listing.files.sort(
      (a, b) => b.mtime - a.mtime,
    )) {
      signal.throwIfAborted();
      if (remaining <= 0) {
        listing.issues++;
        break;
      }
      const saved = cache.get(file);
      const data =
        !job.scan &&
        saved?.signature === signature &&
        saved.rows.length <= remaining
          ? saved
          : await readLog(file, signal, remaining);
      if (!data.issues) next.set(file, { ...data, signature });
      listing.issues += data.issues;
      remaining -= data.rows.length;
      for (const row of data.rows)
        if (!seen.has(row.uid)) seen.set(row.uid, row);
    }
    signal.throwIfAborted();
    cache = next;
    if (job.scan)
      return {
        total: seen.size,
        warnings: listing.issues,
        exists: listing.exists,
      };
    const warning = listing.issues
      ? "有 " +
        listing.issues +
        " 项日志未完整读取，统计可能不全。请在日志写入结束后重试。"
      : !listing.exists
        ? "还没有本地 Harness 会话目录，产生会话后再刷新。"
        : "";
    return report(seen.values(), job, warning);
  };
}
