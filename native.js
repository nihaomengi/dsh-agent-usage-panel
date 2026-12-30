/** 独立模式只流式处理 Harness 会话的计量字段。内存缓存不保存提示、回答、原始会话编号或完整路径。 */
import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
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

// 美元 / 百万 Token，按公开标价做参考估算。https://api-docs.deepseek.com/quick_start/pricing/
// 时段由 UTC 判断。未纳入中国法定节假日与渠道折扣，不把其他平台的同名模型套入官方价格。
function estimate(model, provider, date, input, cache, out) {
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
  const dollars =
    (((input - cache) * rates[0] + cache * rates[1] + out * rates[2]) *
      (peak ? 2 : 1)) /
    1e6;
  return {
    usd: Math.round(dollars * 1e9) / 1e9,
    source: peak ? "API 高峰估算" : "API 空闲估算",
  };
}

// 单个文件独立跟踪 header。派生会话会重复写入父会话历史，不能把旧响应再计一次。
function parseRow(row, ctx) {
  if (row?.type === "session") {
    ctx.id = text(row.id) || ctx.file;
    ctx.project = shortProject(typeof row.cwd === "string" ? row.cwd : "");
    ctx.created = Number(row.createdAt) || 0;
    ctx.seeded = Boolean(row.isSeeded);
    ctx.role = row.parentSession || row.delegationDepth ? "subagent" : "main";
    ctx.model = "";
    return;
  }
  const r = row?.data;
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
  const cost = estimate(model, provider, date, inp, cache, out);
  return {
    uid: hash(provider + "\u001f" + id),
    agent: label,
    provider,
    model,
    project: ctx.project || "未指定项目",
    session: hash([label, provider, sid].join("\u001f")),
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
function finish(s) {
  s.sessions = s.seen.size;
  delete s.seen;
  s.estimated_usd = s.priced_subtotal_usd =
    Math.round(s.priced_subtotal_usd * 1e9) / 1e9;
  return s;
}

// 窗口使用本地自然日，按日历回退可正确跨月及夏令时切换。
function report(rows, job, warning) {
  const { days, model, dimension = "model", session } = job.args;
  const today = new Date(),
    ticks = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    ticks.push(day(d));
  }
  const from = ticks[0],
    to = ticks.at(-1),
    hourly = days === 1;
  const keys = hourly ? Array.from({ length: 24 }, (_, i) => pad(i)) : ticks;
  const buckets = new Map(
    keys.map((k) => [k, { label: k, tokens: 0, usd: 0, records: 0 }]),
  );
  const summary = empty(),
    groups = new Map(),
    items = [];
  for (const r of rows) {
    if (
      r.day < from ||
      r.day > to ||
      (model && model !== r.model) ||
      (session && session !== r.session)
    )
      continue;
    append(summary, r);
    const group = r[dimension];
    if (!groups.has(group)) groups.set(group, empty());
    append(groups.get(group), r);
    const point = buckets.get(hourly ? r.hr : r.day);
    point.tokens += r.tokens;
    point.usd += r.usd;
    point.records++;
    if (session) items.push(r);
  }
  if (session && !summary.records) throw new Error("session");
  const ranking = Array.from(groups, ([label, s]) => ({ label, ...finish(s) }))
    .sort(
      (a, b) =>
        b.priced_subtotal_usd - a.priced_subtotal_usd || b.tokens - a.tokens,
    )
    .slice(0, 100);
  const data = {
    summary: finish(summary),
    from,
    to,
    dimension,
    warning,
    rows: ranking,
    grain: hourly ? "hour" : "day",
    trend: [...buckets.values()],
    note: "按当前 DeepSeek API 美元参考价估算，高峰时段按 UTC 工作日计算，未扣除中国法定节假日，也未计入折扣。其他平台及未知模型不计价。",
  };
  if (session)
    data.items = items
      .sort((a, b) => b.stamp - a.stamp)
      .slice(0, 100)
      .map(
        ({
          stamp,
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
