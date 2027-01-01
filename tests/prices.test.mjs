import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createNative, nativePrices, parseDeepSeekPrices} from "../native.js";
import {watchPrices} from "../host.js";

// 故意交换 Pro / Flash 列，并让峰时价不等于两倍，防止把固定倍率或列下标误当实时报价。
function page(input = ".18") {
  const rows = [
    ["MODEL","deepseek-v4-pro","deepseek-flash<sup>(1)</sup>"],
    ["PRICING","1M INPUT TOKENS<br>(CACHE HIT)","OFF-PEAK","$0.022","$0.004"],
    ["PEAK","$0.044","$0.007"],
    ["1M INPUT TOKENS<br>(CACHE MISS)","OFF-PEAK","$0.66","$0"+input],
    ["PEAK","$1.32","$0.40"],
    ["1M OUTPUT TOKENS","OFF-PEAK","$1.98","$0.60"],
    ["PEAK","$3.96","$1.50"],
  ];
  return "<table>"+rows.map(r=>"<tr><td>"+r.join("</td><td>")+"</td></tr>").join("")+
    "</table>Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday.";
}
async function home(t) {
  const dir = await mkdtemp(join(tmpdir(),"usage-price-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const today = "2027-02-01";
test("官方美元表按列名匹配，拒绝错位、截断、异常数值、单位或峰时变化",()=>{
  const raw = page();
  assert.deepEqual(parseDeepSeekPrices(raw,today),{day:today,
    flash:[[.18,.004,.6],[.4,.007,1.5]],pro:[[.66,.022,1.98],[1.32,.044,3.96]]});
  for (const bad of [raw.slice(0,180),raw.replace("01:00","10:00"),raw.replace("1M","1K"),
    raw.replace("$0.40","$-1"),raw.replace("$1.50","$0"),raw.replace("$0.66","￥0.66"),
    raw.replace("deepseek-v4-pro","deepseek-flash"),raw.replace("CACHE HIT","CACHE MISS")])
    assert.throws(()=>parseDeepSeekPrices(bad,today));
});

test("同日并发只下载一次，重启复用，各目录独立，失败保留旧价并按小时退避", async t=>{
  const dir = await home(t), other = await home(t), signal = new AbortController().signal;
  let at = new Date(2027,1,1,23,50).getTime(), calls = 0, html = page();
  const make = (root=dir)=>nativePrices(root,async (url,opts)=>{
    assert.equal(url,"https://api-docs.deepseek.com/quick_start/pricing/");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.credentials,"omit");
    assert.deepEqual(opts.headers,{Accept:"text/html"});
    assert.equal(opts.body,undefined);
    calls++;
    if (!html) throw new Error("offline");
    return new Response(html);
  },()=>at);
  const book = make();
  await Promise.all([book.update(signal),book.update(signal)]);
  assert.equal(calls,1);
  const saved = book.snapshot().success;
  assert.equal(saved,at);
  await make().update(signal);
  assert.equal(calls,1);
  const separate = make(other);
  assert.equal(separate.snapshot().success,0);
  await separate.update(signal);
  assert.equal(calls,2);
  at += 20*60*1000;
  html = "";
  await book.update(signal);
  await make().update(signal);
  assert.equal(calls,3);
  assert.equal(make().snapshot().success,saved);
  at += 3600000;
  html = "<html>gateway</html>";
  await book.update(signal);
  assert.equal(make().snapshot().history[0].flash[0][0],.18);
  at += 3600000;
  html = page(".23");
  await book.update(signal);
  assert.equal(calls,5);
  assert.deepEqual(make().snapshot().history.map(r=>r.flash[0][0]),[.18,.23]);
  const raw = await readFile(join(dir,"dsh-agent-usage-panel-prices.json"),"utf8");
  assert.doesNotMatch(raw,/https|session|token|request|gateway/i);
});

test("缓存中的逐次费用与项目总计同步更新，按记录日期保留历史单价",async t=>{
  const dir = await home(t), signal = new AbortController().signal;
  let at = Date.parse("2027-02-01T02:30:00Z");
  const book = nativePrices(dir,async()=>new Response(page()),()=>at);
  const events = [{type:"session",id:"private",cwd:"/private/demo"},
    ...[at-86400000,at].map((time,i)=>({type:"assistant/message",time,
      data:{message:{id:String(i),source:{provider:"deepseek",model:"deepseek-v4-flash"}},
        usage:{inputTokens:1000000,cacheReadTokens:1000000,outputTokens:1000000}}}))];
  await writeFile(join(dir,"session.jsonl"),events.map(v=>JSON.stringify(v)).join("\n"));
  const read = createNative(dir,book), args = {from:"2027-01-29",to:"2027-02-03",dimension:"model"};
  const before = await read({tool:"dashboard",args},signal);
  await book.update(signal);
  const after = await read({tool:"dashboard",args},signal);
  const detail = await read({tool:"session",args:{...args,session:after.rankings.session[0].label}},signal);
  assert.notEqual(before.summary.priced_subtotal_usd,after.summary.priced_subtotal_usd);
  assert.deepEqual(detail.items.map(r=>r.unit_price),[[.4,.007,.4,1.5],[.15,.003,.15,.6]]);
  assert.equal(detail.items[0].price_day,book.snapshot().history[0].day);
  assert.equal(detail.items[1].price_day,"2026-12-30");
  assert.equal(after.summary.priced_subtotal_usd,2.66);
  assert.equal(after.projects[0].conversations[0].usd,2.66);
  assert.equal(detail.summary.priced_subtotal_usd,2.66);
  assert.doesNotMatch(JSON.stringify(detail),/"table"|"history"|private/);
});

test("绑定环境只运行固定 prices 命令，逐日去重、部分失败补查，宿主退出后停止",async t=>{
  const dir = await home(t), ctl = new AbortController(), queued = [];
  const previous = process.env.AGENT_USAGE_OFFLINE;
  const previousHome = process.env.AGENT_USAGE_HOME;
  delete process.env.AGENT_USAGE_OFFLINE;
  process.env.AGENT_USAGE_HOME = dir;
  t.after(()=>{ctl.abort();if(previous===undefined)delete process.env.AGENT_USAGE_OFFLINE;
    else process.env.AGENT_USAGE_OFFLINE = previous;
    if(previousHome===undefined)delete process.env.AGENT_USAGE_HOME;
    else process.env.AGENT_USAGE_HOME = previousHome;});
  let now = new Date(2027,1,1,18).getTime(), calls = 0, changes = 0;
  const exe = join(dir,"agent-usage.exe");
  const info = watchPrices({signal:ctl.signal,changed(){changes++;},locate:()=>exe,now:()=>now,
    schedule(fn,ms){queued.push({fn,ms});},
    async run(file,cmd,signal){
      assert.equal(file,exe);
      assert.equal(cmd,"prices");
      assert.ok(!signal.aborted);
      calls++;
      if (calls===2) await writeFile(join(dir,"ledger.sqlite"),"");
      return [{success:now/1000},{success:calls===1?0:now/1000}];
    }});
  assert.equal(calls,0);
  assert.equal(queued[0].ms,15000);
  const tick=()=>queued.shift().fn();
  await tick();
  assert.match(info(exe),/1\/2/);
  assert.equal(queued[0].ms,1800000);
  now+=3600000;
  await tick();await tick();
  assert.equal(calls,2);
  assert.match(info(exe),/2\/2/);
  now+=86400000;
  process.env.AGENT_USAGE_OFFLINE = "1";
  await tick();
  assert.equal(calls,2);
  delete process.env.AGENT_USAGE_OFFLINE;
  await tick();
  assert.equal(changes,3);
  ctl.abort();
  await tick();
  assert.equal(queued.length,0);
  assert.equal(calls,3);
});
