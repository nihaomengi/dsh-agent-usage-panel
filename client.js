// 使用 Harness 提供的 React 实例注册原生主面板，切换页面时由宿主负责挂载和销毁。
window.__ModuleLoader__.load({
  id: "dsh-agent-usage-panel",
  factory(require) {
    "use strict";
    const { createElement: h, useEffect, useLayoutEffect, useState, useRef, useMemo } = require("react");
    const panel = "dsh-agent-usage-panel";
    // 独立于服务端读到的包版本，用于识别仅更新了前端或仅更新了宿主的情况。
    const clientVersion = "1.0.11";
    function Icon() {
      return h(
        "svg",
        {
          width: 19,
          height: 19,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2.2,
          strokeLinecap: "round",
          "aria-hidden": true,
        },
        h("rect", {
          x: 2.5,
          y: 2.5,
          width: 19,
          height: 19,
          rx: 5,
          strokeWidth: 1.55,
        }),
        h("path", { d: "M7.5 16v-4m4.5 4V7m4.5 9V9.5" }),
      );
    }
    function apply(ctx) {
      ctx.effect?.(() => handoff);
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: panel }, () => h(Panel,{ctx})),
      );
      ctx.slots.inject("sidebar.panellist", () =>
        ctx.slots.register(
          {
            name: "sidebar.panellist",
            id: panel,
            order: 5,
            label: () => "用量分析",
            inject: () => ({ openPanel: () => ctx.layout.selectPanel(panel) }),
          },
          Icon,
        ),
      );
    }

    const views = {
      model: "模型",
      session: "会话",
      project: "项目",
      agent: "Agent",
      provider: "平台",
      role: "角色",
      mode: "模式",
    };
    const metrics = { usd: "费用", tokens: "Token", records: "请求" };
    const errors = {
      install:
        "本机已配置的 Agent Usage 绑定失效，请检查程序位置或移除失效的绑定配置。",
      local: "仅允许在运行 Harness 的这台电脑上打开用量面板。",
      login: "本机 Harness 登录会话不可用，请从已启动的客户端重新打开。",
      credentials: "密钥无效或缺少余额查询权限。",
      limited: "查询过于频繁，请稍后再试。",
      account: "查询未完成，请检查网络、平台权限和本机账本版本。",
      busy: "上次查询还在执行，请稍后再试。",
      timeout: "查询超时，请稍后重试或缩短统计时间。",
      ledger: "无法读取本机账本，或所选会话已变化。请返回并刷新。",
      input: "筛选条件有误，请重新选择。",
      offline: "插件服务未连接，请确认已启用插件并重新打开 Harness。",
    };
    // 格式组合由面板固定指定。整张表复用少量 Intl 实例，不缓存用户的实际数字或文本。
    const formats = new Map();
    function numberText(n, digits, money = false, axis = false) {
      const key = (money ? axis ? "axis" : "price" : "value") + digits;
      if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(money ? "en-US" : "zh-CN", {
        minimumFractionDigits: money && !axis ? 2 : 0, maximumFractionDigits: digits,
      }));
      return formats.get(key).format(n);
    }
    const fmt = (n, digits = 0) => n == null ? "—" : numberText(Number(n), digits);
    const shortTime = new Intl.DateTimeFormat("zh-CN", {
      month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false,
    });
    const clock = new Intl.DateTimeFormat("zh-CN", {
      hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false,
    });
    const when = t => !t ? "—" : shortTime.format(t * 1000);
    const ratio = (a, b) => {
      if (a == null || !b) return "—";
      const pct = 100 * a / b;
      // 接近边界时仍保留可见差异，少量未计价用量不会被四舍五入为全覆盖。
      return pct > 0 && pct < .05 ? "<0.1%" : pct > 99.95 && a < b ? ">99.9%" : fmt(pct,1) + "%";
    };
    const compact = (n) =>
      n >= 1e9 ? fmt(n / 1e9, 2) + "B"
        : n >= 1e6 ? fmt(n / 1e6, 2) + "M"
        : n >= 1e3
          ? fmt(n / 1e3, 1) + "k"
          : fmt(n, 2);
    const el = (cls, ...children) =>
      h("div", { className: "au-" + cls }, ...children);
    const sm = (...children) => h("small", null, ...children);
    const txt = (...children) => h("span", null, ...children);
    const title = (text) => h("h2", null, text);
    const btn = (text, onClick, cls = "", props = {}) =>
      h(
        "button",
        {
          type: "button",
          onClick,
          className: cls ? "au-" + cls : "",
          ...props,
        },
        text,
      );
    function pills(label, items, value, onChange) {
      return h(
        "div",
        { className: "au-pills", role: "group", "aria-label": label },
        ...Object.entries(items).map(([id, label]) =>
          btn(label, () => onChange(id), "", {
            key: id,
            "aria-pressed": String(value) === id,
          }),
        ),
      );
    }
    const localDate = (date) => [
      date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
    function periodText(range) {
      if (!range.from) return range.days === 1 ? "今天" : range.days + " 天";
      const first = range.from, last = range.to;
      if (range.from_time)
        return first + " " + range.from_time + " 至 " +
          (first === last ? "" : last + " ") + range.to_time;
      return first === last ? first : first + " 至 " + last;
    }

    // 表单与已应用的筛选条件分开。编辑和取消都不触发请求，只有提交才替换整个区间。
    function RangeEditor({ range, days, apply, cancel }) {
      const [draft, setDraft] = useState(() => {
        const today = new Date(), start = new Date(today);
        start.setDate(start.getDate() - days + 1);
        return {
          from: range?.from ?? localDate(start), to: range?.to ?? localDate(today),
          from_time: range?.from_time ?? "00:00", to_time: range?.to_time ?? "23:59",
        };
      });
      const [timed, setTimed] = useState(!!range?.from_time);
      const { from, to, from_time, to_time } = draft;
      const error = !from || !to || (timed && (!from_time || !to_time))
        ? "请填写完整的起止时间"
        : ![from, to].every((date) => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date))
          ? "请输入四位年份和有效日期"
          : from > to || (timed && from === to && from_time > to_time)
            ? "结束时间不能早于开始时间" : "";
      const count = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
      const hint = timed ? periodText(draft) + " · 本机时间，含结束分钟"
        : count === 1 ? "按本机时间统计全天" : "共 " + count + " 天，包含开始和结束日期";
      function input(key, type, label) {
        return h("input", {
          type, lang: "zh-CN", value: draft[key], "aria-label": label, required: true,
          onChange: (e) => setDraft({ ...draft, [key]: e.target.value }),
        });
      }
      function endpoint(key, label) {
        return el("endpoint",
          h("b", null, label),
          input(key, "date", label + "日期"),
          timed && input(key + "_time", "time", label + "时间"),
        );
      }
      return h("form", {
        className: "au-card au-range", "aria-label": "自定义时段", noValidate: true,
        onKeyDown: (e) => {
          if (e.key === "Escape") { e.stopPropagation(); cancel(); }
        },
        onSubmit: (e) => {
          e.preventDefault();
          if (!error) apply(timed ? draft : { from, to });
        },
      },
        el("split", title("自定义时段"),
          btn("精确到分钟", () => setTimed(!timed), "time-switch",
            { role: "switch", "aria-checked": timed })),
        el("endpoints", endpoint("from", "开始"), endpoint("to", "结束")),
        el("split",
          error ? h("span", { role: "alert" }, error) : sm(hint),
          el("flex", btn("取消", cancel),
            h("button", { type: "submit", className: "au-primary", disabled: !!error }, "应用时段"))),
      );
    }

    const meter = (percent) =>
      el(
        "bar",
        h("i", { style: { width: Math.min(100, Math.max(0, percent)) + "%" } }),
      );
    async function query(body, signal, maxAge = 0) {
      const response = await fetch("/dsh-agent-usage-panel/v1/query", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Usage": "harness",
          ...(body.view === "account" && {"X-Agent-Usage-Account":"1"}),
          "X-Agent-Usage-Max-Age": String(maxAge),
        },
        body: JSON.stringify(body),
        signal,
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      return value;
    }

    function glyph(name) {
      const path = {
        chevron: "M9 5l7 7-7 7",
        rail: "M4 3h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M9 3v18M5 8h1M5 12h1",
        search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.3 15.3 21 21",
        sort: "M7 20V4M3 8l4-4 4 4M17 4v16m-4-4 4 4 4-4",
        sync: "M12 3v12m-4-4 4 4 4-4M3 15v4q0 2 2 2h14q2 0 2-2v-4",
        refresh: "M19 8A8.5 8.5 0 1 0 20 15M19 3v5h-5",
        update: "M7 17H5.8a4.8 4.8 0 0 1-.6-9.55 7.2 7.2 0 0 1 13.6 1A4.3 4.3 0 0 1 18 17h-1M12 11v10m-3.5-3.5L12 21l3.5-3.5",
        chat: "M6 19l-3 2 1-5a8 8 0 0 1-1.5-5C2.5 6 6.6 3 12 3s9.5 3 9.5 8-4.1 8-9.5 8H6M8 9h8m-8 4h5",
        grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
      };
      return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none",
        stroke: "currentColor", strokeWidth: 1.85, strokeLinecap: "round",
        strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: path[name] }));
    }
    function sortMenu(label, options, value, change) {
      return h("label", { className: "au-sort", title: label + " · " + options[value] },
        glyph("sort"), h("select", {
          "aria-label": label, value, onChange: (e) => change(e.target.value),
        }, ...Object.entries(options).map(([key, text]) => h("option", { value: key }, text))));
    }
    function projectName(name) {
      return !name || /^(未指定项目|未归属|未指定)$/.test(name)
        ? "未归属项目" : /^default-workspace$/i.test(name) ? "默认工作区" : name;
    }
    // 名称相同的项目只加序号作区分；查询依赖短引用，项目路径不会进入浏览器。
    function namedProjects(projects, groups = []) {
      // 绑定版的项目栏只含已计价金额。用同一次查询的项目分组核对未定价量，
      // 必须同时匹配短引用、用量和金额，避免把局部模型统计误用为整个项目的统计。
      const billing = new Map();
      for (const row of groups) {
        const key = row.label.match(/ · ([0-9a-f]{5})$/)?.[1];
        if (key) billing.set(key, billing.has(key) ? null : row);
      }
      const index = new Map(), names = new Map();
      for (const r of projects) {
        const name = projectName(r.name);
        if (!index.has(name)) index.set(name, []);
        index.get(name).push(r.id);
      }
      for (const [name, ids] of index) {
        ids.sort().forEach((id, i) => names.set(id, name + (ids.length > 1 ? " (" + (i+1) + ")" : "")));
      }
      return projects.map(p => {
        const bill = billing.get(p.id.slice(0,5));
        const matches = bill && p.tokens === bill.tokens && p.usd === bill.priced_subtotal_usd;
        return { ...p, name:names.get(p.id),
          unpriced_tokens:p.unpriced_tokens ?? (matches ? bill.unpriced_tokens : null) };
      });
    }
    // 对话的短引用仅用于查询。标题缺失或重名时用时间和序号区分，切换排序不改编号。
    function conversationNames(rows, nested = false) {
      const names = rows.map(row => !row.label ? "未关联对话" : nested && !row.subagent
        ? "仅主对话" : row.taskLabel || row.sessionTitle ||
          (row.subagent ? "子任务" : row.agent && row.agent !== "DeepSeek Harness" ? row.agent : "对话") +
          " · " + when(row.last));
      const count = new Map(), groups = new Map();
      for (const name of names) count.set(name,(count.get(name) || 0) + 1);
      return rows.map((row,i)=>{
        const name = names[i], n = (groups.get(name) || 0) + 1;
        groups.set(name,n);
        return {...row, displayName:count.get(name) === 1 ? name : name + " (" + n + ")",
          parts:row.parts && conversationNames(row.parts,true)};
      });
    }
    function ProjectList({ projects, selected, current, choose, openSession, cash, stale }) {
      const [term, setTerm] = useState(""), [sort, setSort] = useState("usd");
      const [folds, setFolds] = useState({}), [limits,setLimits] = useState({});
      const key = term.trim().toLowerCase();
      const options = { usd: "按费用", tokens: "按 Token", last: "按最近使用", name: "按名称" };
      const compare = (a,b) => sort === "name"
        ? (a.displayName || a.name).localeCompare(b.displayName || b.name, "zh-CN")
        : b[sort] - a[sort] || b.tokens - a.tokens;
      const contains = values => values.some(v => v?.toLowerCase().includes(key));
      const matches = s => contains([s.displayName, s.sessionTitle, s.agent, ...s.models]);
      const directory = useMemo(()=>projects.map(p=>({...p,
        conversations:p.conversations && conversationNames(p.conversations)})),[projects]);
      const visible = directory.filter(p => !key || contains([p.name,...p.models]) ||
        p.conversations?.some(s => matches(s) || s.parts?.some(matches))).sort(compare);
      function disclosure(id, expanded, name) {
        const label = (expanded ? "收起" : "展开") + name;
        return btn(glyph("chevron"), () => setFolds(old=>({...old,[id]:!expanded})),
          "disclose", {"aria-label":label, "aria-expanded":expanded, title:label});
      }
      function conversation(p, row, owner) {
        const nested = !!owner, id = p.id + "/" + (row.label || "none") + (row.thread ? "/all" : "");
        const active = !!current && selected === p.id && current.label === row.label && !!current.thread === !!row.thread;
        const children = row.parts?.filter(s=>s.subagent).length || 0;
        const expanded = folds[id] ?? !!(row.parts && (row.parts.some(part =>
          selected === p.id && part.label === current?.label) || (key && !matches(row) && row.parts.some(matches))));
        const money = amount(row.usd,row.unpriced_tokens,cash,row.unmetered_records);
        const info = [row.displayName, ...(row.models || []), fmt(row.tokens) + " Token",
          fmt(row.records) + " 次请求", money, clockFull(row.last),
          row.unpriced_tokens ? fmt(row.unpriced_tokens) + " Token 未定价" : "",
          !row.label ? "数据源未提供会话编号，无法单独查询" : ""].filter(Boolean).join(" · ");
        const label = nested && !row.subagent ? owner.displayName + " · 仅主对话" : row.displayName;
        return h("div", {key:id + row.agent, className:"au-thread" + (nested ? " au-child" : "")},
          el("thread-row",
            row.parts ? disclosure(id,expanded,row.displayName + "的明细") : el("twig",glyph("chat")),
            h("button", {className:"au-conversation",type:"button",title:info, "aria-pressed":active,
              disabled:!row.label || stale, onClick:()=>openSession(p,row,label)},
              h("b",null,row.displayName),txt(money),
              sm(compact(row.tokens) + " Token · " + fmt(row.records) + " 次请求",
                children > 0 && " · " + children + " 个子任务"),
              sm(when(row.last), row.unpriced_tokens > 0 && row.usd > 0 ? " · 部分计价" :
                nested ? (row.subagent ? " · 子任务" : " · 主对话") :
                row.models.length===1 ? " · " + row.models[0] : " · " + row.models.length + " 个模型"))),
          row.parts && expanded && el("branch", ...row.parts.slice().sort((a,b)=>
            Number(a.subagent) - Number(b.subagent) || compare(a,b)).map(part=>conversation(p,part,row))));
      }
      function item(row) {
        const all = !row.id, list = row.conversations;
        const uncertain = row.tokens > 0 && !row.usd && row.unpriced_tokens == null;
        const partial = row.usd > 0 && row.unpriced_tokens > 0;
        const expanded = !!list?.length && (folds[row.id] ?? (!!key || projects.length === 1 || row.id === selected));
        const children = expanded ? list.filter(s=>!key || contains([row.name]) || matches(s) || s.parts?.some(matches)).sort(compare) : [];
        const max = limits[row.id] ?? 20;
        const project = h("button", {
          type: "button", className: "au-project",
          onClick: () => {
            if (!all) setFolds(old=>({...old,[row.id]:true}));
            choose(all ? undefined : {id:row.id,name:row.name});
          },
          "aria-pressed": row.id === selected && !current, title: row.name + " · " + fmt(row.tokens) + " Token" +
            (uncertain ? " · 请进入项目查看计价情况" : row.unpriced_tokens ? " · 未定价 " + fmt(row.unpriced_tokens) + " Token" : ""),
        }, all ? el("grid-icon",glyph("grid")) : el("folder"),
          el("project-copy", h("b",null,row.name),
            sm((all ? projects.length + " 个项目" : list ? list.length + " 个对话" : row.models.length + " 个模型") +
              " · " + compact(row.tokens) + " Token" + (partial ? " · 部分计价" : ""))),
          txt(uncertain ? "—" : amount(row.usd,row.unpriced_tokens,cash)));
        if (all) return project;
        return h("div",{key:row.id,className:"au-project-group"},
          el("project-row",!!list?.length && disclosure(row.id,expanded,row.name+"的对话"),project),
          expanded && el("thread-list", ...children.slice(0,max).map(s=>conversation(row,s)),
            children.length>max && btn("再显示 " + Math.min(20,children.length-max) + " 个对话",
              ()=>setLimits(old=>({...old,[row.id]:max+20})),"link")));
      }
      return h("aside", {className:"au-rail","aria-label":"项目列表"},
        el("rail-head",
          el("search",glyph("search"),h("input", {
            type:"search",placeholder:"搜索项目、对话或模型","aria-label":"搜索项目、对话或模型",
            value:term,onChange:e=>{setTerm(e.target.value);setFolds({});setLimits({});},
          })),
          sortMenu("项目排序",options,sort,setSort)),
        item({name:"全部项目", tokens:projects.reduce((s,p)=>s+p.tokens,0),
          usd:projects.reduce((s,p)=>s+p.usd,0),unpriced_tokens:projects.every(p=>p.unpriced_tokens != null)
            ? projects.reduce((sum,p)=>sum+p.unpriced_tokens,0) : null}),
        el("split au-rail-label",sm("项目 " + visible.length),sm(options[sort])),
        el("project-list",...visible.map(item),
          !visible.length && el("empty",key ? "没有匹配的项目、对话或模型" : "暂无项目记录")));
    }

    // 费用小计可能只覆盖部分 Token。缺单价或缺用量时不把零小计显示为「免费」。
    function amount(value, unknown, cash, unmetered = 0) {
      if (!value && (unknown || unmetered)) return unknown ? "未定价" : "—";
      return cash(value);
    }
    const countText = (n, exact) => exact ? fmt(n) : compact(n);
    function clockFull(t) {
      if (!t) return "—";
      const d = new Date(t * 1000);
      return localDate(d) + " " + clockText(t);
    }
    const duration = (ms) => ms == null ? "—" : ms >= 1000
      ? fmt(ms / 1000, 3) + " 秒" : fmt(ms, 2) + " ms";
    function Stats({ s, cash, counts }) {
      const stat = (name, value, sub, detail) =>
        h("div", {title:detail}, sm(name), h("strong", null, value), sm(sub));
      const partial = s.unpriced_tokens || s.unmetered_records;
      return el("stats",
        stat(partial ? "已计价小计" : s.reported_usd ? "已计价费用" : "API 估算费用",
          amount(s.priced_subtotal_usd, s.unpriced_tokens, cash, s.unmetered_records),
          partial ? (s.unpriced_tokens ? compact(s.unpriced_tokens) + " Token 未定价" : "部分记录缺用量")
            : s.records ? "每条 " + cash(s.priced_subtotal_usd / s.records) : "暂无记录",
          "平台上报 " + cash(s.reported_usd) + " · 估算 " + cash(s.estimated_usd)),
        stat("总 Token", s.unmetered_records && !s.tokens ? "—" : compact(s.tokens),
          "输出 " + compact(s.output), fmt(s.tokens) + " Token · 输入 " + fmt(s.input) + " · 输出 " + fmt(s.output)),
        stat("缓存命中率", ratio(s.cached_input, s.input),
          "读取 " + compact(s.cached_input), "读取 " + fmt(s.cached_input) + " · 写入 " + fmt(s.cache_write)),
        counts ? stat("对话数", fmt(counts.total), counts.children ?
          (counts.childrenOnly ? "仅 " : "含 ") + fmt(counts.children) + " 个子任务" : "最近 " + when(s.last),
          "最近使用 " + clockFull(s.last)) :
          stat("会话数", fmt(s.sessions), "最近 " + when(s.last), clockFull(s.last)),
        stat("用量记录", fmt(s.records), fmt(s.errors) + " 条失败",
          "平均耗时 " + duration(s.mean_latency_ms)));
    }
    const portions = [
      ["cost_in", "普通输入", "#795de9"], ["cost_read", "缓存读取", "#087ffe"],
      ["cost_write", "缓存写入", "#f6a12b"], ["cost_out", "输出", "#12b5a6"],
      ["reported", "平台上报", "#ea6c98"],
    ];
    function Breakdown({ s, cash }) {
      const [active, setActive] = useState(null);
      const [metric, setMetric] = useState(null);
      const byTokens = (metric ?? (s.priced_subtotal_usd ? "usd" : "tokens")) === "tokens";
      const costs = s.costs ?? { reported: s.reported_usd };
      const parts = (byTokens
        ? tokenParts(s).map(([name, value, color]) => ({id:name, name, value, color}))
        : portions.map(([id, name, color]) => ({ id, name, color, value: costs[id] })))
        .filter((r) => r.value > 0);
      if (!byTokens && !s.costs && s.estimated_usd > 0)
        parts.push({ id: "estimated", name: "估算费用", color: "#087ffe", value: s.estimated_usd });
      const total = parts.reduce((sum, r) => sum + r.value, 0);
      const hovered = parts.find((r) => r.id === active);
      const focus = hovered ??
        parts.reduce((best,r) => r.value > (best?.value || 0) ? r : best, null);
      // 各扇区使用未格式化金额计算比例；上报总价与未定价 Token 不参与估价分摊。
      let offset = 0;
      const arcs = parts.map((r) => {
        const start = offset, pct = 100 * r.value / total;
        offset += pct;
        const length = parts.length === 1 ? 100 : pct - Math.min(.35, pct * .08);
        return h("circle", { key: r.id, cx: 60, cy: 60, r: 50, pathLength: 100,
          stroke: r.color, strokeDasharray: length + " " + (100 - length), strokeDashoffset: -start,
          opacity: hovered && active !== r.id ? .62 : 1, onPointerEnter: () => setActive(r.id) });
      });
      return el("composition", el("split",
        title(byTokens ? "Token 构成" : "费用构成"),
        pills("构成指标", {usd:"费用", tokens:"Token"}, byTokens ? "tokens" : "usd",
          v => {setActive(null);setMetric(v);})),
        h("div", { className: "au-composition-body", onPointerLeave: () => setActive(null) },
          el("ring", h("svg", { viewBox: "0 0 120 120", "aria-hidden": true,
              strokeWidth: 15, fill: "none" },
            !total && h("circle", { cx: 60, cy: 60, r: 50, stroke: "var(--sub)" }), ...arcs),
            el("ring-text", h("b", null, focus ? ratio(focus.value, total) : "—"),
              sm(focus?.name ?? (byTokens ? "暂无用量" : "暂无费用")))),
          el("legend", ...parts.map((r) => h("div", { tabIndex: 0, key: r.id,
            onPointerEnter: () => setActive(r.id), onFocus: () => setActive(r.id),
            onBlur: () => setActive(null), title: r.name + " · " + ratio(r.value, total) +
              (byTokens ? " · " + fmt(r.value) + " Token" : "") },
            h("i", {style:{background:r.color}}), sm(r.name), h("b", null, byTokens ? compact(r.value) : cash(r.value)))),
            !total && sm(byTokens ? "所选时段无 Token 数据" : s.unpriced_tokens ? "暂无可用单价" : "所选时段无计价费用"))));
    }
    // 缓存读、写属于输入，推理属于输出。五个互斥分量相加才是总 Token。
    function tokenParts(s) {
      return [
        ["普通输入", s.input - s.cached_input - s.cache_write, "#795de9"],
        ["缓存读取", s.cached_input, "#087ffe"],
        ["缓存写入", s.cache_write, "#f6a12b"],
        ["其他输出", s.output - s.reasoning, "#12b5a6"],
        ["推理输出", s.reasoning, "#e76e9b"],
      ];
    }
    function facts(name, items, extra) {
      if (!items.some(Boolean) && !extra) return null;
      return el("facts", h("h3", null, name), extra, h("dl", null,
        ...items.filter(Boolean).map(([label, value, color]) =>
          h("div", {key:label},
            h("dt", null, color && h("i", {style:{background:color}}), label),
            h("dd", null, value)))));
    }
    const creditFields = [["workbuddy_credits", "WorkBuddy"], ["trae_credits", "TRAE"], ["qoder_credits", "Qoder"]];
    function credits(s) {
      return creditFields.filter(([key]) => s[key] != null)
        .map(([key, label]) => [label + " 积分", fmt(s[key], 6)]);
    }
    function tokenFacts(s) {
      const parts = tokenParts(s);
      return facts("Token 构成", [
        ...parts.map(([label, n, c]) => [label, fmt(n), c]),
        ["输入合计", fmt(s.input)], ["输出合计", fmt(s.output)],
        ["总计", fmt(s.tokens)],
      ], s.tokens > 0 && h("div", {className:"au-stack", "aria-hidden":true},
        ...parts.map(([name,n,c]) => h("i", {key:name, style:{background:c, width:100*n/s.tokens+"%"},
          title:name + " · " + ratio(n, s.tokens)}))));
    }
    function accounting(s, cash) {
      const unknown = s.unpriced_tokens;
      const full = !unknown && !s.unmetered_records;
      const priced = s.priced_subtotal_usd;
      // 上报总价不可按 Token 占比反推分项。只有当前筛选的实际汇总有分项时才列出。
      return el("details-grid",
        s.unmetered_records && !s.tokens
          ? facts("Token 构成", [["用量状态","来源未提供 Token"]]) : tokenFacts(s),
        facts("费用与计价", [
          ["平台上报", cash(s.reported_usd)], ["估算合计", cash(s.estimated_usd)],
          ...(s.costs && s.estimated_usd > 0 ? portions.slice(0,4).map(([id, label, color]) =>
            ["估算 · " + label, cash(s.costs[id]), color]) : []),
          ["已计价小计", amount(priced, unknown, cash, s.unmetered_records)],
          full && s.tokens > 0 && ["每百万 Token 均费", cash(priced / s.tokens * 1e6)],
          ["已计价 Token 占比", ratio(s.tokens - unknown, s.tokens)],
          unknown > 0 && ["未定价 Token", fmt(unknown)],
          s.unmetered_records > 0 && ["缺少用量", fmt(s.unmetered_records) + " 条"],
          ...credits(s),
        ]),
        facts("请求与时间", [
          ["记录 / 会话", fmt(s.records) + " / " + fmt(s.sessions)],
          ["每条平均 Token", s.records && !s.unmetered_records ? fmt(s.tokens / s.records, 1) : "—"],
          ["每条平均费用", s.records && full ? cash(priced / s.records) : "—"],
          ["缓存命中率", ratio(s.cached_input, s.input)],
          ["失败记录", fmt(s.errors) + " 条"],
          ["平均耗时", duration(s.mean_latency_ms)],
          ["首次", clockFull(s.first)], ["最近", clockFull(s.last)],
        ]));
    }
    function gaps(s) {
      const issues = [];
      if (s.unpriced_tokens)
        issues.push(
          fmt(s.unpriced_tokens) + " Token 未定价，费用小计未包含这部分消耗",
        );
      if (s.unmetered_records)
        issues.push(fmt(s.unmetered_records) + " 条记录未提供 Token");
      for (const [label, n] of credits(s)) issues.push(label + " " + n);
      return issues.length ? el("note au-warn", issues.join(" · ")) : null;
    }
    function trendSeries(data, range) {
      const { grain, trend } = data;
      if (grain === "hour" && range.from_time) {
        const first = Number(range.from_time.slice(0, 2));
        return trend.slice(first, Number(range.to_time.slice(0, 2)) + 1);
      }
      if (grain !== "month" || !trend.length || data.trend_truncated) return trend;
      // 长区间的账本只返回有记录的月份，补齐中间的零值，避免跨年空档被压成一个月。
      const month = (s) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
      const first = month(range.from === "1970-01-01" ? trend[0].label : data.from), last = month(data.to);
      // 超出账本可记录的完整时间跨度时只保留真实月份，避免渲染成千上万个空点。
      if (last - first > (2100 - 1970) * 12) return trend;
      const found = new Map(trend.map((point) => [month(point.label), point]));
      return Array.from({ length: last - first + 1 }, (_, i) => {
        const k = first + i;
        return found.get(k) ?? {
          label: Math.floor(k / 12) + "-" + String(k % 12 + 1).padStart(2, "0"),
          tokens: 0, usd: 0, records: 0,
        };
      });
    }
    // 以日历标签标明首尾的实际分钟，首小时可能只有一分钟的记录。
    function bucketLabel(data, range, p) {
      if (data.grain !== "hour") return p.label;
      const start = range.from_time?.slice(0, 2) === p.label ? range.from_time : p.label + ":00";
      const end = range.to_time?.slice(0, 2) === p.label ? range.to_time : p.label + ":59";
      return start + " – " + end;
    }
    function TimeTable({ data, range, points, cash }) {
      const [sort, setSort] = useState("time");
      const sorted = sort === "time" ? points : [...points].sort((a, b) => b[sort] - a[sort]);
      return el("time-detail", el("split", el("flex", h("h3", null, "时段明细"),
        sm(fmt(points.length) + " 个时段，" + fmt(points.filter(p=>p.records).length) + " 个有记录")),
        sortMenu("时段排序", {time:"按时间",usd:"按费用",tokens:"按 Token",records:"按请求"},sort,setSort)),
        table(["时段", "请求", "总 Token", "Token 占比", "已计价费用", "费用占比",
            ...(data.summary.unpriced_tokens ? ["未定价 Token"] : [])],
          sorted.map(p => [
            bucketLabel(data, range, p), fmt(p.records),
            p.unmetered_records && !p.tokens ? "—" : fmt(p.tokens), ratio(p.tokens, data.summary.tokens),
            amount(p.usd, p.unpriced_tokens, cash, p.unmetered_records),
            ratio(p.usd, data.summary.priced_subtotal_usd),
            ...(data.summary.unpriced_tokens ? [fmt(p.unpriced_tokens ?? (p.records ? null : 0))] : []),
          ])));
    }
    function disclosure(label, expanded, toggle) {
      return btn(h("span", null, label, glyph("chevron")), toggle, "disclosure", { "aria-expanded":expanded });
    }
    function Overview({ data, range, cash }) {
      const [drawer, setDrawer] = useState(null);
      const [choice, setMetric] = useState(null);
      const s = data.summary;
      const dashboard = range.view === "dashboard";
      // 项目目录不按模型裁剪。只在目录和当前汇总覆盖相同记录时，才用它区分主对话与子任务。
      const project = range.project_id ? data.projects?.find(p=>p.id === range.project_id) :
        data.projects?.length === 1 ? data.projects[0] : null;
      const list = project?.conversations;
      const group = range.thread && list?.find(row=>row.thread && row.label === range.session);
      const threads = range.model ? null : group ? [group] : dashboard ? list : null;
      const complete = threads?.length && threads.every(row=>row.label) &&
        threads.reduce((n,row)=>n+row.records,0) === s.records;
      const counts = complete && {
        total:threads.length,
        children:threads.reduce((n,row)=>n+(row.parts?.filter(part=>part.subagent).length || 0),0),
        childrenOnly:!!group && group.parts.every(part=>part.subagent),
      };
      const points = dashboard ? trendSeries(data, range) : [];
      const metric = choice ?? (s.priced_subtotal_usd ? "usd" : "tokens");
      const peak = points.reduce((a, b) => b[metric] > (a?.[metric] ?? 0) ? b : a, null);
      const total = metric === "usd" ? s.priced_subtotal_usd : s[metric];
      const toggle = name => setDrawer(drawer === name ? null : name);
      return el("card au-overview",
        h(Stats, {s, cash, counts}),
        dashboard && el("charts", h(Trend, {data, range, points, cash, metric, setMetric}),
          h(Breakdown, {s, cash})),
        el("split au-inspect",
          peak ? el("peak", sm(metrics[metric] + "峰值"),
            h("b", null, bucketLabel(data, range, peak)),
            txt(metric === "usd" ? cash(peak.usd) : fmt(peak[metric]) + (metric === "tokens" ? " Token" : " 次")),
            sm("占 " + ratio(peak[metric], total))) :
            sm(dashboard ? "此范围暂无" + metrics[metric] + "数据" : "所选会话 · " + fmt(s.records) + " 条记录"),
          el("flex",
            dashboard && points.length > 0 && disclosure("时段明细", drawer === "time", () => toggle("time")),
            disclosure("用量与计价", drawer === "bill", () => toggle("bill")))),
        dashboard && drawer === "time" && h(TimeTable, {data, range, points, cash}),
        drawer === "bill" && accounting(s,cash));
    }
    // 每根柱对应一个实际统计桶，鼠标和键盘都定位在原始统计值上。
    function Trend({ data, range, points, cash, metric, setMetric }) {
      const [active, setActive] = useState(null);
      const heading = { hour: "每小时趋势", day: "每日趋势", month: "每月趋势" }[data.grain] || "用量趋势";
      if (!points.length) return el("trend", title(heading), el("empty", "所选时段没有用量记录"));
      const highest = Math.max(...points.map(p => p[metric])) || 1;
      const unit = 10 ** Math.floor(Math.log10(highest / 3));
      const step = Math.max(metric === "usd" ? 0 : 1, Math.ceil(highest / 3 / unit) * unit);
      const count = points.length;
      const label = (p) => data.grain === "hour"
        ? (range.from_time && p === points[0] ? range.from_time : p.label + ":00")
        : data.grain === "month" ? p.label.replace("-", "/") : p.label.slice(5).replace("-", "/");
      const idx = Math.min(active ?? 0, count - 1), point = points[idx];
      const ticks = Array.from({length: Math.min(count, 7)}, (_, i) =>
        count === 24 ? Math.min(i * 4, 23) : Math.round(i * (count - 1) / Math.min(6, Math.max(1, count - 1))));
      const pct = (i) => ((i + .5) / count * 100) + "%";
      const description = bucketLabel(data, range, point) + " · " +
        amount(point.usd, point.unpriced_tokens, cash, point.unmetered_records) + " · " +
        fmt(point.tokens) + " Token · " + fmt(point.records) + " 次" +
        (point.unpriced_tokens ? " · 未定价 " + fmt(point.unpriced_tokens) + " Token" : "");
      function select(e) {
        const rect = e.currentTarget.getBoundingClientRect();
        setActive(Math.max(0, Math.min(count - 1, Math.floor((e.clientX - rect.left) * count / rect.width))));
      }
      return el("trend", el("split", title(heading), pills("趋势指标", metrics, metric, setMetric)),
        el("chart",
          el("axis", ...[3,2,1,0].map((i) => txt(metric === "usd" ? cash(i * step, true) : compact(i * step)))),
          h("div", {className: "au-columns", tabIndex: 0, role: "slider", "aria-label": heading,
            "aria-valuemin": 1, "aria-valuemax": count, "aria-valuenow": idx + 1, "aria-valuetext": description,
            onPointerMove: select, onClick: select, onPointerLeave: () => setActive(null),
            onFocus: () => setActive(idx), onBlur: () => setActive(null),
            onKeyDown: (e) => {
              const next = { ArrowLeft: idx-1, ArrowRight: idx+1, Home: 0, End: count-1 }[e.key];
              if (next != null) { e.preventDefault(); setActive(Math.min(count-1, Math.max(0, next))); }
            } },
            ...[0, 1, 2].map((i) => h("i", { style: {top: (100*i/3)+"%"} })),
            ...points.map((p, i) => h("div", {key:p.label, className: active != null && idx === i ? "is-active" : "" },
              h("b", {style:{height:(p[metric] * 100 / step / 3) + "%", width: count > 65 ? "90%" : "70%"}}))),
            active != null && h("span", {className:"au-tooltip"}, description)),
          el("x", ...ticks.map(i => h("span", {style:{left:pct(i)}}, label(points[i]))))));
    }

    // 排序和自动刷新会改变行序。用业务标识保留展开项，避免把某一行的详情移到另一行。
    function DataTable({headers, rows, order, change}) {
      const [open, setOpen] = useState(new Set());
      function toggle(key) {
        setOpen(prev => {
          const next = new Set(prev);
          if (!next.delete(key)) next.add(key);
          return next;
        });
      }
      return el("table", h("table", null, h("thead", null,
        h("tr", null, ...headers.map((entry) => {
          const [label, id] = Array.isArray(entry) ? entry : [entry];
          const active = id && order?.key === id;
          return h("th", {scope:"col", key:label,
            "aria-sort":active ? order.desc ? "descending" : "ascending" : undefined},
            id ? btn(label + (active ? order.desc ? " ↓" : " ↑" : ""),
              () => change({key:id,desc:!active || !order.desc}), "sort-heading",
              {"aria-label":"按" + label + "排序"}) : label);
        }))),
        h("tbody", null, ...rows.flatMap((row, i) => {
          const cells = row.cells ?? row;
          const key = row.key ?? i, expanded = open.has(key);
          const head = h("tr", {key, className:expanded ? "au-expanded" : undefined},
            ...cells.map((v,j) => h("td", {key:j}, j || !row.expand ? v :
              el("row-name", btn(glyph("chevron"), () => toggle(key), "reveal", {
                "aria-expanded":expanded, "aria-label":(expanded ? "收起" : "展开") + row.label + "明细",
              }), v))));
          return !row.expand || !expanded ? [head] : [head,
            h("tr", {key:"detail-"+key, className:"au-detail-row"},
              h("td", {colSpan:headers.length}, row.expand()))];
        }))));
    }
    function table(headers, rows, order, change) {
      return h(DataTable, {headers, rows, order, change});
    }
    function rankValue(row, key) {
      if (key === "hit") return row.input ? row.cached_input / row.input : null;
      return row[key];
    }
    // 缺少耗时或没有输入时不推断为零，升序和降序都排到已知数据之后。
    function orderRows(rows, order) {
      return [...rows].sort((a,b) => {
        const x = rankValue(a,order.key), y = rankValue(b,order.key);
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        return (order.desc ? y - x : x - y) || b.tokens - a.tokens;
      });
    }
    function rowFilter(label, term, change) {
      return el("search au-row-filter", glyph("search"), h("input", {
        type:"search", "aria-label":label, placeholder:label,
        value:term, onChange:e => change(e.target.value),
      }));
    }
    // 仅翻译已知枚举，自定义模式和角色保留来源名称。
    function readable(kind, raw) {
      const labels = {
        role:{main:"主会话",subagent:"子会话",assistant:"助手",user:"用户"},
        mode:{normal:"普通",default:"默认",fast:"快速",ultrafast:"极速"},
        status:{ok:"正常",success:"成功",error:"错误",failed:"失败",unmetered:"缺少用量"},
      };
      const values = labels[kind];
      return values && Object.hasOwn(values,raw) ? values[raw] : raw || "—";
    }
    // 短编号只用来查详情。同名项目的不同会话用标题、角色和最近活动时间区分。
    function sessionName(row) {
      return row.displayName || row.taskLabel || row.sessionTitle || row.projectName ||
        (row.agent && row.agent !== "DeepSeek Harness" ? row.agent + " 会话" :
          row.subagent ? "子会话" : "未命名会话");
    }
    function sessionSubtitle(row) {
      const name = sessionName(row);
      return [row.sessionTitle, row.taskLabel, row.projectName].filter((s, i, all) =>
        s && s !== name && all.indexOf(s) === i).join(" · ");
    }
    function sessionMeta(row) {
      const role = row.subagent ? "子会话" :
        row.agent && row.agent !== "DeepSeek Harness" ? row.agent : "主会话";
      return role + " · " + when(row.last);
    }
    function sessionCell(row, selectSession, stale) {
      const name = sessionName(row);
      const subtitle = sessionSubtitle(row);
      return h("div", {className: "au-session-name"},
        /^[a-f0-9]{12}$/.test(row.label)
          ? btn(name + " ›", () => selectSession(row), "link", {
              disabled: stale,
              title: [name, subtitle, sessionMeta(row)].filter(Boolean).join(" · "),
            })
          : h("b", null, name),
        subtitle && h("small", {className: "au-session-title", title: subtitle}, subtitle),
        sm(sessionMeta(row)),
      );
    }
    function Rankings({ data, viewKey, dimension, setDimension, selectSession, selectModel, stale, cash }) {
      const [count, setCount] = useState(8), [term, setTerm] = useState("");
      const [order, setOrder] = useState({key:"priced_subtotal_usd",desc:true});
      const [precise, setPrecise] = useState(false);
      // 定时刷新不重置搜索、排序和已展开的行数。切换查询时不带入其他维度的搜索词。
      useEffect(() => {setCount(8);setTerm("");}, [viewKey,dimension]);
      const bySession = dimension === "session";
      const options = {priced_subtotal_usd:"按费用", tokens:"按 Token", records:"按请求", input:"按输入",
        cached_input:"按缓存读取", output:"按输出",hit:"按命中率",reasoning:"按推理",cache_write:"按缓存写入",
        unpriced_tokens:"按未定价 Token",errors:"按失败数",mean_latency_ms:"按平均耗时",last:"按最近使用"};
      const source = data.rankings?.[dimension] ?? data.rows;
      const display = row => bySession ? sessionName(row) : dimension === "project"
        ? projectName(row.label.replace(/ · [0-9a-f]{5}$/, "")) : readable(dimension,row.label);
      const needle = term.trim().toLowerCase();
      const rows = orderRows(source.filter(r => !needle ||
        [display(r), bySession && sessionSubtitle(r), bySession && sessionMeta(r), !bySession && r.label]
          .some(text => text && text.toLowerCase().includes(needle))), order);
      const headings = [bySession ? "对话 / 项目" : views[dimension], ["输入","input"], ["缓存读取","cached_input"],
        ["输出","output"], ["总 Token","tokens"], ["缓存命中","hit"], ["请求 / 会话","records"],
        ["已计价费用","priced_subtotal_usd"], "费用占比"];
      const numberCell = n => h("span", {title:fmt(n)}, countText(n,precise));
      const total = data.summary.priced_subtotal_usd;
      return el("card au-ranking au-fade",
        el("split", el("flex", title(views[dimension] + "明细"), sm(needle ? rows.length + " / " + source.length : rows.length)),
          el("flex au-rank-actions", pills("明细维度", views, dimension, setDimension),
            sortMenu("排序依据", options, order.key, key => setOrder({key,desc:true})))),
        el("split au-table-tools",
          rowFilter(bySession ? "搜索项目、会话标题或角色" : "搜索" + views[dimension],term,setTerm),
          el("flex", sm(options[order.key] + (order.desc ? " ↓" : " ↑")),
            pills("数字格式", {short:"简写",exact:"完整数字"}, precise?"exact":"short", key=>setPrecise(key==="exact")))),
        !rows.length ? el("empty", needle ? "未找到匹配项，请更换关键词。" : "此范围还没有计量记录，请尝试同步日志或更改统计周期。")
          : h(DataTable, {key:viewKey+dimension, headers:headings, order, change:setOrder,
            rows:rows.slice(0, count).map((r,i) => {
              const label = display(r);
              const name = dimension === "model" && r.label && r.label.length <= 160
                ? btn(label + " ›", () => selectModel(r.label), "link", {disabled:stale,title:"查看该模型的费用构成和会话"}) : txt(label);
              const share = ratio(r.priced_subtotal_usd, total);
              return { key:r.label, label:bySession ? [label,sessionSubtitle(r),when(r.last)].filter(Boolean).join(" ") : label,
                expand:() => accounting(r,cash), cells:[
                  bySession ? sessionCell(r,selectSession,stale) :
                    el("rank-name", h("i", {style:{background:["#087ffe","#10b6a7","#7b60ed","#f2a532","#e4669d"][i%5]}}),name),
                  numberCell(r.input), numberCell(r.cached_input), numberCell(r.output), numberCell(r.tokens),
                  ratio(r.cached_input,r.input), fmt(r.records) + " / " + fmt(r.sessions),
                  h("span", {title:"上报 " + cash(r.reported_usd) + " · 估算 " + cash(r.estimated_usd)},
                    h("b", null, amount(r.priced_subtotal_usd,r.unpriced_tokens,cash,r.unmetered_records)),
                    r.unpriced_tokens ? sm((r.priced_subtotal_usd ? "未定价 " : "") + countText(r.unpriced_tokens,precise) + " Token") : null),
                  el("share", meter(total ? r.priced_subtotal_usd * 100 / total : 0), sm(share)),
                ]};
            })}),
        rows.length > count && btn("显示更多", () => setCount(count + 15), "link"),
        source.length === 100 && sm(" · 仅在费用排名前 100 组中搜索和排序"));
    }
    function requestDetail(r, cash) {
      const tokens = {tokens:r.tokens, input:r.inp, cached_input:r.cache, cache_write:r.writing,
        output:r.out, reasoning:r.reason};
      // 账本给出的单价是每百万 Token 的美元参考价。快速模式可能另有倍率，不用参考价倒算上报账单。
      const reported = r.price_source === "数据源上报";
      const rates = !reported && Array.isArray(r.unit_price) ? r.unit_price : null;
      return el("details-grid",
        r.unmetered ? facts("Token 构成", [["用量状态","来源未提供 Token"]]) : tokenFacts(tokens),
        facts("计价依据", [
          ["已计价费用",amount(r.usd,r.unknown,cash,r.unmetered)],
          r.usd > 0 && ["美元小计", fmt(r.usd,9) + " USD"],
          ["来源",r.price_source || "—"],
          !reported && r.price_day && ["报价日期",r.price_day],
          !reported && r.price_model && r.price_model !== r.model && ["匹配报价",r.price_model],
          !reported && r.price_tier > 0 && ["输入档位","> " + fmt(r.price_tier) + " Token"],
          r.unknown > 0 && ["未定价 Token",fmt(r.unknown)],
          ...(rates ? portions.slice(0,4).map(([,name,color],i)=>[name,cash(rates[i]),color]) : []),
          ...credits({...r,workbuddy_credits:r.credits}),
        ], rates && sm("参考单价按所选币种 / 百万 Token 显示，服务模式可能另有倍率。")),
        facts("请求信息", [
          ["时间",clockFull(r.stamp)],["模型",r.model],["角色",readable("role",r.role)],
          ["状态",readable("status",r.status)],["耗时",duration(r.latency)],
          ["缓存命中率",ratio(r.cache,r.inp)],
        ]));
    }
    function Session({ selected, data, back, cash, jump, loading }) {
      const offset = data.offset || 0, total = data.summary.records, size = 100;
      const pages = Math.ceil(total / size), page = offset / size + 1;
      const pagination = Number.isInteger(data.offset) && pages > 1 && el("thread-paging",
        btn("上一页",()=>jump(offset-size),"link",{disabled:loading || !offset}),
        h("select",{"aria-label":"请求页码",disabled:loading,value:page,onChange:e=>jump((Number(e.target.value)-1)*size)},
          ...Array.from({length:pages},(_,i)=>h("option",{value:i+1,key:i},"第 " + (i+1) + " / " + pages + " 页"))),
        btn("下一页",()=>jump(offset+size),"link",{disabled:loading || page>=pages}));
      const [term, setTerm] = useState("");
      const [order, setOrder] = useState({key:"stamp",desc:true});
      const needle = term.trim().toLowerCase();
      // 同一秒可有多次请求。先按原始顺序区分重复项，排序、搜索时复用单元格和检索文本。
      const prepared = useMemo(() => {
        const seen = new Map();
        return data.items.map(item => {
          const r = {...item, tokens:item.inp + item.out};
          const key = JSON.stringify([r.stamp,r.model,r.role,r.inp,r.out,r.cache,r.writing,r.reason,r.status,r.latency,r.usd]);
          const n = (seen.get(key) ?? 0) + 1;
          seen.set(key,n);
          const at = clockText(r.stamp), role = readable("role",r.role), status = readable("status",r.status);
          return {...r, key:key+n, label:at+" "+r.model+" 请求",
            search:[r.model,role,status,r.price_source,clockFull(r.stamp),r.unknown ? "未定价" : ""].join("\n").toLowerCase(),
            expand:() => requestDetail(r,cash),
            cells:[
              txt(when(r.stamp).slice(0,5),sm(at)), txt(r.model,sm(role)),
              r.unmetered ? "—" : txt(fmt(r.inp),sm(fmt(r.cache))),
              r.unmetered ? "—" : txt(fmt(r.out),sm(fmt(r.reason))),
              r.unmetered ? "—" : txt(fmt(r.tokens),sm(ratio(r.cache,r.inp) + " 命中")),
              duration(r.latency), status,
              txt(h("b",null,amount(r.usd,r.unknown,cash,r.unmetered)),
                sm(r.unknown ? "缺单价 " + fmt(r.unknown) + " Token" : r.price_source || "—")),
            ]};
        });
      }, [data.items,cash]);
      const rows = orderRows(needle ? prepared.filter(r=>r.search.includes(needle)) : prepared,order);
      const options = {stamp:"按时间",usd:"按费用",tokens:"按 Token",latency:"按耗时",
        inp:"按输入",out:"按输出",cache:"按读取",writing:"按写入",reason:"按推理"};
      return el("card au-requests au-fade",
        el("split", title("请求明细"), btn("返回会话列表",back,"link")),
        !selected.displayName && sessionSubtitle(selected) && el("point",sessionSubtitle(selected)),
        el("split", el("point",sm(when(data.summary.first) + " — " + when(data.summary.last)),
          sm(data.offset == null ? "仅列最近 " + fmt(data.items.length) + " / " + fmt(total) + " 条请求" :
            "第 " + fmt(data.items.length ? offset+1 : 0) + "–" + fmt(offset+data.items.length) + " 条，共 " + fmt(total) + " 条请求")),
          pagination),
        data.rows?.length > 0 && h("details",{className:"au-session-models"},
          h("summary",null,"对话内模型用量 · " + data.rows.length + " 个模型"),
          ...data.rows.map(r=>el("split",h("b",null,r.label),sm(fmt(r.records) + " 次请求 · " +
            "输入 " + fmt(r.input) + " · 缓存 " + fmt(r.cached_input) + " · 输出 " + fmt(r.output)),
            txt(fmt(r.tokens) + " Token"),h("b",null,amount(r.priced_subtotal_usd,r.unpriced_tokens,cash,r.unmetered_records))))),
        el("split au-table-tools", rowFilter(pages>1 ? "搜索本页模型、状态或报价来源" : "搜索模型、状态或报价来源",term,setTerm),
          el("flex",sm((needle ? fmt(rows.length) + " 条 · " : "") + options[order.key] + (order.desc ? " ↓" : " ↑")),
            sortMenu("请求排序",options,order.key,key=>setOrder({key,desc:true})))),
        !rows.length ? el("empty","当前请求列表中没有匹配项。") :
          table([["时间","stamp"],"模型 / 角色",["输入 / 缓存读","inp"],["输出 / 推理","out"],
              ["总 Token","tokens"],["耗时","latency"],"状态",["费用 / 来源","usd"]],
            rows,order,setOrder));
    }
    // 平台返回的余额、请求数、积分和百分比有不同语义。只对明确的货币做交叉换算。
    function quantity(n,unit,m) {
      if (n == null) return "—";
      const raw=fmt(n,8)+(unit==="%" ? "%" : unit ? " "+unit : "");
      if (!n || !unit || unit===m.code || !fxCode(unit) || !m.rates[unit]) return raw;
      return raw+" ≈ "+m.cash(n/m.rates[unit]);
    }
    function walletItems(result) {
      if (result?.status !== "ready" || !Array.isArray(result.value) || !Array.isArray(result.bonusWallets)) return null;
      const sums = new Map();
      // 同一账户的不同币种分别核算。钱包缺失与接口明确返回零余额是两种状态。
      for (const [key,rows] of [["recharged",result.value],["granted",result.bonusWallets]]) {
        for (const item of rows) {
          if (!["CNY","USD"].includes(item?.currency) || typeof item.balance !== "string" ||
              !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(item.balance) ||
              !Number.isFinite(Number(item.balance))) return null;
          if (!sums.has(item.currency)) sums.set(item.currency,{unit:item.currency});
          const row=sums.get(item.currency);
          row[key]=(row[key]??0)+Number(item.balance);
        }
      }
      return [...sums.values()].map(row=>({...row,total:(row.recharged??0)+(row.granted??0)}));
    }
    function useHarnessWallet(ctx,active,pulse) {
      const [state,setState]=useState({status:"pending"});
      const [revision,retry]=useState(0);
      const reading=useRef(false);
      useEffect(()=>{
        if (!active) { setState({status:"pending"});return; }
        let current=0,disposed=false;
        const update = async () => {
          const turn=++current;
          reading.current=false;
          const put = value=>{if(!disposed && current===turn)setState(value);};
          try {
            // 使用 Harness 公开的账号扩展和远程服务，绝不读取账号文件、凭据或用户资料。
            const account=ctx.get?.("accountUi");
            const remote=ctx.get?.("remote")?.account ?? ctx.get?.("remote.account");
            const snapshot=account?.getSnapshot?.();
            if (!account) return put({status:"unavailable"});
            if (snapshot?.failed) return put({status:"failed"});
            if (snapshot?.view?.status === "signed-out") return put({status:"signed-out"});
            if (snapshot?.view?.status !== "credential-stored") return put({status:"pending"});
            const prior=walletItems(snapshot.details?.balance);
            if (!remote?.getBalance) return put(prior ? {status:"cached",items:prior} : {status:"unavailable"});
            reading.current=true;
            put({status:"reading",items:prior});
            const client=account.clientMetadata(ctx.get?.("locale")?.getSnapshot?.().active || "zh-CN");
            const reply=await remote.getBalance(client);
            if (account.getSnapshot()?.view?.status !== "credential-stored") return put({status:"signed-out"});
            const items=reply?.ok ? walletItems(reply.value) : null;
            put(items ? {status:"ready",items,at:Date.now()/1000} : {status:"failed"});
          } catch { put({status:"failed"}); }
          finally { if (!disposed && current===turn) reading.current=false; }
        };
        // 切换账号、退出、重载或卸载后，迟到的旧响应不得重新显示前一个人的金额。
        const off=ctx.on?.("account-ui/change",(_s,reset)=>{if(reset && !disposed)void update();});
        const offRefresh=ctx.on?.("account-ui/refresh",update);
        update();
        return ()=>{disposed=true;reading.current=false;off?.();offRefresh?.();};
      },[ctx,active,revision]);
      // 短间隔自动刷新时复用仍在执行的账号查询。不能因前一请求未结束而反复丢弃响应。
      const lastPulse=useRef(pulse);
      useEffect(()=>{
        if (active && lastPulse.current!==pulse && !reading.current) retry(n=>n+1);
        lastPulse.current=pulse;
      },[pulse,active]);
      return {...state,refresh:()=>retry(n=>n+1)};
    }
    function Wallet({wallet:w,money,settings,connect}) {
      const messages = {
        pending:"正在等待 Harness 账号状态…",reading:"正在查询余额…",ready:"已连接",
        cached:"宿主已有快照",unavailable:"当前宿主未开放账号接口",
        "signed-out":"待登录",failed:"未能读取余额",
      };
      return el("card au-wallet",el("split",
        el("flex",el("brand-mark","DS"),el("heading",title("Harness 登录账号"),
          sm("DeepSeek · ",messages[w.status],w.at && " · "+clockText(w.at)))),
        el("flex",btn(w.status==="reading"?"查询中…":"查询账号余额",w.refresh,"link",{disabled:w.status==="reading"}),
          !settings && btn("管理接入",connect,"primary"))),
        w.items?.length ? el("wallet-grid",...w.items.map(q=>el("wallet-value",
          sm("可用余额 · "+q.unit),h("strong",null,quantity(q.total,q.unit,money)),
          el("flex",sm("充值 ",quantity(q.recharged,q.unit,money)),sm("赠送 ",quantity(q.granted,q.unit,money)))))) :
          el("foot",w.status==="signed-out" ? "在 Harness 左下角打开「设置 → 账号」完成登录，返回这里查询。也可以单独接入 API Key。" :
            w.status==="unavailable" ? "可以在接入设置里使用 DeepSeek API Key 单次查询，或在支持账号服务的 Harness 中打开。" :
            w.status==="failed" ? "请检查网络及 Harness 登录状态，或在接入设置里查询 API 余额。" :
            w.status==="ready" || w.status==="cached" ? "平台未返回钱包金额，暂时无法确认余额。" : "正在与本机 Harness 账号服务连接…"),
        el("foot","登录账号和 API Key 可能属于同一账户，余额分开展示，不重复累加。"));
    }

    const deepseek = {id:"deepseek",name:"DeepSeek API",kind:"key",host:"api.deepseek.com",
      url:"https://platform.deepseek.com/api_keys",note:"查询 API 可用余额、充值和赠送金额。"};
    function useAccounts() {
      const [status,set]=useState({}), [once,setOnce]=useState([]);
      const lock=useRef(false);
      async function submit(body,done) {
        if (lock.current) return;
        lock.current=true;
        set({busy:true,id:body.id});
        try {
          const result=await query({view:"account",...body},AbortSignal.timeout(40000));
          if (!result.ok) return set({error:result.error || errors.account,id:body.id});
          if (result.items) setOnce(result.items);
          set({id:body.id,success:body.action==="forget"?"已解除绑定并移除此账号快照。":
            body.action==="save"?"已验证并在本机加密保存。":"余额查询完成。"});
          done(body.action);
        } catch(e) {set({error:errors[e.message] || errors.account,id:body.id});}
        finally {lock.current=false;}
      }
      return {status,once,submit,clear:()=>{if(!lock.current)set({});}};
    }
    function ConnectionForm({row,save,standalone,account,done}) {
      const {status,submit}=account;
      const [mode,setMode]=useState("normal");
      const connected=row.saved || row.legacy, cloud=row.kind==="cloud", google=row.kind==="gemini";
      const manual=row.kind==="manual" || row.kind==="codex";
      const cli=row.kind==="antigravity";
      const tc=["tokenhub","tencent"].includes(row.id);
      const label=cloud ? tc?"SecretId":"Access Key ID" : google ? "OAuth 访问令牌" :
        ["openai","anthropic"].includes(row.id) ? "Admin Key" : row.id==="openrouter"?"Management Key":"API Key";
      function field(name,text,type="password",maxLength=8192) {
        // 凭据仅存在未受控表单里，提交后立即清空，绝不进入 React 状态、视图缓存或热重载交接。
        return h("label",null,sm(text),h("input",{name,type,required:true,autoComplete:"off",maxLength,
          spellCheck:false,placeholder:"输入 "+text,"aria-label":text,disabled:status.busy}));
      }
      const run=(action,fields)=>submit({id:row.id,action,fields},action=>{setMode("normal");done(action);});
      const send=e=>{
        e.preventDefault();
        if (status.busy) return;
        const form=e.currentTarget, fields=Object.fromEntries(new FormData(form));
        for (const key in fields) fields[key]=fields[key].trim();
        // 默认只查一次，除非明确按下保存或更换按钮。
        const action=e.nativeEvent.submitter?.value==="save"?"save":"once";
        form.reset();
        run(action,fields);
      };
      return el("connect-form",
        el("split",title(row.name),row.url?.startsWith("https://") && h("a",{href:row.url,target:"_blank",rel:"noreferrer"},"打开官方平台 ↗")),
        sm(row.note),row.host && sm("查询地址 · "+row.host),
        manual ? el("note",row.kind==="codex"?"登录 Codex 并产生新记录，再在用量页同步日志，查看账号的额度窗口。":
          "此平台仅支持官网查看，可在 Agent Usage 账号中心记录快照。") :
        cli ? el("flex",sm("使用本机 agy 的授权状态"),btn("查询额度",()=>run("query"),"primary",{disabled:status.busy})) :
        mode==="forget" ? el("connect-warning",txt("解除后将移除此平台保存在 Agent Usage 的凭据和账号快照，保留历史用量。"),
          el("flex",btn("取消",()=>setMode("normal")),btn("确认解除",()=>run("forget"),"danger",{disabled:status.busy}))) :
        connected && mode==="normal" ? el("flex",
          btn("查询最新额度",()=>run("query"),"primary",{disabled:status.busy}),
          save && btn("更换凭据",()=>setMode("edit"),"",{disabled:status.busy}),
          row.saved && btn("解除绑定",()=>setMode("forget"),"danger",{disabled:status.busy})) :
        h("form",{onSubmit:send,autoComplete:"off",className:"au-credentials"},
          google && field("project","Google Cloud 项目 ID","text",160),field("token",label),
          cloud && field("secret",tc?"SecretKey":"Secret Access Key"),
          row.id==="tokenhub" && h("label",null,sm("套餐"),h("select",{name:"product"},
            h("option",{value:"personal"},"个人版"),h("option",{value:"personal-hunyuan"},"混元个人版"))),
          el("flex",
            !row.saved && h("button",{type:"submit",value:"once",disabled:status.busy},"仅查询一次"),
            save && h("button",{type:"submit",value:"save",disabled:status.busy,className:"au-primary"},
              row.saved?"验证并更换":"验证并加密保存"),
            connected && btn("取消",()=>setMode("normal"))),
          sm(standalone?"独立模式只在本次面板中显示查询结果，密钥不会保存。":
            "单次查询只保存额度快照。选择加密保存后，验证通过的凭据由 Windows 当前用户保护。")),
        status.busy && h("span",{role:"status"},"正在验证，请稍候…"));
    }
    function Connections({data,account,done}) {
      const [pick,setPick]=useState("deepseek"),[term,setTerm]=useState("");
      const profiles=(data.accounts || [deepseek]).map(p=>p.id==="deepseek"?{...deepseek,...p,name:deepseek.name}:p);
      const visible=profiles.filter(p=>[p.name,p.id,p.host].some(v=>v?.toLowerCase().includes(term.trim().toLowerCase())));
      const row=visible.find(p=>p.id===pick) || visible[0];
      const state=p=>p.saved?"已绑定":p.legacy?"已有配置":p.kind==="manual"?"官网查询":
        p.kind==="codex"?"本机日志":p.kind==="antigravity"?"官方客户端":"待接入";
      return el("card au-connections",el("split",title("平台接入"),sm("已绑定或配置 "+profiles.filter(p=>p.saved||p.legacy).length+" / "+profiles.length)),
        data.engine==="ledger" && !data.accounts ? el("note","请先更新本机 Agent Usage 至支持账号接入的版本。") :
        el("connection-grid",el("platforms",
          profiles.length>1 && el("search",glyph("search"),h("input",{type:"search",placeholder:"搜索平台或域名",
            "aria-label":"搜索接入平台",value:term,disabled:account.status.busy,onChange:e=>{setTerm(e.target.value);account.clear();}})),
          el("platform-list",...visible.map(p=>btn(h("span",null,h("b",null,p.name),sm(state(p))),
            ()=>{setPick(p.id);account.clear();},"platform",{key:p.id,"aria-pressed":p.id===row?.id,disabled:account.status.busy})))),
          row ? h(ConnectionForm,{key:row.id,row,save:data.canSave,standalone:data.engine==="native",account,done}) :
            el("empty","没有匹配的平台")));
    }

    function Quota({ data, money, account, connect, done }) {
      const [scope,setScope]=useState("all");
      const rows=[...account.once,...(data.items || [])];
      const items=scope==="all"?rows:rows.filter(q=>/deepseek/i.test([q.name,q.source,...(q.models||[])].join(" ")));
      const api=data.accounts?.find(a=>a.id==="deepseek");
      const connected=api?.saved || api?.legacy;
      return el("fade", el("card au-quota-header",
        el("split",el("heading",title("平台额度"),sm("余额按原币保留，折算仅供参考。订阅与 API 分开统计。")),
          data.engine==="ledger" && pills("额度范围",{all:"全部平台",dsh:"DeepSeek"},scope,setScope)),
        el("split",el("heading",h("b",null,"DeepSeek API")," ",
          sm(connected?"已接入 · 余额以最近查询为准":rows.some(q=>q.source==="DeepSeek")?"已有快照 · 未绑定":"尚未接入")),
          connected ? btn(account.status.busy?"查询中…":"查询 API 余额",()=>account.submit({id:"deepseek",action:"query"},done),"primary",
            {disabled:account.status.busy}) : btn("连接 API Key",connect,"link"))),
        h("div",{style:{height:12}}),
        items.length ? el("list", ...items.map(q=>{
          // 超过重置点后旧快照不能代表当前余额，也不能假定额度已全部恢复。
          const unavailable = q.disabled || q.expired || (q.reset && q.reset <= Date.now()/1000);
          const used = q.kind === "cost" || (q.remaining == null && q.used != null);
          const v = used ? q.used : q.remaining;
          const label = used ? q.kind === "cost" ? "已用费用" : "已用额度"
            : q.kind === "balance" ? "余额" : q.kind === "budget" ? "剩余预算" : "剩余额度";
          const showRatio = !unavailable && q.limit > 0 && v != null;
          const value = (n,unit) => quantity(n,unit,money);
          return el("card au-quota",
            el("split",h("b",null,q.name),sm(q.shared ? "共享 · " + label : label)),
            h("strong",null,unavailable ? q.disabled ? "已停用" : "已过期" :
              v == null ? "暂无数据" : value(v,q.unit)),
            showRatio && meter(v * 100 / q.limit),
            !unavailable && facts("额度明细",[
              showRatio && q.unit !== "%" && [used ? "已用比例" : "剩余比例",ratio(v,q.limit)],
              q.recharged != null && ["充值余额",value(q.recharged,q.unit)],
              q.granted != null && ["赠送余额",value(q.granted,q.unit)],
              q.amount != null && ["实际剩余",value(q.amount,q.amount_unit)],
              !used && q.used != null && ["已用",value(q.used,q.unit)],
              q.limit != null && ["上限",value(q.limit,q.unit)],
              q.kind === "budget" && q.name === "本月本地预算" && ["统计范围","本月已计价部分，含估算"],
            ].filter(Boolean)),
            q.models?.length > 0 && el("foot",(q.shared ? "以下模型共用，额度不累加" : "适用模型") + " · " + q.models.join("、")),
            facts("快照时间",[["记录于",clockFull(q.at)],["重置时间",q.reset ? clockFull(q.reset) : "未提供"]]));
        })) : el("card au-empty",title("暂无平台额度快照"),sm("接入账号后查询，余额、剩余比例和重置时间会在这里显示。"),el("flex",btn("前往接入设置",connect,"link"))));
    }

    // 刷新间隔和币种偏好与用量、会话记录分开管理。
    const preferenceKey = panel + ".refreshSeconds";
    const defaultSeconds = 60;
    const periods = [15, 30, 60, 120, 300, 600, 1800, 3600, 0];
    function validSeconds(n) {
      return Number.isInteger(n) && n >= 0 && n <= 86400;
    }
    function readFrequency() {
      // 只保存间隔秒数。部分受限窗口禁用本地存储，此时沿用本窗口的选择。
      if (validSeconds(resume.frequency)) return resume.frequency;
      try {
        const stored = window.localStorage.getItem(preferenceKey);
        if (stored !== null && /^\d+$/.test(stored) && validSeconds(Number(stored)))
          return Number(stored);
      } catch { /* 不能读取设置时仍可自动或手动刷新。 */ }
      return defaultSeconds;
    }
    function frequencyLabel(n) {
      if (!n) return "仅手动";
      if (n % 3600 === 0) return n / 3600 + " 小时";
      return n % 60 === 0 ? n / 60 + " 分钟" : n + " 秒";
    }
    function RefreshSettings({ seconds, apply, cancel }) {
      const [value, setValue] = useState(String(seconds || defaultSeconds));
      const n = Number(value);
      const valid = validSeconds(n) && n > 0;
      return h("form", {
        className: "au-card au-frequency-editor", "aria-label": "自定义刷新间隔", noValidate: true,
        onKeyDown: (e) => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } },
        onSubmit: (e) => { e.preventDefault(); if (valid) apply(n); },
      }, el("split", el("flex", title("自动刷新"), txt("每"),
        h("input", { type: "number", min: 1, max: 86400, step: 1, autoFocus: true,
          value, "aria-label": "间隔秒数", onChange: e => setValue(e.target.value) }), txt("秒")),
        el("flex", btn("恢复 1 分钟", () => apply(defaultSeconds), "link"),
          btn("取消", cancel), h("button", {type: "submit", className:"au-primary", disabled:!valid}, "保存"))),
        valid ? sm("仅在面板可见时运行。上次读取完成后再计时，不会重复启动。")
          : h("span", {role:"alert"}, "请输入 1 至 86400 之间的整数秒数"));
    }
    const clockText = at => clock.format(at * 1000);
    // 只在宿主真正卸载客户端插件时交接一次。状态留在当前窗口内存，不写浏览器存储，
    // 最多交接一张可见表，用新宿主的第一次读取重新核对；过期或不兼容时正常冷启动。
    const handoffKey = Symbol.for(panel + ".handoff.v1");
    let previous = window[handoffKey];
    delete window[handoffKey];
    const savedViews = new Map(), resume = {};
    let previousVersion, firstRead = false;
    if (previous && previous.until > Date.now()) {
      previousVersion = previous.version;
      Object.assign(resume, previous.resume);
      if (previous.snapshot) {
        savedViews.set(previous.snapshot.key, previous.snapshot);
        firstRead = true;
      }
    }
    previous = undefined;
    function handoff() {
      const item = {until:Date.now() + 15_000, version:clientVersion, resume,
        snapshot:savedViews.get(resume.key)};
      window[handoffKey] = item;
      setTimeout(() => {
        if (window[handoffKey] === item) delete window[handoffKey];
      }, 15_000);
    }
    const maxViews = 32;
    let generation = 0;
    function remember(snapshot) {
      // 账号状态仅随当前打开的页面存在，返回后重读，不参与用量缓存与跨版本交接。
      if (snapshot.request.view === "quota") return;
      savedViews.delete(snapshot.key);
      savedViews.set(snapshot.key, snapshot);
      if (savedViews.size > maxViews) savedViews.delete(savedViews.keys().next().value);
    }
    function describe(req) {
      const scope = req.scope === "all" ? "全部 Agent" : "DeepSeek Harness";
      if (req.view === "quota") return scope + " · 额度";
      return [scope, periodText(req), req.model,
        req.view === "session" ? "会话明细" : "用量"].filter(Boolean).join(" · ");
    }
    function Placeholder() {
      // 冷启动保留统计卡片和主图的占位，不显示虚构的用量数字。
      return h("div", { className: "au-placeholder", "aria-hidden": true },
        el("metrics", ...Array.from({length: 4}, (_, i) =>
          h("div", {className: "au-metric", key: i}, h("i"), h("i"), h("i")))),
        el("card", h("i"), h("i"), h("i"), h("i")),
      );
    }
    // 页面只向本机宿主读状态。离开面板不取消正在安装的包，定时联网由宿主统一负责。
    function usePluginUpdates() {
      const [state, setState] = useState(null), [working, setWorking] = useState("");
      const running = useRef(false), confirmUntil = useRef(0);
      const mismatch = !!state?.version && state.version !== clientVersion;
      const switching = state?.hot === "switching" || mismatch || state?.error === "unavailable";
      async function act(op = "status", mode) {
        if (running.current) return;
        running.current = true;
        if (op !== "status") setWorking(op);
        try {
          setState(await query({view:"update", op, mode}));
        } catch {
          setState(old => ({...old, error:"unavailable", busy:false}));
        } finally {
          running.current = false;
          setWorking("");
        }
      }
      useEffect(() => {
        // 热切换时路由可能短暂释放。有限重试，只有新旧两侧能对上版本才提示成功。
        if (state?.hot === "waiting" || switching) {
          if (!confirmUntil.current) confirmUntil.current = Date.now() + 12_000;
          if (state?.hot === "waiting" || Date.now() < confirmUntil.current) {
            const timer = setTimeout(() => act(), state?.hot === "waiting" ? 1200 : 750);
            return () => clearTimeout(timer);
          }
        } else confirmUntil.current = 0;
        if (state && !state.busy && (!state.next || state.error === "unavailable")) return;
        // 首屏不等更新状态。只在预计检查完成后或宿主仍在工作时补读一次。
        const wait = !state ? (previousVersion ? 50 : 1500) : state.busy ? 2500 :
          Math.max(20_000, state.next - Date.now() + 2000);
        const timer = setTimeout(() => act(), wait);
        return () => clearTimeout(timer);
      }, [state]);
      return {state, working, act, mismatch, confirming:switching &&
        (!confirmUntil.current || Date.now() < confirmUntil.current)};
    }

    function UpdateSettings({updates, close}) {
      const {state:s, working, act, mismatch, confirming} = updates;
      const applied = previousVersion && previousVersion !== clientVersion && s?.version === clientVersion;
      const busy = !!working || !!s?.busy;
      const modes = {auto:"自动安装", notify:"仅提醒", off:"关闭"};
      if (s?.kind === "manual") delete modes.auto;
      const messages = {
        network:"暂时无法连接 npm，请稍后重试。", signature:"无法验证 npm 签名，已停止更新。",
        digest:"下载文件与签名摘要不一致，已停止更新。", invalid:"更新包格式异常，已停止更新。",
        incompatible:"新版的运行要求或权限有变化，请在插件管理中核对。",
        modified:"检测到安装目录有本地改动，已保留你的文件。",
        manual:"此安装来源需在 Harness 插件管理中更新。",
        manager:"Harness 未完成安装，请查看插件管理中的记录。",
        write:"无法写入新版，请确认文件未被占用后重试。", locked:"其他窗口正在安装，请稍后重试。",
        restore:"恢复旧版遇到问题，请从插件旁的备份目录还原后再重启。",
        settings:"更新设置读写失败，请检查目录权限。", unavailable:"更新服务暂不可用，请重新启动 Harness 后重试。",
      };
      const label = working === "mode" ? "正在保存…" : working === "activate" ? "正在请求热更新…" :
        busy ? "正在检查更新…" : s?.hot === "waiting" ? "已安装新版，正在等待用量任务完成" :
        confirming ? "正在切换插件，等待前后端确认…" :
        mismatch ? "界面与宿主版本不同，请重启 Harness" :
        s?.pending ? "已安装 v" + s.pending + "，重启 Harness 后生效" :
        s?.error ? "更新未完成" : !s?.at ? "尚未检查" : s.available ? "发现新版本" :
        applied ? "已热更新至 v" + clientVersion : s.ahead ? "本机版本较新" : "已是最新版本";
      const description = s?.mode === "off" ? "已关闭定时检查，仍可手动检查。" :
        s?.mode === "notify" ? "每天检查一次，发现新版时在工具栏提醒。" :
        s?.kind === "linked" ? "每天检查一次，安装前自动备份旧版。" :
        "每天检查一次，通过 Harness 插件管理器安装新版。";
      return h("section", {
        className:"au-card au-upgrade", "aria-label":"插件更新设置",
        onKeyDown:e => { if (e.key === "Escape") { e.stopPropagation(); close(); } },
      }, el("split", el("flex", title("插件更新"), h("span", {className:"au-channel"}, "npm 稳定版"),
          s?.hot === "ready" && h("span", {className:"au-channel"}, "支持热更新")),
        el("flex", s?.mode && pills("自动更新", modes, s.mode, mode => {
          if (mode !== s.mode) act("mode", mode);
        }), btn("完成", close, "link"))),
        el("split au-upgrade-body",
          el("upgrade-text",
            h("strong", {role:"status"}, s ? label : "正在读取版本…"),
            s?.version && sm(mismatch ? "界面 v" + clientVersion + "   ·   宿主 v" + s.version :
              "当前 v" + s.version, s.latest && "   ·   稳定版 v" + s.latest),
            !!s && (!!s.at || !!s.next) && el("upgrade-times",
              !!s.at && sm("上次检查 " + clockFull(s.at / 1000)),
              !busy && !!s.next && sm("下次检查 " + clockFull(s.next / 1000))),
            !busy && !confirming && s?.error && h("span", {role:"alert"}, messages[s.error] || "未能完成更新，请稍后重试。")),
          s?.retry && btn("重试热更新", () => act("activate"), "primary", {disabled:busy}),
          !s?.pending && !mismatch && el("flex",
            btn(busy ? "处理中…" : "检查更新", () => act(s?.version ? "check" : "status"),
              s?.available ? "link" : "primary", {disabled:busy || !s}),
            s?.available && s.kind !== "manual" && btn("立即安装", () => act("install"), "primary", {disabled:busy}))),
        s?.mode && sm(description, s.hot === "ready" ? " 空闲时自动切换新版，保留筛选和当前视图。" :
          s.hot === "unsupported" && s.kind === "linked" ? " 当前宿主需重启才能加载新版。" : "",
          " 检查时不上传账本或会话。"));
    }

    // 汇率的方向统一为 1 USD 可兑换多少目标币。仅缓存公开报价及币种偏好，不缓存余额或密钥。
    const fxCode = code => typeof code === "string" && /^[A-Z]{3,8}$/.test(code);
    const fxValue = n => Number.isFinite(n) && n > 0 && n <= 1e14;
    const quoteText = n => n < 1e-9 ? n.toPrecision(5) : fmt(n,12);
    const fxDay = 86400000;
    const popular = ["CNY","USD","EUR","HKD","JPY","GBP","TWD","KRW","SGD","AUD","CAD","CHF"];
    const labels = {CNY:"人民币",USD:"美元",CNH:"离岸人民币",TWD:"新台币",BTC:"比特币",ETH:"以太坊",
      USDT:"泰达币",USDC:"USD Coin",XAU:"黄金",XAG:"白银",XPT:"铂金",XPD:"钯金",XCG:"加勒比盾"};
    const currencyNames = ["zh-CN","en"].map(locale=>new Intl.DisplayNames(locale,{type:"currency",fallback:"none"}));
    const currencyName = (code,i=0) => (!i && labels[code]) ||
      (code.length === 3 && currencyNames[i].of(code)) || code;
    function loadPref(name) {
      try { return JSON.parse(window.localStorage.getItem(panel+"."+name)); } catch { return null; }
    }
    function savePref(name,value) {
      try { window.localStorage.setItem(panel+"."+name,JSON.stringify(value)); }
      catch { /* 禁止本地存储时，本次打开的面板仍保留选择。 */ }
    }
    function validTable(doc) {
      return doc && Number.isFinite(doc.at) && doc.at > 0 && doc.at <= Date.now()+60000 &&
        doc.rates?.USD === 1 && fxValue(doc.rates.CNY) && doc.dates &&
        Object.entries(doc.rates).every(([k,v])=>fxCode(k) && fxValue(v));
    }
    function useMoney(ledgerFx) {
      const [requested,setCode] = useState(()=>{
        const stored = resume.currency || loadPref("currency");
        return fxCode(stored) ? stored : "CNY";
      });
      const [book,setBook] = useState(()=>{
        const table = loadPref("quotes");
        return validTable(table) ? table : null;
      });
      const [overrides,setOverrides] = useState(()=>Object.fromEntries(Object.entries(loadPref("manualFx")||{})
        .filter(([k,v])=>fxCode(k) && k!=="USD" && fxValue(v))));
      const [useLedger,setLedger] = useState(()=>loadPref("useLedgerFx") === true);
      const [pending,setPending] = useState(false), [failed,setFailed] = useState(false);
      const working = useRef(null), lastFx = useRef(null);
      if (fxValue(ledgerFx)) lastFx.current = ledgerFx;
      function refresh(force) {
        if (working.current) return;
        const request = working.current = new AbortController();
        setPending(true);
        query({view:"rates",op:force ? "refresh" : "latest"},request.signal).then(data=>{
          if (!validTable(data)) throw new Error("rates");
          if (request.signal.aborted) return;
          savePref("quotes",data);
          setBook(data);
          setFailed(false);
        }).catch(()=>{if (!request.signal.aborted) setFailed(true);}).finally(()=>{
          if (working.current === request) {working.current = null; setPending(false);}
        });
      }
      useEffect(()=>{
        // 不阻塞账本首屏。每天最多自动拉取一次新表，网络失败后保留旧报价，稍后再试。
        let timer;
        const update = () => {
          clearTimeout(timer);
          if (document.hidden) return;
          const left = (book?.at || 0) + fxDay - Date.now();
          if (left <= 0) refresh(false);
          timer = setTimeout(update,left > 0 ? Math.min(left,fxDay) : 3600000);
        };
        update();
        document.addEventListener("visibilitychange",update);
        return ()=>{ clearTimeout(timer);document.removeEventListener("visibilitychange",update); };
      },[book]);
      useEffect(()=>()=>{working.current?.abort();working.current=null;},[]);
      const ledger = lastFx.current;
      const rates = useMemo(()=>({...book?.rates,USD:1,
        CNY:(useLedger && ledger) || book?.rates.CNY || ledger || 6.8, ...overrides}),[book,ledger,useLedger,overrides]);
      const code = fxValue(rates[requested]) ? requested : "USD", rate = rates[code];
      const symbol = useMemo(()=> {
        if (code === "USD") return "$";
        if (code === "CNY") return "¥";
        if (code.length !== 3) return code+" ";
        const part = new Intl.NumberFormat("zh-CN",{style:"currency",currency:code})
          .formatToParts(1).find(p=>p.type==="currency")?.value;
        return !part || part === code ? code+" " : part;
      },[code]);
      const source = k => overrides[k] ? "自定汇率" :
        k === "USD" ? "计价基准" :
        k === "CNY" && ((useLedger && ledger) || !book?.rates.CNY) ? ledger ? "账本汇率" : "离线参考" :
        "Frankfurter · " + (book?.dates[k] || "日期未知");
      const info = "1 USD ≈ " + quoteText(rate) + " " + code + " · " + source(code);
      const cash = useMemo(()=> (value,axis=false) => {
        if (value == null || !Number.isFinite(value)) return "—";
        const n = value * rate, m = Math.abs(n);
        if (axis && m>=1e4) return symbol + compact(n);
        // 低单价与高面值币种都需要保留微小费用，正值不能被显示成免费。
        if (m && m<1e-9) return symbol + n.toPrecision(3);
        const digits = m && m<.01 ? Math.max(6,4-Math.floor(Math.log10(m))) : m && m<1 && !axis ? 4 : 2;
        return symbol + numberText(n,digits,true,axis);
      },[rate,symbol]);
      function choose(k) {setCode(k);savePref("currency",k);}
      function manual(k,n) {
        if (!fxCode(k) || k==="USD" || (n !== null && !fxValue(n))) return;
        const next = {...overrides};
        if (n === null) delete next[k]; else next[k] = n;
        setOverrides(next);savePref("manualFx",next);
        choose(n !== null || book?.rates[k] || k==="CNY" ? k : "USD");
      }
      function ledgerMode(v) {setLedger(v);savePref("useLedgerFx",v);}
      return {code,requested,cash,info,symbol,rates,book,source,overrides,pending,failed,
        ledger,useLedger,ledgerMode,refresh,choose,manual};
    }

    function FxPicker({money:m,close}) {
      const [filter,setFilter]=useState(""), [target,setTarget]=useState(null), [amount,setAmount]=useState("");
      const dlg=useRef(null),input=useRef(null),list=useRef(null);
      useLayoutEffect(()=>{
        const dialog=dlg.current;
        dialog.showModal();
        input.current?.focus();
        return ()=>dialog.close();
      },[]);
      const key = filter.trim().toUpperCase();
      const codes = useMemo(()=>[...new Set([m.code,...popular,...Object.keys(m.overrides),
        ...Object.keys(m.rates).sort(),...(Intl.supportedValuesOf?.("currency") || [])])],[m.code,m.rates]);
      const assets = new Set("AAVE ADA ALGO APT ARB ATOM AVAX AXS BCH BTC CHZ CRV DAI DOGE DOT ENA ETC ETH FIL HBAR ICP LINK LTC MANA NEAR ONDO POL SHIB SNX SOL SUI TRX UNI USDC USDT XAG XAU XLM XPD XPT XRP XTZ ZEC".split(" "));
      const group=k=>k===m.code || popular.includes(k) && m.rates[k] ? 0 : !m.rates[k] ? 3 : assets.has(k)?2:1;
      const items = codes.filter(k=>k.includes(key) || currencyName(k).includes(key) ||
        currencyName(k,1).toUpperCase().includes(key) || (k==="CNY" && /元|RMB/.test(key))).sort((a,b)=>group(a)-group(b));
      function edit(k) { setTarget(k);setAmount(String(m.overrides[k]??m.rates[k]??"")); }
      const pick = k=>{ if (!m.rates[k]) return edit(k);m.choose(k);close(); };
      const enter = (target||"").trim().toUpperCase(), valid = fxCode(enter) && enter!=="USD" && fxValue(Number(amount));
      const stale = m.book && Date.now()-m.book.at>=fxDay;
      return h("dialog",{ref:dlg,className:"au-currency-dialog","aria-label":"选择显示币种",
        onCancel:e=>{e.preventDefault();close();}, onClick:e=>{if(e.target===dlg.current)close();}},
        el("fx-inner",el("split",title("显示币种"),btn("完成",close,"link")),
          el("fx-summary", el("split",h("b",null,m.code+" · "+currencyName(m.code)),
            btn(m.pending?"更新中…":"更新汇率",()=>m.refresh(true),"link",{disabled:m.pending})),
            sm(m.info),sm(m.failed ? "联网失败，已保留可用汇率，可改用自定汇率。" :
              stale ? "正在使用上次缓存的汇率。" : m.book ? Object.keys(m.book.rates).length+" 个公开报价 · 每天更新" :
              m.pending ? "正在获取公开汇率…" : "可输入自定汇率")),
          el("search",glyph("search"),h("input",{type:"search",ref:input,"aria-label":"搜索币种",
            placeholder:"搜索人民币、日元、EUR…",value:filter,
            onChange:e=>{setFilter(e.target.value);list.current.scrollTop=0;},
            onKeyDown:e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing && items.length)pick(items[0]);}})),
          h("div",{ref:list,className:"au-fx-list"},...items.map((k,i)=>
            h("div",{key:k},(!i || group(items[i-1])!==group(k)) && el("fx-heading",["当前与常用","其他货币","贵金属与数字资产","可手动补充"][group(k)]),
            btn(h("span",null,h("b",null,k),txt(currencyName(k)),
              sm(m.rates[k] ? quoteText(m.rates[k]) : "填入汇率")),()=>pick(k),"fx-row",{
              key:k,"aria-pressed":k===m.code,title:m.rates[k]?m.source(k):"暂无公开报价，手动设置",
              "aria-label":k+" "+currencyName(k)}))),
            !items.length && el("empty",btn("添加自定币种",()=>edit(fxCode(key)?key:""),"link"))),
          m.ledger && !m.overrides.CNY && h("label",{className:"au-ledger"},
            h("input",{type:"checkbox",checked:m.useLedger,onChange:e=>m.ledgerMode(e.target.checked)}),
            "人民币采用账本汇率（"+fmt(m.ledger,8)+"）"),
          el("split",sm("汇率来源 ",h("a",{href:"https://frankfurter.dev/",target:"_blank",rel:"noreferrer"},"Frankfurter")),
            btn("自定汇率",()=>edit(fxCode(key)?key:m.code==="USD"?"CNY":m.code),"link")),
          target!==null && h("form",{className:"au-fx-custom",onSubmit:e=>{
            e.preventDefault();if(valid){m.manual(enter,Number(amount));close();}
          }},el("flex",sm("1 USD ="),
            h("input",{type:"number",step:"any",min:0,placeholder:"汇率","aria-label":"自定汇率数值",value:amount,onChange:e=>setAmount(e.target.value)}),
            h("input",{maxLength:8,placeholder:"代码","aria-label":"自定币种代码",value:target,onChange:e=>setTarget(e.target.value.toUpperCase())})),
            el("split",btn("取消",()=>setTarget(null),"link"),
              m.overrides[enter] && btn("移除自定汇率",()=>{m.manual(enter,null);close();},"link"),
              h("button",{type:"submit",disabled:!valid,className:"au-primary"},"应用汇率")))));
    }

    function Panel({ctx}) {
      const [editUpdates, setEditUpdates] = useState(resume.editUpdates ?? false);
      const updates = usePluginUpdates();
      const notify = updates.state?.pending || updates.state?.available || updates.mismatch;
      const [scope, setScope] = useState(resume.scope ?? "dsh"),
        [days, setDays] = useState(resume.days ?? 7),
        [range, setRange] = useState(resume.range),
        [editing, setEditing] = useState(false),
        [dimension, setDimension] = useState(resume.dimension ?? "model");
      const [project, setProject] = useState(resume.project),
        [editCurrency,setEditCurrency] = useState(false),
        [narrow, setNarrow] = useState(false),
        [folded, setFolded] = useState(resume.folded ?? false),
        [picker, setPicker] = useState(false);
      const [model, setModel] = useState(resume.model),
        [selected, setSelected] = useState(resume.selected),
        [tab, setTab] = useState(resume.tab ?? "dashboard");
      const [frequency, setFrequency] = useState(readFrequency),
        [editFrequency, setEditFrequency] = useState(false);
      const forceRead = useRef(firstRead);
      function changeFrequency(value) {
        if (value === "custom") { setEditFrequency(true); top(); return; }
        const n = Number(value);
        if (!validSeconds(n)) return;
        resume.frequency = n;
        setFrequency(n);
        setEditFrequency(false);
        try { window.localStorage.setItem(preferenceKey, String(n)); }
        catch { setNotice("当前窗口不允许保存设置，刷新间隔仅对本窗口生效。"); }
      }
      const [refetch, setRefetch] = useState(0),
        [result, setResult] = useState(null),
        [pending, setPending] = useState(""),
        [failure, setFailure] = useState(null),
        [legacy, setLegacy] = useState(resume.legacy ?? false);
      const [scanning, setScanning] = useState(false),
        [notice, setNotice] = useState("");
      const page = useRef(null),
        busy = useRef(null);
      const isQuota = tab !== "dashboard", settings = tab === "accounts", sid = selected?.label;
      const accounts = useAccounts();
      const wallet = useHarnessWallet(ctx,isQuota,refetch);
      const today = localDate(new Date());
      const interval = range ?? (typeof days === "string"
        ? {from: days === "month" ? today.slice(0, 7) + "-01" : "1970-01-01", to: today}
        : {days});
      // 新账本和独立模式会一次给出全部维度。老版本仍按当前维度单独请求。
      const request = isQuota
        ? { view: "quota", scope:"all" }
        : {
            view: sid ? "session" : "dashboard",
            scope, ...interval, project_id: project?.id, dimension: legacy && !sid ? dimension : "model",
            model, session: sid, thread:sid && selected.thread || undefined, offset:sid && selected.offset || undefined,
          };
      const key = JSON.stringify(request);
      const now = Date.now() / 1000;
      const cached = savedViews.get(key);
      const sameDay = cached &&
        new Date(cached.at * 1000).toDateString() === new Date().toDateString();
      const lifetime = frequency || defaultSeconds;
      const valid = sameDay && cached.version === generation && now >= cached.at && now - cached.at < lifetime;
      const current = valid ? cached : result?.key === key ? result : null;
      // 重新访问过期的项目时，优先保留该项目自己的旧表，避免显示另一个项目的数据。
      const shown = current || (sameDay ? cached : null) || result;
      const data = shown?.value;
      const stale = !current && !!shown;
      const err = failure?.key === key ? failure.text : "";
      const loading = !err && (!current || pending === key);
      const standalone = data?.engine === "native";
      const money=useMoney(data?.fx);
      const {cash,requested:currency}=money;
      const reload = (invalidate) => {
        if (invalidate) generation++;
        forceRead.current = true;
        setPending(key);
        setFailure(null);
        setRefetch((v) => v + 1);
      };
      const top = () => page.current?.scrollTo({ top: 0 });
      function changePeriod(value) {
        setEditing(false);
        setSelected(undefined);
        setRange(typeof value === "object" ? value : undefined);
        if (typeof value !== "object") setDays(value);
        top();
      }
      const reset = () => {
        setSelected(undefined);
        setModel(undefined);
        setNotice("");
      };
      useLayoutEffect(() => {
        firstRead = false;
        Object.assign(resume, { key, editUpdates, scope, days, range, dimension, model, selected, tab, legacy, project, currency, folded });
      }, [key, editUpdates, scope, days, range, dimension, model, selected, tab, legacy, project, currency, folded]);
      useLayoutEffect(() => {
        const node = page.current;
        // Harness 侧栏本身也能调整宽度，因此按面板实际宽度切换项目栏布局。
        const resize = () => setNarrow(node.clientWidth < 960);
        const observer = new ResizeObserver(resize);
        observer.observe(node);
        resize();
        node.scrollTop = resume.scrollTop ?? 0;
        return () => {
          observer.disconnect();
          resume.scrollTop = node.scrollTop;
        };
      }, []);
      // 仅在筛选变化或刷新触发时发请求。命中缓存不会改变原本的更新时间。
      useEffect(() => {
        setFailure(null);
        const force = forceRead.current;
        forceRead.current = false;
        // 侧栏切回时，超时的旧表先交给下方定时器补刷。绑定模式因此也会增量入账，
        // 不会先读取一次旧账本，再等一个完整周期才看到新日志。
        const resumeExpired = !result && sameDay && frequency && now - cached.at >= frequency;
        if ((valid || resumeExpired) && !force) {
          remember(cached);
          setPending("");
          setResult(cached);
          return;
        }
        const requested = JSON.parse(key);
        const controller = new AbortController();
        const version = generation;
        setPending(key);
        query(requested, controller.signal, force || cached ? 0 : lifetime)
          .then((value) => {
            if (controller.signal.aborted) return;
            if (requested.view === "dashboard") setLegacy(!value.rankings);
            const snapshot = {key, value, request: requested, selected, project,
              version, at: value.readAt ?? Date.now() / 1000};
            remember(snapshot);
            setResult(snapshot);
            setPending("");
          })
          .catch((e) => {
            if (!controller.signal.aborted) {
              setFailure({key, text: errors[e.message] || errors.offline, at: Date.now() / 1000});
              setPending("");
            }
          });
        return () => controller.abort();
      }, [key, refetch]);
      useEffect(() => () => busy.current?.abort(), []);
      // 按上次成功读取或失败的时间排下一次。隐藏、卸载和同步期间不轮询，回来只补一次。
      const lastAttempt = err ? failure.at : current?.at;
      useEffect(() => {
        if (!frequency || !lastAttempt || loading || scanning) return;
        let timer;
        function schedule() {
          clearTimeout(timer);
          if (document.hidden) return;
          const delay = Math.min(frequency * 1000,
            Math.max(0, (lastAttempt + frequency) * 1000 - Date.now()));
          timer = setTimeout(() => {
            if (!document.hidden) updateNow(true);
          }, delay);
        }
        schedule();
        document.addEventListener("visibilitychange", schedule);
        return () => {
          clearTimeout(timer);
          document.removeEventListener("visibilitychange", schedule);
        };
      }, [key, frequency, lastAttempt, loading, scanning]);

      function updateNow(auto = false) {
        if (loading || scanning || busy.current || forceRead.current) return;
        // 额度页重新读宿主账号与本机快照，已绑定的第三方仅由用户单独发起查询。
        if (!isQuota && data?.engine === "ledger") return sync(auto ? "auto" : "now");
        reload(!auto);
      }
      async function sync(mode = "full") {
        if (busy.current) return;
        const controller = new AbortController();
        busy.current = controller;
        setScanning(true);
        setNotice("");
        try {
          const s = await query({view:"scan"}, controller.signal);
          if (controller.signal.aborted) return;
          if (mode === "full") {
            const counts = s.engine === "native"
              ? "本地日志已刷新 · " + fmt(s.total) + " 条去重请求"
              : (s.exists ? "Harness 新增 " + fmt(s.added) + " 条" : "未发现 Harness 日志目录") +
                " · 全部来源新增 " + fmt(s.total) + " 条";
            setNotice(counts + (s.warnings ? " · " + fmt(s.warnings) + " 项读取提示" : ""));
          } else if (s.warnings) {
            setNotice(fmt(s.warnings) + " 项日志读取提示，部分记录可能未更新。");
          }
          reload(mode !== "auto" || s.total > 0);
        } catch (e) {
          if (!controller.signal.aborted) {
            setNotice("日志同步未完成。" + (errors[e.message] || errors.offline));
            if (mode !== "full") reload(false);
          }
        } finally {
          busy.current = null;
          setScanning(false);
        }
      }
      const detail = !!sid && !isQuota;
      const projects = useMemo(() => namedProjects(data?.projects ?? [], data?.rankings?.project), [data]);
      const rail = !isQuota && data?.projects && (narrow ? picker : !folded);
      const activeProject = projects.find((row) => row.id === shown?.request.project_id) || shown?.project;
      function navigate(next) {
        setEditing(false);
        setTab(next);
        setPicker(false);
        accounts.clear();
        top();
      }
      function accountDone(action) {
        if (action!=="forget") setTab("quota");
        if (data?.engine==="ledger") reload(true);
        top();
      }
      const connect = ()=>navigate("accounts");
      const switchRail = () => {
        if (narrow) { setPicker(!picker); top(); }
        else setFolded(!folded);
      };
      function chooseConversation(p,row,name) {
        reset();
        setProject({id:p.id,name:p.name});
        setDimension("session");
        // 只保留选择信息，切换对话不把子树复制到每一份视图缓存。
        setSelected({label:row.label, thread:row.thread, displayName:name, subagent:row.subagent,
          agent:row.agent, sessionTitle:row.sessionTitle, taskLabel:row.taskLabel, projectName:p.name});
        setPicker(false);
        top();
      }
      function chooseProject(next) {
        reset();
        setProject(next);
        setDimension("model");
        setPicker(false);
        top();
      }
      const tabs=pills("页面", {dashboard:"用量",quota:"额度",accounts:"接入设置"},tab,navigate);
      const tools = [
        !narrow && tabs,
        btn((money.symbol.trim()===money.code?"":money.symbol.trim()+" ")+money.code,()=>setEditCurrency(true),"currency",{
          title:money.info,"aria-label":"显示币种 "+money.code,"aria-haspopup":"dialog","aria-expanded":editCurrency}),
        el("refresh-control",
          btn(glyph("refresh"), () => updateNow(), "refresh-now", {
            disabled: loading || scanning, "aria-label": "立即刷新",
            title: isQuota ? "查询当前 Harness 账号，并读取本机已有的额度快照" : "立即刷新，跳过缓存并读取最新用量",
          }),
          h("select", {value: frequency, "aria-label": "自动刷新间隔",
            title: "自动刷新间隔 · " + frequencyLabel(frequency), onChange: e => changeFrequency(e.target.value)},
            ...[...(periods.includes(frequency) ? [] : [frequency]), ...periods].map(n =>
              h("option", {value:n}, frequencyLabel(n))),
            h("option", {value:"custom"}, "自定义…"))),
        btn(glyph("update"), () => {
          setEditUpdates(!editUpdates);
          if (!editUpdates) { updates.act(); top(); }
        }, "icon au-update-button" + (notify ? " au-update-dot" : ""), {
          "aria-label":"插件更新", "aria-expanded":editUpdates,
          title:updates.state?.hot === "waiting" || updates.confirming ? "正在热更新" :
            updates.state?.pending || updates.mismatch ? "插件更新待生效" : notify ? "有可用的插件更新" : "插件更新",
        }),
        !isQuota && btn(glyph("sync"), () => sync(), "icon", {
          disabled: scanning || loading, "aria-label": "同步日志", title: "同步日志并查看导入结果",
        }),
      ];
      return h("section",
        { className: "au-page", ref: page, "aria-label": "Agent Usage", "aria-busy": loading || scanning },
        h("style", null, css),
        el("toolbar",
          el("flex", !isQuota && data?.projects && btn(glyph("rail"), switchRail, "icon", {
            "aria-expanded": !!rail, "aria-label": "切换项目栏", title: rail ? "收起项目栏" : "展开项目栏",
          }), h("h1", null, settings ? "接入设置" : isQuota ? "额度查询" : "项目用量")),
          narrow && el("mobile-tabs",tabs),
          !isQuota && pills("统计周期", {
            1: "今天", 7: "7 天", 30: "30 天", month: "本月", all: "全部", custom: "自定义",
          }, editing || range ? "custom" : days, (id) => {
            if (id === "custom") { setEditing(!editing); top(); }
            else changePeriod(["month", "all"].includes(id) ? id : Number(id));
          }),
          el("flex au-toolbar-actions", ...tools)),
        editCurrency && h(FxPicker,{money,close:()=>setEditCurrency(false)}),
        el("layout" + (rail ? " au-with-rail" : ""),
          rail && h(ProjectList, {projects, selected:project?.id, current:selected, choose:chooseProject,
            openSession:chooseConversation, cash, stale}),
          el("main",
            el("split au-page-title",
              el("heading", !isQuota && h("h2", null, shown?.selected ? sessionName(shown.selected) : (activeProject?.name ?? "全部项目")),
                sm(standalone ? "DeepSeek Harness · 本地会话" : "本机账本",
                  !isQuota && !range && data?.from && "   ·   " + (shown.request.from === "1970-01-01" ?
                    "全部时间" : data.from === data.to ? data.from : data.from + " 至 " + data.to),
                  shown && h("span", {className:"au-updated", title:frequency ? "自动刷新 · " + frequencyLabel(frequency) : "仅手动刷新"}, " · ",
                    scanning ? "正在同步日志…" : loading ? "正在更新…" : err ? "上次成功 " + clockText(shown.at)
                      : "更新于 " + clockText(shown.at)))),
              !isQuota && !standalone && pills("统计范围", { dsh: "DeepSeek Harness", all: "全部 Agent" },
                scope, (id) => {
                  if (id !== scope) { reset(); setScope(id); setProject(undefined); setPicker(false); }
                })),
            (money.requested !== money.code || money.failed && money.code!=="USD") &&
              el("note au-warn",money.requested !== money.code ? "缺少 "+money.requested+" 报价，暂以 USD 显示。" :
                "汇率获取失败，保留可用报价。", " ",money.info),
            editUpdates && h(UpdateSettings, {updates, close:()=>setEditUpdates(false)}),
            editFrequency && h(RefreshSettings, {seconds:frequency, apply:changeFrequency, cancel:()=>setEditFrequency(false)}),
            !isQuota && editing && h(RangeEditor, {
              range: range ?? (typeof days === "string" ? interval : undefined),
              days: typeof days === "number" ? days : 7, apply: changePeriod, cancel: () => setEditing(false),
            }),
            !isQuota && range && !editing && el("period",
              txt(periodText(range)), btn("修改时段", () => setEditing(true), "link")),
            !isQuota && (model || detail) && el("split",
              el("flex", model && btn("模型 · " + model + " ×", () => {
                setModel(undefined); setSelected(undefined); setDimension("model");
              }, "link"), detail && btn("‹ 会话列表", () => setSelected(undefined), "link")),
              detail && sm([activeProject?.name, shown?.selected?.thread ? "本对话合计，含所选时段内的子任务" :
                shown?.selected?.subagent ? "仅统计所选子任务" : "仅统计所选会话"].filter(Boolean).join(" · "))),
            notice && !isQuota && h("div", {role:"status", className:"au-note"}, notice),
            loading && h("div", {role: "status", className: "au-loading"},
              txt(stale && shown.key !== key ?
                "正在读取" + (project?.name || describe(request)) + "，下方仍显示" +
                  (activeProject?.name || describe(shown.request)) :
                shown ? "正在更新当前数据…" : "正在读取本机用量…")),
            loading && (!data || !isQuota && shown.request.view === "quota") && h(Placeholder),
            err && h("div", {role:"alert", className:"au-card au-split"},
              txt(err + (stale ? " 下方仍显示" + describe(shown.request) + "。" : "")),
              btn("重试", () => updateNow(), "link")),
            isQuota && h(Wallet,{wallet,money,settings,connect}),
            isQuota && accounts.status.error && h("div",{role:"alert",className:"au-card au-warn"},accounts.status.error),
            isQuota && accounts.status.success && h("div",{role:"status",className:"au-note"},accounts.status.success),
            data && shown.request.view === "quota" && isQuota && (settings
              ? h(Connections,{data,account:accounts,done:accountDone})
              : h(Quota,{data,money,account:accounts,connect,done:accountDone})),
            isQuota && el("foot",money.info," · 定时刷新只查询 Harness 当前登录账号和本机快照。第三方余额请单独查询。"),
            data && !isQuota && shown.request.view !== "quota" && (
              h("div", {className:"au-results", style:{ display:"contents" }},
                  h(Overview, {key:shown.request.view, data, range:shown.request, cash}),
                  data.warning && el("note au-warn", data.warning),
                  data.trend_truncated && el("note au-warn", "当前账本版本仅返回最近部分趋势点，汇总和明细仍覆盖所选时段。"),
                  gaps(data.summary),
                  shown.request.view === "session"
                    ? h(Session, {key:shown.key,selected:shown.selected, data, cash, loading, back:() => setSelected(undefined),
                      jump:offset=>setSelected(prev=>({...prev,offset}))})
                    : h(Rankings, {
                      data, stale, cash, viewKey:shown.key, dimension:data.rankings ? dimension : data.dimension, setDimension,
                      selectSession: (row) => { setSelected(row); top(); },
                      selectModel: (id) => { setModel(id); setDimension("session"); top(); },
                    }),
                  el("foot", "输入包含缓存，输出包含推理。费用为已上报金额与估算金额之和。 ",
                    money.info,
                    h("details", null, h("summary", null, "统计说明 · 读取于 " + when(shown.at)),
                      data.note, " 最近记录 " + when(data.summary.last) + "，仅统计已接入的数据源。")))),
          ),
        ),
      );
    }
    const css = `
.au-page{
 --bg:#f5f5f7;--select:#dceaff;--card:#fff;--ink:#172031;--dim:#606d80;--rule:rgba(50,69,104,.105);--sub:#f0f3f7;--blue:#0969db;--tint:#ebf4ff;--up:#087c68;--warn:#995305;--hot:#087ff7;
 --shade:0 1px 2px #283f6505,0 5px 18px #283f6505;
 flex:1 1 0;min-width:0;min-height:0;width:100%;height:100%;overflow:auto;overscroll-behavior:contain;container-type:size;
 color:var(--ink);background:var(--bg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;font-variant-numeric:tabular-nums;user-select:text;text-align:left
}
body[data-ds-dark-theme] .au-page{
 --bg:#15161a;--select:#203b5b;--card:#202228;--ink:#f4f6fb;--dim:#acb4c3;--rule:#ffffff1c;--sub:#2b3039;--blue:#79baff;--tint:#1d3654;--up:#59d2b2;--warn:#ffc177;--hot:#53a6ff
}
.au-page *{box-sizing:border-box}
.au-page h1,.au-page h2,.au-page p{margin:0;color:inherit;line-height:1.35}
.au-page h1{font-size:26px;font-weight:680;letter-spacing:-.65px}
.au-page h2{font-size:17px;font-weight:650;letter-spacing:-.35px}
.au-page small,.au-page .au-dim{color:var(--dim);font-size:12px}
.au-page button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-size:13px;font-weight:500;color:var(--ink);line-height:1.3;padding:8px 13px;border:0;border-radius:10px;white-space:nowrap;background:var(--card);cursor:pointer;transition:background .15s,box-shadow .15s,color .15s;user-select:none}
.au-page button:hover{background:var(--tint);color:var(--blue)}
.au-page button:focus-visible{outline:2px solid var(--hot);outline-offset:2px}
.au-page button:disabled{opacity:.6;cursor:wait}
.au-page button.au-primary{background:#086edb;color:#fff;box-shadow:0 2px 4px #0057e61c}
.au-page button.au-primary:hover{background:#075cc4}
.au-page .au-link{color:var(--blue);padding:3px 0;background:none;max-width:100%;display:inline-block;text-align:left;white-space:normal;word-break:break-all}
.au-page .au-link:hover{text-decoration:underline}
.au-page .au-main{padding:clamp(18px,2.15cqw,36px);display:grid;align-content:start;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0;container:content / inline-size}
.au-flex,.au-split,.au-pills,.au-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;max-width:100%}
.au-split,.au-toolbar{justify-content:space-between}
.au-page .au-toolbar{position:sticky;top:0;z-index:6;background:var(--card);border-bottom:1px solid var(--rule);min-height:60px;padding:10px 20px}
.au-page .au-toolbar h1{font-size:18px;letter-spacing:-.3px}
.au-page .au-toolbar-actions{gap:5px}
.au-refresh-control{display:inline-flex;align-items:center;border-radius:10px;background:var(--tint);color:var(--blue);min-height:32px}
.au-page .au-refresh-now{padding:6px 9px;color:var(--blue);background:none;font-size:12px}
.au-refresh-now::after{content:"立即刷新"}
.au-page .au-refresh-now:hover{background:var(--select)}
.au-page[aria-busy=true] .au-refresh-now svg{animation:auSpin 1s linear infinite}
@keyframes auSpin{to{transform:rotate(360deg)}}
.au-refresh-control select{cursor:pointer;width:auto;max-width:91px;border:0;border-left:1px solid var(--rule);font:inherit;font-size:12px;color:inherit;background:transparent;padding:2px 5px}
.au-refresh-control option{color:var(--ink);background:var(--card)}
.au-update-button{position:relative}
.au-update-button::after{content:"插件更新";font-size:12px}
.au-page .au-update-button[aria-expanded=true]{background:var(--tint)}
.au-update-dot::before{content:"";position:absolute;top:3px;right:2px;width:7px;height:7px;border-radius:50%;background:var(--blue);box-shadow:0 0 0 2px var(--card)}
@container (max-width:1230px){.au-update-button::after{display:none}}
.au-upgrade,.au-upgrade-text{display:grid;gap:12px;min-width:0;overflow-wrap:anywhere}
.au-upgrade-text{gap:5px}
.au-upgrade-times{display:flex;flex-wrap:wrap;gap:4px 18px}
.au-upgrade-text strong{font-size:15px}
.au-upgrade-text [role=alert]{font-size:13px;color:var(--warn)}
.au-upgrade-body{border-block:1px solid var(--rule);padding:14px 0}
.au-channel{border-radius:8px;padding:4px 8px;background:var(--tint);font-size:12px;color:var(--blue)}
.au-frequency-editor{display:grid;gap:9px}
.au-frequency-editor input{width:90px;padding:7px 9px;background:var(--sub);color:var(--ink);border-radius:8px;border:1px solid var(--rule);font:inherit}
.au-frequency-editor [role=alert]{color:var(--warn)}
.au-frequency-editor button:disabled{cursor:not-allowed}
.au-frequency-editor input:focus-visible,.au-refresh-control select:focus-visible{outline:2px solid var(--hot);outline-offset:2px}
.au-updated{white-space:nowrap}
@container (max-width:1090px){.au-refresh-now::after{display:none}}
@container (max-width:460px){.au-page .au-refresh-now{padding:6px}.au-page .au-refresh-control select{max-width:74px;padding:1px 3px}.au-page .au-toolbar .au-flex{gap:2px}}
.au-page button.au-icon{padding:7px;background:none;color:var(--blue)}
.au-page .au-icon svg{width:19px;height:19px}
.au-page button.au-icon:hover{background:var(--tint)}
.au-page .au-currency{font-size:12px;font-weight:650;padding:8px 10px;background:var(--bg);margin:0 4px}
.au-layout{display:grid;grid-template-columns:minmax(0,1fr);min-height:calc(100cqh - 60px);align-items:start}
.au-with-rail{grid-template-columns:clamp(239px,20cqw,300px) minmax(0,1fr)}
.au-page .au-rail{position:sticky;top:60px;background:var(--sub);height:calc(100cqh - 60px);border-right:1px solid var(--rule);min-width:0;padding:17px 9px 10px;display:flex;flex-direction:column;gap:8px}
.au-rail-head,.au-search{display:flex;align-items:center;min-width:0;gap:7px}
.au-rail-head{padding:0 4px 5px}
.au-search{color:var(--dim);padding:8px 9px;border-radius:10px;flex:1;background:var(--card);border:1px solid var(--rule)}
.au-search:focus-within,.au-sort:focus-within{outline:2px solid var(--hot)}
.au-search input{padding:0;min-width:0;width:100%;font:inherit;color:var(--ink);font-size:13px;line-height:18px;border:none;outline:none;background:none}
.au-search svg{width:16px;height:16px;flex-shrink:0}
.au-page .au-sort{width:28px;height:30px;border-radius:8px;display:grid;place-items:center;color:var(--blue);position:relative;cursor:pointer}
.au-sort select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.au-sort:hover{background:var(--tint)}
.au-project-list{min-height:0;overflow:auto;scrollbar-width:thin}
.au-rail .au-rail-label{padding:9px 10px 0}
.au-page button.au-project{width:100%;display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:9px;text-align:left;align-items:center;justify-content:normal;background:none;color:var(--ink);border-radius:11px;padding:13px 9px;margin:1px 0}
.au-rail .au-project-copy{display:contents}
.au-page button.au-project{row-gap:4px}
.au-project>.au-folder,.au-project>.au-grid-icon{grid-area:1/1/3/2}
.au-project-copy b{grid-area:1/2/2/3}
.au-project-copy small{grid-area:2/2/3/-1}
.au-project>span{grid-area:1/3/2/4}
.au-project b,.au-project small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.au-project b{font-size:13px;font-weight:600}
.au-page .au-project small{font-size:11px;margin:0}
.au-project>span{font-size:12px;font-weight:570}
.au-page .au-project:hover{background:var(--card)}
.au-page .au-project[aria-pressed=true]{background:var(--select);color:var(--blue)}
.au-project-row,.au-thread-row{display:flex;min-width:0;align-items:center}
.au-page .au-project-row .au-project{min-width:0;flex:1;padding-left:5px}
.au-page .au-disclose,.au-twig{display:grid;place-items:center;color:var(--dim);width:22px;flex:0 0 22px;padding:0;background:none}
.au-page .au-disclose{height:30px;border-radius:7px}
.au-disclose svg{width:14px;height:14px;stroke-width:2.25;transition:transform .16s ease}
.au-disclose[aria-expanded=true] svg{transform:rotate(90deg)}
.au-thread-list,.au-branch{margin:1px 0 7px 10px;padding-left:6px;border-left:1px solid var(--rule)}
.au-branch{padding-left:4px;margin-left:11px}
.au-twig svg{width:14px;height:14px}
.au-page button.au-conversation{min-width:0;flex:1;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 7px;align-items:start;text-align:left;white-space:normal;padding:9px 8px;margin:1px 0;background:none}
.au-page button.au-conversation:hover{background:var(--card)}
.au-page button.au-conversation[aria-pressed=true]{color:var(--blue);background:var(--select)}
.au-conversation b{font-size:13px;font-weight:600;line-height:1.45;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.au-conversation>span{font-size:12px;white-space:nowrap;line-height:1.55;font-variant-numeric:tabular-nums}
.au-conversation small{grid-column:1/-1;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.4}
.au-page .au-child .au-conversation b{font-size:12px;font-weight:550}
.au-thread-list>.au-link{display:flex;margin:5px auto}
.au-page .au-thread-paging{display:flex;gap:5px;align-items:center;flex-wrap:wrap}
.au-page .au-thread-paging button{padding:6px 8px}
.au-thread-paging select{max-width:135px;font:inherit;font-size:12px;border:1px solid var(--rule);border-radius:8px;background:var(--sub);padding:6px 7px;color:var(--ink)}
.au-session-models{margin:14px 0}
.au-session-models summary{color:var(--blue);font-size:13px;cursor:pointer}
.au-session-models .au-split{padding:8px 0;border-bottom:1px solid var(--rule);font-size:13px}
.au-folder{position:relative;height:15px;background:linear-gradient(#7ad2ff,#61bdff);border-radius:3px;box-shadow:0 -2px 0 #349ff1;transform:translateY(2px)}
.au-folder:before{content:"";position:absolute;left:0;top:-5px;width:46%;height:4px;border-radius:3px 4px 0 0;background:#349ff1}
.au-folder:after{content:"";position:absolute;inset:0 0 auto;height:2px;background:#c4ebff;border-radius:3px}
.au-grid-icon{width:23px;height:23px;background:linear-gradient(#41a8ff,#0478fb);border-radius:7px;color:white;display:grid;place-items:center}
.au-grid-icon svg{width:16px;height:16px}
.au-page .au-page-title h2{font-size:clamp(22px,2.4cqw,29px);letter-spacing:-.65px;overflow-wrap:anywhere;margin-bottom:3px}
.au-page .au-heading{min-width:0}
.au-page .au-page-title .au-pills{background:var(--rule)}
.au-page .au-toolbar .au-pills{background:var(--sub)}
.au-page .au-toolbar>.au-pills button{padding:7px clamp(10px,1.45cqw,23px);font-size:13px}
.au-pills{background:var(--sub);border-radius:11px;gap:1px;flex-wrap:nowrap;max-width:100%;overflow:auto;padding:3px;scrollbar-width:thin}
.au-pills button{background:none;color:var(--dim);padding:6px 12px;border-radius:8px;font-size:12px}
.au-pills button[aria-pressed=true]{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px #24335b20}
.au-page .au-range{display:grid;gap:15px;padding:16px 20px}
.au-range .au-endpoints{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
.au-range .au-endpoint{display:flex;align-items:center;gap:7px;flex-wrap:wrap;background:var(--sub);border-radius:12px;padding:8px 10px}
.au-range .au-endpoint b{font-size:13px;font-weight:550;color:var(--dim);padding:0 3px}
.au-range input{appearance:auto;min-width:0;flex:1 0 133px;width:133px;font:inherit;font-size:14px;color:var(--ink);background:var(--card);border:1px solid var(--rule);padding:7px 9px;border-radius:8px;line-height:1.35;box-shadow:0 1px 3px #22314c08;color-scheme:light}
.au-range input[type=time]{width:105px;flex:0.6 0 106px}
.au-range input::-webkit-calendar-picker-indicator{opacity:.7;cursor:pointer}
.au-range input:focus-visible{outline:2px solid var(--hot);outline-offset:1px}
body[data-ds-dark-theme] .au-range input{color-scheme:dark}
.au-page .au-range .au-time-switch{background:none;color:var(--dim);padding:4px 0;gap:9px}
.au-time-switch::after{content:"";height:22px;width:37px;border-radius:11px;background:radial-gradient(circle at 11px center,#fff 8px,transparent 9px),#9297a572}
.au-time-switch[aria-checked=true]::after{background:radial-gradient(circle at 26px center,#fff 8px,transparent 9px),var(--blue)}
.au-range [role=alert]{font-size:13px;color:var(--warn)}
.au-range .au-split>.au-flex{margin-left:auto}
.au-page .au-range button:disabled{cursor:not-allowed}
.au-page .au-period{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:6px 14px;background:var(--tint);color:var(--blue);padding:7px 14px;border-radius:12px;font-size:13px;font-weight:550}
.au-period .au-link{white-space:nowrap}
@container (max-width:760px){.au-range .au-endpoints{grid-template-columns:minmax(0,1fr);gap:8px}.au-page .au-range{gap:12px;padding:14px}}
@container (max-width:370px){.au-range .au-endpoint b{width:100%}.au-range .au-endpoint{padding:7px}.au-range input[type=time]{flex:1 0 100px}}
.au-card,.au-metric{background:var(--card);border:1px solid var(--rule);box-shadow:var(--shade);border-radius:19px;min-width:0}
.au-card{padding:20px 22px}
.au-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}
.au-metric{padding:17px 19px;display:flex;flex-direction:column;gap:6px}
.au-page .au-note{padding:10px 14px;border-radius:12px;background:var(--tint);color:var(--blue);font-size:13px;overflow-wrap:anywhere}
.au-page .au-warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 8%,var(--card))}
.au-page .au-point{font-size:13px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
.au-page .au-point b{font-size:15px;color:var(--blue)}
.au-page .au-table{overflow:auto;margin:14px -3px 0;scrollbar-width:thin}
.au-page table{font:inherit;border-collapse:collapse;width:100%;white-space:nowrap;font-size:13px;table-layout:auto}
.au-page td,.au-page th{text-align:right;border-bottom:1px solid var(--rule);padding:12px 11px;vertical-align:middle}
.au-page td:first-child,.au-page th:first-child{text-align:left;min-width:157px;max-width:280px;white-space:normal;overflow-wrap:anywhere}
.au-page th{font-size:12px;font-weight:500;color:var(--dim);background:var(--sub);padding:9px 11px}
.au-page th:first-child{border-radius:10px 0 0 10px}
.au-page th:last-child{border-radius:0 10px 10px 0}
.au-page tr:last-child td,.au-page th{border-bottom:none}
.au-page tbody tr:hover{background:var(--tint)}
.au-page td small{display:block;margin-top:2px;font-size:11px}
.au-page .au-bar{background:var(--sub);height:5px;border-radius:8px;overflow:hidden;margin-top:5px}
.au-bar i{display:block;height:100%;background:linear-gradient(90deg,#2490fe,#5abaff);border-radius:8px;transform-origin:left;animation:auGrow .42s ease-out}
.au-page .au-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(265px,100%),1fr));gap:12px}
.au-page .au-list .au-card{padding:17px;overflow-wrap:anywhere}
.au-page .au-quota .au-facts{margin:16px 0 0}
.au-page .au-quota .au-facts h3{font-size:13px}
.au-page .au-quota .au-foot{margin-top:12px}
.au-page .au-quota .au-split b{font-size:15px}
.au-list strong{display:block;font-size:23px;margin:12px 0 7px;letter-spacing:-.4px}
.au-page .au-empty{text-align:center;padding:36px 12px;color:var(--dim)}
.au-page .au-empty h2{color:var(--ink);margin-bottom:8px}
.au-page .au-foot{font-size:12px;color:var(--dim);line-height:1.7}
.au-page .au-fade{animation:auFade .26s ease-out}
.au-page .au-session-name{min-width:172px;max-width:258px}
.au-page .au-session-name .au-link,.au-page .au-session-title{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;word-break:normal;-webkit-line-clamp:2}
.au-page .au-session-name .au-link{font-weight:600;line-height:1.45}
.au-page td .au-session-title{font-size:12px;-webkit-line-clamp:1}
.au-page .au-card h2,.au-page .au-point{overflow-wrap:anywhere}
.au-page .au-placeholder{display:grid;gap:17px}
.au-page .au-placeholder .au-card{min-height:210px;display:grid;align-content:space-around}
.au-placeholder i{display:block;height:13px;border-radius:6px;width:54%;background:var(--sub)}
.au-placeholder .au-metric i:nth-child(2){height:30px;width:83%}
.au-placeholder .au-card i:nth-child(even){width:84%}
.au-page .au-loading{position:sticky;top:70px;z-index:3;margin-bottom:-17px;height:0;overflow:visible;justify-self:center;pointer-events:none;min-width:0;max-width:100%;color:var(--blue);font-size:12px}
.au-page .au-loading span{display:block;padding:6px 12px;text-align:center;border-radius:12px;background:var(--tint);box-shadow:var(--shade)}
.au-page .au-loading::after{content:"";display:block;width:92%;margin:auto;height:2px;border-radius:2px;background:linear-gradient(90deg,var(--tint),var(--hot),var(--tint));background-size:200%;animation:auPulse 1.1s linear infinite}
@keyframes auPulse{to{background-position:-200%}}
@keyframes auGrow{from{transform:scaleX(0)}}
@keyframes auFade{from{opacity:.3;transform:translateY(3px)}}
.au-page .au-overview,.au-page .au-ranking{padding:clamp(16px,2.3cqw,28px)}
.au-page .au-stats>div{overflow-wrap:anywhere}
.au-stats{display:grid;grid-template-columns:1.15fr 1fr 1fr .78fr .86fr;align-items:center}
.au-stats>div{padding:0 clamp(9px,2cqw,26px);min-width:0;border-left:1px solid var(--rule)}
.au-stats>div:first-child{padding-left:0;border:0}
.au-stats>div:last-child{padding-right:0}
.au-stats small{white-space:nowrap}
.au-stats strong{font-size:clamp(19px,3.15cqw,34px);font-weight:620;line-height:1.23;display:block;letter-spacing:-.55px;margin-top:6px;overflow-wrap:anywhere}
.au-stats>div:first-child strong{color:var(--blue);white-space:nowrap}
.au-page .au-charts{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(283px,1fr);border-top:1px solid var(--rule);margin-top:clamp(16px,2cqw,25px);padding-top:clamp(16px,2cqw,25px);gap:clamp(16px,2cqw,28px)}
.au-page .au-charts h2,.au-page .au-ranking h2{font-size:16px;letter-spacing:-.2px}
.au-trend,.au-composition{min-width:0}
.au-trend .au-pills button,.au-ranking .au-pills button{font-size:12px;padding:5px 10px}
.au-page .au-chart{position:relative;margin-top:20px;padding-left:56px;--height:clamp(148px,16cqw,205px)}
.au-chart .au-axis{position:absolute;inset:-8px auto 16px -7px;width:55px;display:flex;flex-direction:column;justify-content:space-between;font-size:11px;text-align:right;color:var(--dim)}
.au-columns{display:flex;position:relative;height:var(--height);border-bottom:1px solid var(--rule);cursor:crosshair;touch-action:pan-y}
.au-columns:focus-visible{outline:2px solid var(--hot);outline-offset:4px}
.au-columns>i{position:absolute;left:0;right:0;border-top:1px dashed var(--rule);pointer-events:none}
.au-columns>div{display:flex;flex:1 1 0;align-items:end;justify-content:center;border-radius:4px;min-width:0}
.au-columns>div.is-active{background:var(--tint)}
.au-columns b{background:var(--hot);border-radius:3px 3px 0 0;max-width:37px;transform-origin:bottom;animation:auRise .34s cubic-bezier(.2,.72,.3,1)}
.au-columns .is-active b{background:var(--blue)}
.au-tooltip{position:absolute;z-index:2;pointer-events:none;max-width:100%;left:50%;transform:translateX(-50%);width:max-content;top:-14px;font-size:12px;background:var(--card);border:1px solid var(--rule);border-radius:8px;box-shadow:0 3px 14px #18284a20;padding:7px 10px}
.au-chart .au-x{position:relative;margin-top:8px;height:16px;color:var(--dim);font-size:11px}
.au-chart .au-x span{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}
.au-chart .au-x span:first-child:not(:only-child){left:0!important;transform:none}
.au-chart .au-x span:last-child:not(:only-child){left:auto!important;right:0;transform:none}
.au-composition{border-left:1px solid var(--rule);padding-left:clamp(16px,2.1cqw,28px);display:flex;flex-direction:column}
.au-composition h2{line-height:31px}
.au-composition-body{display:flex;align-items:center;gap:clamp(14px,2cqw,33px);flex:1;justify-content:space-around;min-width:0;padding-top:12px}
.au-ring{position:relative;flex:0 1 44%;width:44%;min-width:95px;max-width:175px;aspect-ratio:1;container-type:inline-size}
.au-ring svg{display:block;width:100%;height:100%;transform:rotate(-90deg)}
.au-ring circle{transition:opacity .16s}
.au-ring-text{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.au-ring-text b{font-size:clamp(14px,15cqw,24px);letter-spacing:-.35px;font-weight:600}
.au-page .au-ring-text small{font-size:clamp(10px,9cqw,12px)}
.au-legend{flex:1;min-width:122px;display:grid;gap:12px;max-width:52%}
.au-legend>div{display:grid;grid-template-columns:8px auto minmax(0,1fr);gap:6px;align-items:center;font-size:12px;border-radius:4px}
.au-legend>div:focus-visible{outline:2px solid var(--hot)}
.au-legend b{text-align:right;font-weight:570;overflow-wrap:anywhere}
.au-legend i,.au-rank-name i{display:block;width:8px;height:8px;border-radius:5px;flex-shrink:0}
.au-rank-name{display:flex;gap:7px;align-items:center}
.au-page .au-rank-name .au-link{font-weight:550;color:var(--ink);word-break:normal;overflow-wrap:anywhere}
.au-page .au-rank-name .au-link:hover{color:var(--blue)}
.au-page .au-ranking th{background:none;border-bottom:1px solid var(--rule)}
.au-page .au-ranking td,.au-page .au-ranking th{padding:11px 7px}
.au-page .au-ranking tr:last-child td{padding-bottom:1px}
.au-page .au-ranking th:first-child,.au-page .au-ranking td:first-child{min-width:125px}
.au-page .au-ranking .au-share{display:flex;align-items:center;gap:7px;justify-content:flex-end}
.au-page .au-share .au-bar{display:block;width:clamp(46px,6cqw,145px);margin:0}
.au-page .au-share small{margin:0;min-width:38px}
.au-page .au-ranking .au-table{margin-top:8px}
.au-foot summary{cursor:pointer;width:fit-content}
@keyframes auRise{from{transform:scaleY(0)}}
@container content (max-width:930px){
.au-page .au-ranking td,.au-page .au-ranking th{font-size:12px;padding:11px 5px}
.au-ranking .au-pills button{padding:5px 8px}
.au-page .au-share .au-bar{width:42px}
.au-chart .au-x span:nth-child(even):not(:last-child){display:none}
}
@container content (max-width:790px){
.au-page .au-charts{grid-template-columns:minmax(0,1fr)}
.au-composition{border:0;border-top:1px solid var(--rule);padding:15px 0 0}
.au-composition-body{padding:4px 0 0;justify-content:center;gap:6cqw}
.au-ring{max-width:138px}
.au-legend{max-width:270px}
.au-page .au-stats>div{padding:0 9px}
.au-page .au-stats>div:first-child{padding-left:0}
.au-page .au-stats>div:last-child{padding-right:0}
.au-page .au-ranking td:nth-child(7),.au-page .au-ranking th:nth-child(7){display:none}
.au-page .au-rank-actions{flex-wrap:nowrap}
.au-page .au-ranking .au-pills{max-width:calc(100% - 40px)}
}
@container content (max-width:610px){
.au-page .au-stats{grid-template-columns:repeat(3,minmax(0,1fr));row-gap:16px}
.au-page .au-stats>div:nth-child(4){border:0;padding-left:0}
.au-page .au-overview,.au-page .au-ranking{padding:16px}
.au-page .au-ranking th:first-child,.au-page .au-ranking td:first-child{position:sticky;left:0;background:var(--card);min-width:108px;box-shadow:4px 0 5px -6px #4b5f78}
.au-page .au-session-name{min-width:138px}
.au-trend .au-pills button{padding:5px 7px}
}
@container content (max-width:415px){
.au-page .au-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.au-page .au-stats>div:first-child{grid-column:1/-1}
.au-page .au-stats>div:first-child strong{font-size:26px}
.au-page .au-stats>div:nth-child(even){border:0;padding-left:0}
.au-page .au-stats>div:nth-child(3){border-left:1px solid var(--rule);padding-left:9px}
.au-chart .au-x span:nth-child(4):not(:last-child){display:block}
.au-composition-body{gap:10px}
.au-legend>div{font-size:11px;gap:4px}
.au-page .au-legend small{font-size:11px}
.au-chart .au-x span:nth-child(3):not(:last-child),.au-chart .au-x span:nth-child(5):not(:last-child){display:none}
}
@container (max-width:959px){
.au-with-rail{grid-template-columns:minmax(0,1fr)}
.au-page .au-rail{position:relative;top:0;height:auto;max-height:370px;border-bottom:1px solid var(--rule);border-right:0;padding:12px}
.au-page .au-main{padding:18px}
.au-page .au-toolbar{padding:10px 14px}
}
@container (max-width:805px){
.au-toolbar>.au-pills{order:3;width:100%;flex:1 0 100%}
.au-page .au-toolbar>.au-pills button{flex:1;padding:7px 10px}
.au-page .au-toolbar{position:relative;gap:8px}
.au-page .au-rail{max-height:70vh}
.au-page .au-loading{top:6px}
}
@container (max-width:540px){
.au-page .au-main{padding:15px 12px;gap:12px}
.au-page .au-toolbar{padding:9px 11px}
.au-page .au-toolbar h1{font-size:16px}
.au-page .au-toolbar .au-flex{gap:3px}
.au-page .au-toolbar .au-icon{padding:5px}
.au-page .au-toolbar .au-pills button{padding:6px 8px;font-size:12px}
.au-page .au-currency{padding:7px 6px;margin:0}
.au-page .au-card{border-radius:15px}
.au-page .au-metrics{gap:8px}
.au-page .au-metric{gap:5px;padding:12px}
.au-page .au-chart{padding-left:46px}
.au-page .au-axis{width:45px}
}
.au-stats{grid-template-columns:1.23fr 1fr .95fr .93fr .78fr;align-items:start}
.au-page .au-stats strong+small{display:block;font-size:12px;line-height:1.45;margin-top:5px;white-space:normal}
.au-page .au-stats strong{font-size:clamp(19px,3cqw,34px);white-space:normal}
.au-page .au-stats>div{padding-inline:clamp(9px,1.55cqw,22px)}
.au-page .au-stats>div:first-child{padding-left:0}
.au-page .au-stats>div:last-child{padding-right:0}
.au-composition .au-pills button{font-size:12px;padding:5px 9px}
.au-page .au-inspect{border-top:1px solid var(--rule);padding-top:13px;margin-top:19px;gap:10px}
.au-inspect .au-flex{margin-left:auto;gap:12px}
.au-page .au-overview{padding-bottom:16px}
.au-peak{display:flex;align-items:baseline;gap:6px 10px;flex-wrap:wrap;font-size:13px}
.au-peak b{font-weight:570}
.au-peak span{font-weight:600;color:var(--blue)}
.au-page button.au-disclosure,.au-page button.au-reveal,.au-page button.au-sort-heading{padding:3px;color:var(--blue);background:none}
.au-page .au-disclosure span{display:flex;align-items:center;gap:4px}
.au-page .au-disclosure svg,.au-page .au-reveal svg{width:15px;height:15px;transition:transform .16s}
.au-page .au-disclosure svg{transform:rotate(90deg)}
.au-page .au-disclosure[aria-expanded=true] svg{transform:rotate(-90deg)}
.au-page button.au-disclosure:hover,.au-page button.au-reveal:hover,.au-page button.au-reveal[aria-expanded=true]{background:var(--tint)}
.au-page button.au-reveal{width:25px;min-width:25px;height:26px;border-radius:7px}
.au-page .au-reveal[aria-expanded=true] svg{transform:rotate(90deg)}
.au-page .au-table-tools{margin-top:14px}
.au-page .au-table-tools .au-pills button{padding:4px 10px;font-size:12px}
.au-page .au-row-filter{flex:0 1 235px;padding:6px 9px;background:var(--sub);border:none}
.au-page .au-table-tools .au-flex{margin-left:auto}
.au-page .au-heading small{line-height:1.45}
.au-page .au-tooltip{text-align:center;overflow-wrap:anywhere}
.au-page .au-row-name{display:flex;align-items:center;gap:3px;text-align:left;min-width:0}
.au-page .au-table .au-expanded>td{background:var(--tint)}
.au-page .au-table button.au-sort-heading{font:inherit;color:inherit;padding:3px 0}
.au-page .au-table th[aria-sort],.au-page .au-table button.au-sort-heading:hover{color:var(--blue)}
.au-page .au-table tr.au-detail-row>td:first-child{padding:0;position:static;white-space:normal;background:var(--card);box-shadow:none;min-width:0}
.au-page .au-details-grid,.au-page .au-time-detail{padding:18px;margin-top:12px;background:var(--sub);border-radius:13px;color:var(--ink);font-size:13px;min-width:0}
.au-page .au-details-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(15px,2.5cqw,36px);animation:auFade .16s ease-out}
.au-page .au-detail-row .au-details-grid{margin:0 0 8px;border-radius:0 0 12px 12px}
.au-page .au-facts{min-width:0;align-self:start}
.au-page .au-facts h3,.au-page .au-time-detail h3{font-size:14px;line-height:1.4;color:var(--ink);margin:0;font-weight:620}
.au-page .au-facts>small{display:block;margin:6px 0 0;color:var(--dim);font-size:11px}
.au-page .au-facts dl{margin:9px 0 0;display:grid;gap:6px;min-width:0}
.au-page .au-facts dl div{display:flex;justify-content:space-between;align-items:baseline;gap:5px 8px;flex-wrap:wrap;border-bottom:1px solid var(--rule);padding:0 0 5px;min-width:0}
.au-page .au-facts dl div:last-child{border:0;padding:0}
.au-page .au-facts dt,.au-page .au-facts dd{font-size:12px;line-height:1.5;margin:0;min-width:0}
.au-page .au-facts dt{color:var(--dim);font-weight:400}
.au-page .au-facts dd{font-weight:570;text-align:right;margin-left:auto;overflow-wrap:anywhere}
.au-page .au-facts i{display:inline-block;width:7px;height:7px;margin-right:6px;vertical-align:1px;border-radius:50%}
.au-page .au-stack{display:flex;gap:0;height:6px;border-radius:4px;overflow:hidden;margin:11px 0;background:var(--rule)}
.au-page .au-stack i{margin:0;height:100%;border-radius:0}
.au-page .au-time-detail .au-table{max-height:min(53vh,460px);margin:10px 0 0}
.au-page .au-time-detail th{position:sticky;top:0;font-weight:550}
.au-page .au-time-detail td,.au-page .au-time-detail th{font-size:12px;padding:8px 6px}
.au-page .au-time-detail tr>:first-child,.au-page .au-requests tr>:first-child{min-width:94px;white-space:nowrap}
.au-page .au-time-detail tbody tr:hover{background:var(--card)}
.au-page .au-requests tr>:nth-child(2){max-width:210px;white-space:normal;overflow-wrap:anywhere;text-align:left}
.au-page .au-requests td,.au-page .au-requests th{padding:10px 7px}
.au-page .au-requests td:last-child small{max-width:140px;white-space:normal;overflow-wrap:anywhere;margin-left:auto}
.au-page .au-requests .au-detail-row td small{max-width:none}
.au-page .au-ranking .au-rank-name{min-width:0}
.au-page .au-ranking .au-rank-name span{overflow-wrap:anywhere}
@container content (max-width:900px){
.au-page .au-ranking tr>:nth-child(9),.au-page .au-requests tr>:nth-child(6){display:none}
.au-page .au-details-grid{gap:17px;padding:14px}
.au-page .au-stats strong{font-size:clamp(19px,3.1cqw,28px)}
.au-page .au-requests td,.au-page .au-requests th{font-size:12px}
.au-page .au-stats strong+small{font-size:11px}
}
@container content (max-width:760px){
.au-page .au-ranking tr>:nth-child(2),.au-page .au-ranking tr>:nth-child(4),
.au-page .au-requests tr>:nth-child(3),.au-page .au-requests tr>:nth-child(4),
.au-page .au-time-detail tr>:nth-child(4),.au-page .au-time-detail tr>:nth-child(6){display:none}
.au-page .au-requests tr>:nth-child(5){white-space:nowrap}
.au-page .au-details-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.au-page .au-facts:last-child{grid-column:1/-1}
.au-page .au-facts:last-child dl{grid-template-columns:repeat(2,minmax(0,1fr));column-gap:19px}
.au-page .au-row-name{gap:2px}
.au-page .au-stats>div{padding-inline:8px}
}
@container content (max-width:610px){
.au-page .au-ranking tr>:nth-child(3),.au-page .au-ranking tr>:nth-child(6),
.au-page .au-requests tr>:nth-child(5),.au-page .au-requests tr>:nth-child(7){display:none}
.au-page .au-details-grid{grid-template-columns:minmax(0,1fr);gap:18px}
.au-page .au-facts:last-child dl{grid-template-columns:minmax(0,1fr)}
.au-page .au-row-filter{flex-basis:100%}
.au-page .au-table-tools .au-flex{flex:1;justify-content:space-between}
.au-page .au-ranking .au-session-name{min-width:0;max-width:100%}
.au-page .au-ranking .au-session-name small{overflow-wrap:anywhere}
.au-page .au-time-detail{padding:12px}
.au-page .au-time-detail tr>:first-child{min-width:78px}
.au-page .au-time-detail td,.au-page .au-time-detail th{font-size:11px;padding:8px 3px}
.au-page .au-time-detail tr>:first-child{position:sticky;left:0;background:var(--sub);z-index:1}
.au-page .au-time-detail thead tr>:first-child{z-index:2}
.au-page .au-requests tr>:first-child{min-width:76px}
.au-page .au-requests td,.au-page .au-requests th{padding:9px 4px}
.au-page .au-requests td:last-child small{max-width:100px}
.au-page .au-requests .au-detail-row td small{max-width:none}
.au-page .au-stats>div:nth-child(4){padding-left:0}
.au-page .au-ranking .au-reveal{width:22px;min-width:22px}
}
@container content (max-width:415px){
.au-page .au-stats>div:nth-child(even){padding-left:0}
.au-page .au-stats>div:first-child strong{font-size:26px}
.au-page .au-inspect{margin-top:14px}
.au-page .au-peak{gap:5px;font-size:12px}
.au-page .au-requests .au-row-name{gap:0}
.au-page .au-requests tr>:nth-child(2){max-width:105px}
.au-page .au-table td:first-child{overflow-wrap:anywhere}
.au-page .au-ranking td:not(:first-child){white-space:normal;overflow-wrap:anywhere}
}
/* 币种面板挂在当前文档的顶层。宿主分栏或窄窗口下仍能滚动搜索结果并使用键盘退出。 */
.au-page .au-currency-dialog{padding:0;border:1px solid var(--rule);width:min(430px,94vw,96cqw);max-height:92vh;border-radius:22px;background:var(--card);color:var(--ink);font:inherit;box-shadow:0 18px 90px #07162b38;margin:auto}
.au-currency-dialog::backdrop{background:rgba(18,28,45,.27);backdrop-filter:blur(4px)}
.au-fx-inner,.au-wallet,.au-connect-form,.au-credentials,.au-connections,.au-quota-header,.au-wallet-value,.au-fx-custom{display:flex;flex-direction:column;gap:14px;min-width:0}
.au-fx-inner{padding:20px;max-height:90vh;gap:12px}
.au-page .au-fx-inner .au-search,.au-page .au-platforms .au-search{flex:0 0 auto;background:var(--bg)}
.au-fx-summary,.au-wallet-value,.au-connect-warning{background:var(--tint);border-radius:14px;padding:12px 14px}
.au-fx-summary small{display:block;margin-top:3px}
.au-fx-list{overflow:auto;min-height:84px;max-height:42vh;overscroll-behavior:contain;scrollbar-width:thin}
.au-fx-heading{color:var(--dim);font-size:12px;padding:8px 8px 5px;font-weight:600}
.au-page button.au-fx-row,.au-page button.au-platform{width:100%;justify-content:flex-start;padding:10px;white-space:normal;text-align:left}
.au-fx-row>span{display:grid;grid-template-columns:54px minmax(0,1fr) auto;gap:7px;align-items:center;width:100%;overflow-wrap:anywhere}
.au-page .au-fx-row[aria-pressed=true],.au-page .au-platform[aria-pressed=true]{color:var(--blue);background:var(--select)}
.au-page .au-fx-row[aria-pressed=true] small,.au-page .au-platform[aria-pressed=true] small{color:inherit}
.au-ledger{display:flex;align-items:center;font-size:12px;color:var(--dim);gap:6px;cursor:pointer}
.au-ledger input{accent-color:var(--hot)}
.au-page a{font-size:13px;text-decoration:none;color:var(--blue)}
.au-page a:hover{text-decoration:underline}
.au-fx-custom,.au-quota-header>.au-split+.au-split,.au-connection-grid{padding-top:14px;border-top:1px solid var(--rule)}
.au-fx-custom input,.au-credentials input,.au-credentials select{background:var(--bg);border:1px solid var(--rule);border-radius:10px;padding:9px 10px;color:var(--ink);font:inherit;min-width:0;width:100%}
.au-fx-custom input{flex:1 1 74px}
.au-fx-custom input:focus,.au-credentials input:focus,.au-credentials select:focus{outline:2px solid var(--hot)}
.au-page .au-wallet,.au-page .au-quota-header,.au-page .au-connections{padding:clamp(16px,2cqw,25px)}
.au-brand-mark{width:40px;height:40px;display:grid;place-items:center;background:linear-gradient(145deg,#3596ff,#1459db);color:white;border-radius:12px;font-size:15px;font-weight:700;letter-spacing:-.4px}
.au-wallet-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:10px}
.au-wallet-value{gap:5px;padding:16px 18px;overflow-wrap:anywhere}
.au-wallet-value strong{color:var(--blue);font-weight:650;line-height:1.28;font-size:clamp(20px,2.1cqw,28px)}
.au-page .au-wallet .au-foot{margin:0}
.au-page .au-quota strong{font-size:clamp(17px,2.2cqw,24px);overflow-wrap:anywhere}
.au-connection-grid{display:grid;grid-template-columns:minmax(208px,26%) minmax(0,1fr);gap:22px}
.au-platforms{min-width:0;padding-right:16px;border-right:1px solid var(--rule)}
.au-platform-list{display:flex;flex-direction:column;gap:3px;margin-top:10px;max-height:365px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.au-platform span{display:flex;align-items:center;gap:5px;justify-content:space-between;min-width:0;width:100%}
.au-platform b{min-width:0;overflow-wrap:anywhere;font-weight:550}
.au-platform small{flex-shrink:0}
.au-connect-form{padding:4px 0;max-width:650px;overflow-wrap:anywhere;gap:10px}
.au-credentials{margin-top:4px}
.au-credentials label,.au-connect-warning{display:grid;gap:6px}
.au-credentials .au-flex{justify-content:flex-end}
.au-page .au-danger{color:#d93636}
.au-page .au-warn{color:var(--warn)}
.au-page .au-stats strong,.au-page .au-project>span:last-child,.au-page .au-legend b{overflow-wrap:anywhere}
@container (max-width:1340px){.au-update-button::after{display:none}.au-refresh-now::after{display:none}.au-page .au-toolbar>.au-pills button{padding-inline:11px}}
@container (max-width:1080px){
.au-page .au-toolbar{position:relative;gap:8px}
.au-page .au-toolbar>.au-pills{order:3;width:100%;flex:1 0 100%}
.au-page .au-toolbar>.au-pills button{flex:1;padding:7px 8px}}
@container (max-width:655px){
.au-page .au-toolbar-actions{justify-content:space-between;width:100%;gap:5px}
.au-page .au-toolbar .au-mobile-tabs .au-pills button{font-size:12px;padding:6px 8px}
.au-connection-grid{grid-template-columns:minmax(0,1fr);gap:12px}
.au-platforms{border:0;padding:0}
.au-platform-list{max-height:148px}
.au-connect-form{border-top:1px solid var(--rule);padding-top:14px}
.au-fx-inner{padding:15px}
.au-wallet-value{padding:12px}
}
@media(prefers-reduced-motion:reduce){.au-page *{animation:none!important;transition:none!important}}
`;
    return { inject: ["slots", "layout"], apply };
  },
});
