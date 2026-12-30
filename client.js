// 使用 Harness 提供的 React 实例注册原生主面板，切换页面时由宿主负责挂载和销毁。
window.__ModuleLoader__.load({
  id: "dsh-agent-usage-panel",
  factory(require) {
    "use strict";
    const { createElement: h, useEffect, useState, useRef } = require("react");
    const panel = "dsh-agent-usage-panel";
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
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: panel }, Panel),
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
    const metrics = { tokens: "Token", usd: "费用", records: "请求" };
    const errors = {
      install:
        "本机已配置的 Agent Usage 绑定失效，请检查程序位置或移除失效的绑定配置。",
      local: "仅允许在运行 Harness 的这台电脑上打开用量面板。",
      login: "本机 Harness 登录会话不可用，请从已启动的客户端重新打开。",
      busy: "上次查询还在执行，请稍后再试。",
      timeout: "查询超时，请稍后重试或缩短统计时间。",
      ledger: "无法读取本机账本，或所选会话已变化。请返回并刷新。",
      input: "筛选条件有误，请重新选择。",
      offline: "插件服务未连接，请确认已启用插件并重新打开 Harness。",
    };
    const fmt = (n, digits = 0) =>
      n == null
        ? "—"
        : Number(n).toLocaleString("zh-CN", { maximumFractionDigits: digits });
    const money = (n) =>
      n == null
        ? "—"
        : n > 0 && n < 0.000001
          ? "<$0.000001"
          : "$" +
            Number(n).toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: n < 0.01 ? 6 : 4,
            });
    const when = (t) =>
      !t
        ? "—"
        : new Date(t * 1000).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          });
    const ratio = (a, b) => (b ? fmt((100 * a) / b, 1) + "%" : "—");
    const compact = (n) =>
      n >= 1e6
        ? fmt(n / 1e6, 2) + "M"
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
    const meter = (percent) =>
      el(
        "bar",
        h("i", { style: { width: Math.min(100, Math.max(0, percent)) + "%" } }),
      );
    async function query(body, signal) {
      const response = await fetch("/dsh-agent-usage-panel/v1/query", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Usage": "harness",
        },
        body: JSON.stringify(body),
        signal,
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      return value;
    }

    function Stats({ s }) {
      const card = (label, value, meta, color) =>
        el(
          "metric",
          el("k", h("i", { style: { background: color } }), label),
          h("strong", null, value),
          sm(meta),
        );
      return el(
        "metrics",
        card(
          "Token 总量",
          fmt(s.tokens),
          "输入 " + fmt(s.input) + " · 输出 " + fmt(s.output),
          "var(--hot)",
        ),
        card(
          "已计价费用",
          money(s.priced_subtotal_usd),
          "上报 " + money(s.reported_usd) + " · 估算 " + money(s.estimated_usd),
          "#8d76ed",
        ),
        card(
          "缓存命中率",
          ratio(s.cached_input, s.input),
          "读取 " + fmt(s.cached_input) + " · 写入 " + fmt(s.cache_write),
          "#18b69b",
        ),
        card(
          "请求次数",
          fmt(s.records),
          fmt(s.sessions) + " 个会话 · " + fmt(s.errors) + " 次失败",
          "#f2a532",
        ),
      );
    }
    function gaps(s) {
      const issues = [];
      if (s.unpriced_tokens)
        issues.push(
          fmt(s.unpriced_tokens) + " Token 未定价，费用小计未包含这部分消耗",
        );
      if (s.unmetered_records)
        issues.push(fmt(s.unmetered_records) + " 条记录未提供 Token");
      for (const [k, label] of [
        ["workbuddy", "WorkBuddy"],
        ["trae", "TRAE"],
        ["qoder", "Qoder"],
      ]) {
        const n = s[k + "_credits"];
        if (n != null) issues.push(label + " 积分 " + fmt(n, 4));
      }
      return issues.length ? el("note au-warn", issues.join(" · ")) : null;
    }
    // 只在相邻采样点之间使用水平切线。鼠标与键盘均吸附到原始汇总点，不以曲线插值计费。
    function Trend({ data }) {
      const [metric, setMetric] = useState("tokens"),
        points = data.trend;
      const [active, setActive] = useState(null);
      const max = Math.max(...points.map((p) => p[metric])) || 1;
      const ceil = 10 ** Math.floor(Math.log10(max));
      const cap = (Math.ceil((max / ceil) * 2) / 2) * ceil;
      const n = points.length - 1,
        x = (i) => (1000 * i) / n,
        y = (p) => 148 - (141 * p[metric]) / cap;
      const path = points
        .map((p, i) =>
          i === 0
            ? "M0 " + y(p)
            : "C" +
              (x(i) - 500 / n) +
              " " +
              y(points[i - 1]) +
              " " +
              (x(i) - 500 / n) +
              " " +
              y(p) +
              " " +
              x(i) +
              " " +
              y(p),
        )
        .join(" ");
      const label = (p) =>
        data.grain === "hour"
          ? p.label + ":00"
          : p.label.slice(5).replace("-", "/");
      const val = (v) => (metric === "usd" ? money(v) : fmt(v));
      const idx =
        active == null
          ? points.reduce(
              (best, p, i) => (p[metric] >= points[best][metric] ? i : best),
              0,
            )
          : Math.min(active, n);
      const p = points[idx];
      const move = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setActive(
          Math.min(
            n,
            Math.max(0, Math.round(((e.clientX - r.left) * n) / r.width)),
          ),
        );
      };
      function key(e) {
        const next = {
          ArrowLeft: idx - 1,
          ArrowRight: idx + 1,
          Home: 0,
          End: n,
        }[e.key];
        if (next != null) {
          e.preventDefault();
          setActive(Math.min(n, Math.max(0, next)));
        }
      }
      return el(
        "card au-fade",
        el(
          "split",
          title("用量趋势"),
          pills("趋势指标", metrics, metric, setMetric),
        ),
        el(
          "point",
          sm((active == null ? "峰值 · " : "") + label(p)),
          h(
            "b",
            null,
            val(p[metric]) +
              (metric === "tokens"
                ? " Token"
                : metric === "records"
                  ? " 次"
                  : ""),
          ),
          sm(
            [
              metric !== "tokens" && fmt(p.tokens) + " Token",
              metric !== "usd" && money(p.usd),
              metric !== "records" && fmt(p.records) + " 次请求",
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        ),
        el(
          "chart",
          el(
            "axis",
            ...[1, 0.75, 0.5, 0.25, 0].map((f) =>
              txt(
                metric === "usd"
                  ? "$" + fmt(f * cap, cap < 0.1 ? 5 : 3)
                  : compact(cap * f),
              ),
            ),
          ),
          h(
            "div",
            {
              className: "au-track",
              tabIndex: 0,
              role: "slider",
              "aria-label": "查看趋势数据",
              "aria-valuemin": 0,
              "aria-valuemax": n,
              "aria-valuenow": idx,
              "aria-valuetext": label(p) + " " + val(p[metric]),
              onKeyDown: key,
              onPointerMove: move,
              onPointerDown: move,
              onPointerLeave: () => setActive(null),
            },
            h(
              "svg",
              {
                viewBox: "0 0 1000 148",
                preserveAspectRatio: "none",
                "aria-hidden": true,
              },
              h(
                "defs",
                null,
                h(
                  "linearGradient",
                  { id: "au-sky", x1: 0, x2: 0, y1: 0, y2: 1 },
                  h("stop", {
                    offset: "0%",
                    stopColor: "#268eff",
                    stopOpacity: 0.25,
                  }),
                  h("stop", {
                    offset: "100%",
                    stopColor: "#268eff",
                    stopOpacity: 0.015,
                  }),
                ),
              ),
              ...[7, 42.25, 77.5, 112.75, 148].map((y) =>
                h("line", {
                  className: "au-grid",
                  x1: 0,
                  x2: 1000,
                  y1: y,
                  y2: y,
                }),
              ),
              h("path", {
                d: path + " L1000 148 L0 148 Z",
                fill: "url(#au-sky)",
              }),
              h("path", {
                d: path,
                fill: "none",
                stroke: "var(--hot)",
                strokeWidth: 2.7,
                strokeLinecap: "round",
                vectorEffect: "non-scaling-stroke",
              }),
            ),
            h(
              "div",
              { className: "au-cursor", style: { left: x(idx) / 10 + "%" } },
              h("b", { style: { top: y(p) + "px" } }),
            ),
          ),
          el(
            "x",
            ...Array.from({ length: 7 }, (_, j) =>
              txt(label(points[Math.round((n * j) / 6)])),
            ),
          ),
        ),
      );
    }

    function table(headers, rows) {
      return el(
        "table",
        h(
          "table",
          null,
          h(
            "thead",
            null,
            h("tr", null, ...headers.map((v) => h("th", { scope: "col" }, v))),
          ),
          h(
            "tbody",
            null,
            ...rows.map((cells) =>
              h("tr", null, ...cells.map((v) => h("td", null, v))),
            ),
          ),
        ),
      );
    }
    function Rankings({
      data,
      dimension,
      setDimension,
      selectSession,
      selectModel,
    }) {
      const [count, setCount] = useState(8);
      const [sort, setSort] = useState("priced_subtotal_usd");
      useEffect(() => setCount(8), [data]);
      const rows = [...data.rows].sort(
        (a, b) => b[sort] - a[sort] || b.tokens - a.tokens,
      );
      const headings = [
        views[dimension],
        "Token",
        "输入 / 输出",
        "缓存读取",
        "请求 / 会话",
        "上报 / 估算",
        "已计价费用",
      ];
      return el(
        "card au-fade",
        el(
          "split",
          title("消耗明细"),
          pills(
            "排序依据",
            {
              priced_subtotal_usd: "按费用",
              tokens: "按 Token",
              records: "按请求",
            },
            sort,
            setSort,
          ),
        ),
        h(
          "div",
          { style: { marginTop: 13, display: "flex", minWidth: 0 } },
          pills("明细维度", views, dimension, setDimension),
        ),
        !rows.length
          ? el("empty", "此范围还没有计量记录，请尝试同步日志或更改统计周期。")
          : table(
              headings,
              rows.slice(0, count).map((r) => {
                let label = r.label || "未标注";
                if (dimension === "session" && /^[a-f0-9]{12}$/.test(label))
                  label = btn(
                    label + " ›",
                    () => selectSession(r.label),
                    "link",
                  );
                if (dimension === "model" && r.label && r.label.length <= 160)
                  label = btn(label + " ›", () => selectModel(r.label), "link");
                return [
                  txt(label, sm(when(r.last))),
                  txt(
                    fmt(r.tokens),
                    meter((100 * r.tokens) / (data.summary.tokens || 1)),
                  ),
                  txt(fmt(r.input), sm(fmt(r.output))),
                  txt(fmt(r.cached_input), sm(ratio(r.cached_input, r.input))),
                  txt(fmt(r.records), sm(fmt(r.sessions))),
                  txt(money(r.reported_usd), sm(money(r.estimated_usd))),
                  txt(
                    h("b", null, money(r.priced_subtotal_usd)),
                    r.unpriced_tokens
                      ? sm("未定价 " + fmt(r.unpriced_tokens))
                      : null,
                  ),
                ];
              }),
            ),
        el(
          "split",
          sm(
            "按账本费用取前 100 组 · 已显示 " +
              Math.min(count, rows.length) +
              " 组",
          ),
          rows.length > count &&
            btn("显示更多", () => setCount(count + 15), "link"),
        ),
      );
    }
    function Session({ sid, data, back }) {
      return el(
        "card au-fade",
        el("split", title("会话 " + sid), btn("返回会话列表", back, "link")),
        el(
          "point",
          sm(when(data.summary.first) + " — " + when(data.summary.last)),
          sm(
            "显示最近 " +
              fmt(data.items.length) +
              " / " +
              fmt(data.summary.records) +
              " 条请求",
          ),
        ),
        table(
          [
            "时间",
            "模型 / 角色",
            "输入 / 缓存读",
            "输出 / 推理",
            "耗时",
            "状态",
            "费用 / 来源",
          ],
          data.items.map((r) => [
            when(r.stamp),
            txt(r.model, sm(r.role)),
            txt(fmt(r.inp), sm(fmt(r.cache))),
            txt(fmt(r.out), sm(fmt(r.reason))),
            r.latency == null ? "—" : fmt(r.latency) + " ms",
            r.status || "—",
            r.unknown
              ? txt("未定价", sm(fmt(r.unknown) + " Token"))
              : txt(money(r.usd), sm(r.price_source)),
          ]),
        ),
      );
    }
    function Quota({ items, scope }) {
      return h(
        "div",
        { className: "au-fade" },
        el(
          "card",
          title(scope === "dsh" ? "DeepSeek 额度快照" : "全部平台额度快照"),
          el(
            "foot",
            "按平台保存最近一次查询结果。请在 Agent Usage 账号中心更新余额，点击这里的刷新即可读取。API 余额与 Harness 订阅额度分开计算。",
          ),
        ),
        h("div", { style: { height: 12 } }),
        items.length
          ? el(
              "list",
              ...items.map((q) => {
                const unavailable = q.expired || q.disabled;
                const cost = q.kind === "cost",
                  v = cost ? q.used : q.remaining;
                return el(
                  "card",
                  el(
                    "split",
                    h("b", null, q.name),
                    sm(
                      q.shared
                        ? "共享额度"
                        : cost
                          ? "费用"
                          : q.kind === "balance"
                            ? "余额"
                            : "剩余额度",
                    ),
                  ),
                  h(
                    "strong",
                    null,
                    unavailable
                      ? q.disabled
                        ? "已停用"
                        : "已过期"
                      : v == null
                        ? "暂无数据"
                        : fmt(v, 5) + " " + (q.unit || ""),
                  ),
                  !unavailable &&
                    q.limit > 0 &&
                    v != null &&
                    meter((v * 100) / q.limit),
                  !unavailable &&
                    (q.used != null || q.limit != null) &&
                    el(
                      "foot",
                      "已用 " + fmt(q.used, 4) + " · 上限 " + fmt(q.limit, 4),
                    ),
                  q.models?.length > 0 && el("foot", q.models.join(" · ")),
                  el(
                    "foot",
                    "记录于 " +
                      when(q.at) +
                      (q.reset
                        ? " · 重置 " + when(q.reset)
                        : " · 未提供重置时间"),
                  ),
                );
              }),
            )
          : el(
              "card au-empty",
              title("尚无可用快照"),
              "平台未提供或尚未连接账号时，余额与重置时间保持未知。",
            ),
      );
    }

    function Panel() {
      const [scope, setScope] = useState("dsh"),
        [days, setDays] = useState(7),
        [dimension, setDimension] = useState("model");
      const [model, setModel] = useState(),
        [sid, setSid] = useState(),
        [tab, setTab] = useState("dashboard");
      const [refetch, setRefetch] = useState(0),
        [result, setResult] = useState(null),
        [err, setError] = useState("");
      const [scanning, setScanning] = useState(false),
        [notice, setNotice] = useState("");
      const page = useRef(null),
        busy = useRef(null);
      const isQuota = tab === "quota";
      const standalone = result?.value?.engine === "native";
      const request = isQuota
        ? { view: "quota", scope }
        : {
            view: sid ? "session" : "dashboard",
            scope,
            days,
            dimension,
            model,
            session: sid,
          };
      const key = JSON.stringify(request);
      const current = result?.key === key ? result : null,
        data = current?.value;
      const loading = !err && (!data || current.refresh !== refetch);
      const refresh = () => {
        setError("");
        setRefetch((v) => v + 1);
      };
      const top = () => page.current?.scrollTo({ top: 0 });
      const reset = () => {
        setSid(undefined);
        setModel(undefined);
        setNotice("");
      };
      // 切换筛选时取消旧请求，防止慢查询覆盖新账单或会话的内容。
      useEffect(() => {
        const controller = new AbortController();
        setError("");
        query(JSON.parse(key), controller.signal)
          .then((value) => {
            if (!controller.signal.aborted)
              setResult({
                key,
                value,
                refresh: refetch,
                at: Date.now() / 1000,
              });
          })
          .catch((e) => {
            if (!controller.signal.aborted)
              setError(errors[e.message] || errors.offline);
          });
        return () => controller.abort();
      }, [key, refetch]);
      useEffect(() => () => busy.current?.abort(), []);
      async function sync() {
        if (busy.current) return;
        const controller = new AbortController();
        busy.current = controller;
        setScanning(true);
        setNotice("");
        try {
          const s = await query({ view: "scan" }, controller.signal);
          if (controller.signal.aborted) return;
          setNotice(
            s.engine === "native"
              ? "本地日志已刷新 · " +
                  fmt(s.total) +
                  " 条去重请求" +
                  (s.warnings ? " · " + fmt(s.warnings) + " 项读取提示" : "")
              : (s.exists
                  ? "Harness 新增 " + fmt(s.added) + " 条"
                  : "未发现 Harness 日志目录") +
                  " · 全部来源新增 " +
                  fmt(s.total) +
                  " 条" +
                  (s.warnings
                    ? " · " +
                      fmt(s.warnings) +
                      " 条解析提示，请在 Agent Usage 查看"
                    : ""),
          );
          refresh();
        } catch (e) {
          if (!controller.signal.aborted)
            setNotice(errors[e.message] || errors.offline);
        } finally {
          busy.current = null;
          setScanning(false);
        }
      }
      const detail = !!sid && !isQuota;
      return h(
        "section",
        { className: "au-page", ref: page, "aria-label": "Agent Usage" },
        h("style", null, css),
        el(
          "main",
          el(
            "head",
            el(
              "flex",
              el("brand", h(Icon)),
              el("heading", sm("AGENT USAGE"), h("h1", null, "用量分析")),
            ),
            el(
              "flex",
              btn(loading ? "读取中…" : "刷新", refresh, "", {
                disabled: loading || scanning,
                title: "重新读取本机账本和额度快照",
              }),
              !isQuota &&
                btn(scanning ? "同步中…" : "同步日志", sync, "primary", {
                  disabled: scanning,
                  title: "读取本机启用的日志来源，不查询平台账号",
                }),
            ),
          ),
          el(
            "tools",
            standalone
              ? el("dim", "DeepSeek Harness · 本地会话")
              : pills(
                  "统计范围",
                  { dsh: "DeepSeek Harness", all: "全部 Agent" },
                  scope,
                  (id) => {
                    if (id !== scope) {
                      reset();
                      setScope(id);
                    }
                  },
                ),
            el(
              "flex",
              !standalone &&
                pills(
                  "页面",
                  { dashboard: "用量", quota: "额度" },
                  tab,
                  setTab,
                ),
              !isQuota &&
                pills(
                  "统计周期",
                  { 1: "今天", 7: "7 天", 30: "30 天" },
                  days,
                  (d) => {
                    setSid(undefined);
                    setDays(Number(d));
                  },
                ),
            ),
          ),
          !isQuota &&
            (model || detail) &&
            el(
              "split",
              el(
                "flex",
                model &&
                  btn(
                    "模型 · " + model + " ×",
                    () => {
                      setModel(undefined);
                      setSid(undefined);
                      setDimension("model");
                    },
                    "link",
                  ),
                detail && btn("‹ 会话列表", () => setSid(undefined), "link"),
              ),
              detail && sm("当前仅统计所选会话"),
            ),
          notice &&
            !isQuota &&
            h("div", { role: "status", className: "au-note" }, notice),
          loading &&
            h("div", {
              role: "status",
              "aria-label": "正在读取本机账本",
              className: "au-loading",
            }),
          err &&
            h(
              "div",
              { role: "alert", className: "au-card au-split" },
              txt(err),
              btn("重试", refresh, "link"),
            ),
          data &&
            (isQuota
              ? h(Quota, { items: data.items, scope })
              : h(
                  "div",
                  { className: "au-results", style: { display: "contents" } },
                  h(Stats, { s: data.summary }),
                  data.warning && el("note au-warn", data.warning),
                  gaps(data.summary),
                  detail
                    ? h(Session, { sid, data, back: () => setSid(undefined) })
                    : h(Trend, { data }),
                  !detail &&
                    h(Rankings, {
                      data,
                      dimension,
                      setDimension,
                      selectSession: (id) => {
                        setSid(id);
                        top();
                      },
                      selectModel: (id) => {
                        setModel(id);
                        setDimension("session");
                        top();
                      },
                    }),
                  el(
                    "foot",
                    data.from +
                      " 至 " +
                      data.to +
                      " · 最近记录 " +
                      when(data.summary.last) +
                      " · " +
                      data.note,
                  ),
                )),
          data &&
            el(
              "foot",
              (standalone ? "本机会话 · 读取于 " : "本机账本 · 读取于 ") +
                when(current.at) +
                " · 仅统计已接入的数据源",
            ),
        ),
      );
    }
    const css = `
.au-page{
 --bg:#f5f6f9;--card:#fff;--ink:#172031;--dim:#606d80;--rule:rgba(50,69,104,.105);--sub:#f0f3f7;--blue:#0969db;--tint:#ebf4ff;--up:#087c68;--warn:#995305;--hot:#1a80f6;
 --shade:0 1px 2px #283f6505,0 5px 18px #283f6505;
 flex:1 1 0;min-width:0;min-height:0;width:100%;height:100%;overflow:auto;overscroll-behavior:contain;container-type:inline-size;
 color:var(--ink);background:var(--bg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;font-variant-numeric:tabular-nums;user-select:text;text-align:left
}
body[data-ds-dark-theme] .au-page{
 --bg:#15161a;--card:#202228;--ink:#f4f6fb;--dim:#acb4c3;--rule:#ffffff1c;--sub:#2b3039;--blue:#79baff;--tint:#1d3654;--up:#59d2b2;--warn:#ffc177;--hot:#53a6ff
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
.au-page .au-main{max-width:1380px;margin:auto;padding:clamp(21px,3.1cqw,44px);display:grid;grid-template-columns:minmax(0,1fr);gap:17px}
.au-head,.au-flex,.au-split,.au-tools,.au-pills{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.au-head,.au-split,.au-tools{justify-content:space-between}
.au-head .au-brand{display:grid;place-items:center;background:linear-gradient(155deg,#57beff,#0769ee);color:white;width:44px;height:44px;border-radius:13px;box-shadow:0 4px 12px #0974ff24}
.au-brand svg{width:28px;height:28px}
.au-page .au-head{margin-bottom:3px}
.au-page .au-head .au-flex{gap:12px}
.au-page .au-head small{font-size:11px;letter-spacing:.6px;font-weight:600}
.au-pills{background:var(--sub);border-radius:11px;gap:1px;flex-wrap:nowrap;max-width:100%;overflow:auto;padding:3px;scrollbar-width:thin}
.au-tools .au-pills{background:var(--rule)}
.au-pills button{background:none;color:var(--dim);padding:6px 12px;border-radius:8px;font-size:12px}
.au-pills button[aria-pressed=true]{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px #24335b20}
.au-card,.au-metric{background:var(--card);border:1px solid var(--rule);box-shadow:var(--shade);border-radius:19px;min-width:0}
.au-card{padding:20px 22px}
.au-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}
.au-metric{padding:17px 19px;display:flex;flex-direction:column;gap:6px}
.au-metric strong{font-size:clamp(20px,2.4cqw,31px);font-weight:650;letter-spacing:-.8px;line-height:1.2;overflow-wrap:anywhere}
.au-metric:first-child strong{color:var(--blue)}
.au-metric .au-k{font-size:13px;font-weight:550;display:flex;align-items:center;gap:7px}
.au-k i,.au-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--hot)}
.au-page .au-note{padding:10px 14px;border-radius:12px;background:var(--tint);color:var(--blue);font-size:13px;overflow-wrap:anywhere}
.au-page .au-warn{color:var(--warn)}
.au-page .au-chart{position:relative;margin-top:17px;padding-left:66px}
.au-chart svg{width:100%;height:148px;display:block;overflow:visible}
.au-chart .au-grid{stroke:var(--rule);stroke-width:1;vector-effect:non-scaling-stroke;stroke-dasharray:4 4}
.au-axis{position:absolute;left:0;width:59px;top:-8px;height:163px;display:flex;justify-content:space-between;flex-direction:column;text-align:right;font-size:11px;color:var(--dim)}
.au-page .au-x{display:flex;align-items:start;justify-content:space-between;margin:10px -7px 0;color:var(--dim);font-size:11px}
.au-page .au-track{position:relative;cursor:crosshair;touch-action:pan-y}
.au-page .au-cursor{position:absolute;top:0;bottom:0;border-left:1px dashed var(--blue);pointer-events:none}
.au-cursor b{position:absolute;border:2px solid var(--card);height:12px;width:12px;background:var(--hot);border-radius:99px;box-shadow:0 0 0 4px #278aff26;transform:translate(-55%,-50%)}
.au-page .au-track:focus-visible{outline:2px solid var(--hot)}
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
.au-list strong{display:block;font-size:23px;margin:12px 0 7px;letter-spacing:-.4px}
.au-page .au-empty{text-align:center;padding:36px 12px;color:var(--dim)}
.au-page .au-empty h2{color:var(--ink);margin-bottom:8px}
.au-page .au-foot{font-size:12px;color:var(--dim);line-height:1.7}
.au-page .au-fade{animation:auFade .26s ease-out}
.au-page .au-loading{width:100%;height:4px;border-radius:4px;background:linear-gradient(90deg,var(--tint),var(--hot),var(--tint));background-size:200%;animation:auPulse 1.45s linear infinite}
@keyframes auPulse{to{background-position:-200%}}
@keyframes auGrow{from{transform:scaleX(0)}}
@keyframes auFade{from{opacity:.3;transform:translateY(3px)}}
@container (max-width:850px){.au-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.au-page .au-main{gap:13px}.au-page .au-card{padding:16px}.au-page .au-metric strong{font-size:23px}}
@container (max-width:540px){.au-page .au-main{padding:18px 12px;gap:12px}.au-page h1{font-size:22px}.au-page .au-head{align-items:start}.au-page .au-metric{gap:5px;padding:12px}.au-page .au-metric strong{font-size:19px}.au-page .au-metrics{gap:8px}.au-page .au-card{padding:14px}.au-page .au-chart{padding-left:48px}.au-axis{width:41px}.au-pills button{padding:6px 9px}.au-page .au-brand{display:none}.au-page .au-head .au-flex{gap:6px}.au-page .au-head button{font-size:12px;padding:8px 10px}}
@media(prefers-reduced-motion:reduce){.au-page *{animation:none!important;transition:none!important}}
`;
    return { inject: ["slots", "layout"], apply };
  },
});
