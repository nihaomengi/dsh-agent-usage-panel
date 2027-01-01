/** 仅使用隔离目录和临时密钥，不访问 npm 或当前 Harness 的配置。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createUpdater, linkReceipt, harnessReload } from "../updater.js";

const source = new URL("../",import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", source)));
const files = ["package.json",...pkg.files.filter(x => !x.includes("*")), "locale/en.json","locale/zh.json"];
const {publicKey,privateKey} = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const key = {keyid:"test",key:publicKey.export({type:"spki",format:"der"}).toString("base64")};
const registry = "https://registry.npmjs.org";
const newer = "1.0.13";

// 生成与生产包文件集相同的小型 tar，不依赖外部 npm、tar 命令或机器上的登录状态。
function candidate(version, problem) {
  const blocks = [];
  for (const path of files) {
    const bytes = path === "package.json"
      ? Buffer.from(JSON.stringify({...pkg,version,...problem === "script" ? {scripts:{install:"never"}} : {}}))
      : readFileSync(new URL(path,source));
    const header = Buffer.alloc(512);
    const badPath = problem === "path" && path === "client.js";
    header.write("package/" + (badPath ? "../escape" : path));
    header.write(bytes.length.toString(8).padStart(11,"0"),124);
    header.fill(32,148,156);
    header[156] = problem === "link" ? 50 : 48;
    header.write(header.reduce((s,n) => s+n,0).toString(8).padStart(6,"0") + "\0 ",148);
    blocks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }
  const tar = gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
  const integrity = "sha512-" + createHash("sha512").update(tar).digest("base64");
  const sig = sign("sha256",Buffer.from(pkg.name + "@" + version + ":" + integrity),privateKey).toString("base64");
  const url = registry + "/" + pkg.name + "/-/" + pkg.name + "-" + version + ".tgz";
  const doc = {name:pkg.name,version,dist:{tarball:url,integrity,
    signatures:[{keyid:key.keyid,sig:problem === "signature" ? "AA==" : sig}]}};
  return {tar:problem === "digest" ? Buffer.from("bad") : tar,url,doc};
}

function setup(t, {version=newer, problem, manager, beforeDownload, move, hotReload}={}) {
  const home = mkdtempSync(join(tmpdir(),"usage-updates-"));
  const root = manager ? join(home,"node_modules",pkg.name) : join(home,pkg.name);
  mkdirSync(join(root,"locale"),{recursive:true});
  for (const file of files) copyFileSync(new URL(file,source),join(root,file));
  if (!manager) writeFileSync(join(root,".agent-usage-link.json"),linkReceipt(root));
  const release = candidate(version, problem);
  const calls = [], timers = [];
  const request = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect,"error");
    assert.equal(opts.credentials,"omit");
    if (problem === "offline") return new Response("",{status:503});
    if (url === release.url) {
      await beforeDownload?.();
      return new Response(release.tar);
    }
    assert.equal(url,registry + "/" + pkg.name + "/latest");
    return Response.json(release.doc);
  };
  let controller, time = 1700000000000;
  function start() {
    controller?.abort();
    controller = new AbortController();
    const api = createUpdater({root, home, signal:controller.signal, request, key, move, manager:()=>manager,
      hotReload:hotReload?.(controller),
      now:()=>time, schedule(fn, delay) {timers.push({fn,delay});}});
    return (op="status",mode)=>api({view:"update",op,mode});
  }
  t.after(() => { controller.abort(); rmSync(home,{recursive:true,force:true}); });
  return {api:start(), start, stop:()=>controller.abort(), root, calls, timers,
    advance:ms=>{time+=ms;}, store:join(home,pkg.name+"-updates"),
    disk:()=>JSON.parse(readFileSync(join(root,"package.json"))).version};
}

test("后台检查按日运行，原目录完整备份，重启后读取新版本", async t => {
  const a = setup(t);
  assert.equal((await a.api()).mode,"auto");
  assert.equal(a.calls.length,0);
  assert.equal(a.timers[0].delay,15000);
  const original = linkReceipt(a.root);
  const result = await a.timers[0].fn();
  assert.equal(result.error,undefined);
  assert.equal(result.pending,newer);
  assert.equal(a.disk(),newer);
  assert.equal(a.calls.length,2);
  const backup = readdirSync(a.store).find(x => x.startsWith("backup-"));
  assert.equal(linkReceipt(join(a.store,backup)),original);
  assert.equal((await a.api("install")).pending,newer);
  const next = a.start();
  assert.equal((await next()).version,newer);
  assert.equal((await next()).pending,undefined);
  assert.equal(a.timers.at(-1).delay,86400000);
  a.advance(86400000);
  assert.equal((await a.timers.at(-1).fn()).available,false);
  assert.equal(a.calls.length,3);
});

test("较旧的公开版不下载，定时和手动请求合并，关闭偏好跨重启",async t=>{
  const a = setup(t,{version:"1.0.1"});
  const [daily, manual] = await Promise.all([a.timers[0].fn(),a.api("check")]);
  assert.equal(daily.ahead,true);
  assert.equal(manual.available,false);
  assert.equal(a.calls.length,1);
  assert.equal(a.disk(),pkg.version);
  await a.api("mode","off");
  const n = a.timers.length, restarted = a.start();
  assert.equal((await restarted()).mode,"off");
  assert.equal(a.timers.length,n);
  await restarted("check");
  assert.equal(a.calls.length,2);
});

test("仅提醒不下载，确认安装时重新检查签名",async t=>{
  const a = setup(t);
  await a.api("mode","notify");
  assert.equal((await a.timers.at(-1).fn()).available,true);
  assert.equal(a.calls.length,1);
  assert.equal(a.disk(),pkg.version);
  assert.equal((await a.api("install")).pending,newer);
  assert.equal(a.calls.length,3);
});

test("切换失败会恢复完整目录，拒绝覆盖本机改动",async t=>{
  let moves = 0;
  const a = setup(t,{move:(from,to)=>{
    if (++moves === 2) throw new Error("busy");
    renameSync(from,to);
  }});
  const original = linkReceipt(a.root);
  assert.equal((await a.api("check")).error,"write");
  assert.equal(linkReceipt(a.root),original);
  writeFileSync(join(a.root,"client.js"),"custom");
  assert.equal((await a.api("check")).error,"modified");
  assert.equal(readFileSync(join(a.root,"client.js"),"utf8"),"custom");
  assert.equal(moves,2);
});

for (const [problem,code] of Object.entries({offline:"network",signature:"signature",
  digest:"digest",script:"incompatible",path:"invalid",link:"invalid"})) {
  test("异常更新保持原版不变 · " + problem, async t=>{
    const a = setup(t,{problem});
    const original = linkReceipt(a.root);
    assert.equal((await a.api("check")).error,code);
    assert.equal(linkReceipt(a.root),original);
    assert.equal(existsSync(join(a.store,"escape")),false);
  });
}

test("下载中禁用或卸载插件不会继续替换", async t=>{
  for (const stop of [false,true]) {
    const a = setup(t,{beforeDownload:()=>stop ? a.stop() : a.api("mode","off")});
    await a.api("check");
    assert.equal(a.disk(),pkg.version);
    if (!stop) assert.equal((await a.api()).mode,"off");
  }
});

test("npm 配置交给宿主安装，拒绝擅自覆盖 git 来源", async t=>{
  let backend = "git";
  const calls = [];
  const a = setup(t,{manager:{
    async listBundles(){return [{name:pkg.name,update:backend,version:pkg.version}];},
    async updateBundle(...args){calls.push(args);return {step:"install",result:{application:"restart-required"}};},
  }});
  assert.equal((await a.api("check")).error,"manual");
  assert.deepEqual(calls,[]);
  backend = "registry";
  assert.equal((await a.api("check")).pending,newer);
  assert.deepEqual(calls,[[pkg.name,newer,{registry}]]);
  assert.equal(a.disk(),pkg.version);
});

function simulatedHost({ready=true, refuses=false, dispose=true}={}) {
  const calls = [];
  let idle = ready, active, confirmed;
  const hotReload = controller => () => harnessReload({get:n => ({
    profileContext:{}, clientModules:{rebuilt:id=>calls.push(["client",id])},
    hmr:{
      runExclusive:async fn=>{
        assert.ok(!active);
        active=true;
        try {return await fn();} finally {active=false;}
      },
      reconcileProfile:async ids=>{
        assert.ok(active);
        calls.push(["host",...ids]);
        if (refuses) return {pending:[], restartReason:"module-comparison"};
        if (dispose) controller.abort();
        confirmed = true;
        return {pending:[]};
      },
    },
  })[n]},controller.signal,()=>idle);
  return {calls,hotReload,ready(){idle=true;},confirmed:()=>confirmed};
}
test("宿主空闲后按独占队列热更新，等旧实例释放后才发布前端",async t=>{
  const host=simulatedHost({ready:false});
  const a=setup(t,{hotReload:host.hotReload});
  const update=await a.api("check");
  assert.equal(update.hot,"waiting");
  assert.equal(update.pending,newer);
  assert.equal(a.timers.at(-1).delay,250);
  await a.timers.at(-1).fn();
  assert.deepEqual(host.calls,[]);
  assert.equal(a.timers.at(-1).delay,1000);
  host.ready();
  await a.timers.at(-1).fn();
  assert.deepEqual(host.calls,[["host",pkg.name],["client",pkg.name]]);
  assert.ok(host.confirmed());
  const next=await a.start()();
  assert.equal(next.version,newer);
  assert.equal(next.pending,undefined);
  assert.equal(next.hot,"ready");
  assert.equal(a.calls.length,2);
});
test("缺少 HMR、宿主要求重启或未释放旧实例时不能报已生效",async t=>{
  const plain=setup(t);
  assert.equal((await plain.api("check")).hot,"restart");
  assert.equal(await plain.api("activate"),null);
  for(const opts of [{refuses:true},{dispose:false}]) {
    const host=simulatedHost(opts);
    const a=setup(t,{hotReload:host.hotReload});
    await a.api("check");
    await a.timers.at(-1).fn();
    const status=await a.api();
    assert.equal(status.hot,"restart");
    assert.equal(status.version,pkg.version);
    assert.equal(status.pending,newer);
    assert.deepEqual(host.calls,[["host",pkg.name]]);
    assert.ok(status.retry);
    await Promise.all([a.api("activate"),a.api("activate")]);
    assert.equal(a.timers.length,3);
    assert.equal(a.calls.length,2);
  }
});
test("排队期间文件被修改、超时或卸载均不能重载",async t=>{
  for(const reason of ["modified","timeout","disposed"]) {
    const host=simulatedHost({ready:reason!=="timeout"});
    const a=setup(t,{hotReload:host.hotReload});
    await a.api("check");
    if(reason==="modified") writeFileSync(join(a.root,"client.js"),"changed");
    if(reason==="timeout") a.advance(125000);
    if(reason==="disposed") a.stop();
    await a.timers.at(-1).fn();
    assert.deepEqual(host.calls,[]);
    if(reason!=="disposed") assert.equal((await a.api()).hot,"restart");
    if(reason==="modified") assert.equal((await a.api()).error,"modified");
  }
});

test("热加载后定时器继承上次事务时，宿主重新调度一次并清理监听",async t=>{
  const calls=[];
  const a=setup(t,{hotReload:controller=>()=>harnessReload({get:n=>({
    profileContext:{},
    clientModules:{rebuilt:id=>calls.push(id)},
    hmr:{
      async runExclusive(){throw new Error("HMR transactions cannot be nested");},
      async watchConfig(file, notify){
        assert.equal(file,join(a.store,"state.json"));
        assert.ok(existsSync(file));
        await notify();
        await notify();
        return async()=>{calls.push("closed");};
      },
      async reconcileProfile(){
        calls.push("swap");
        controller.abort();
        return {pending:[]};
      },
    },
  })[n]},controller.signal,()=>true)});
  await a.timers[0].fn();
  await a.timers.at(-1).fn();
  assert.deepEqual(calls,["swap",pkg.name,"closed"]);
});

test("npm 由插件管理器负责生效，不再调用本地 profile 重载",async t=>{
  const host=simulatedHost();
  const a=setup(t,{hotReload:host.hotReload,manager:{
    async listBundles(){return [{name:pkg.name,update:"registry",version:pkg.version}];},
    async updateBundle(){return {step:"install",result:{application:"restart-required"}};},
  }});
  assert.equal((await a.api("check")).hot,"restart");
  assert.deepEqual(host.calls,[]);
  assert.equal(await a.api("activate"),null);
});
