import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlers } from "../lib/executor.mjs";
import { readJson, readLastLines } from "../lib/io.mjs";
import { installLensBrowser, lensBrowserStatus } from "../lib/lens.mjs";
import { kujoChildEnvironment, run } from "../lib/process.mjs";
import { resolveKujoBinary } from "@kujolang/kujo-runtime";

test("Muzzle receives adapter policy before literal workflow arguments", async t => {
  const project = await mkdtemp(join(tmpdir(), "kujo-muzzle-args-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(join(project, "run"), "console.log(JSON.stringify(process.argv.slice(2)))");
  const handler = handlers({ project, config: { kujo_bin: process.execPath, sources: { muzzle: { path: project } } } }).muzzle;
  const result = await handler({ path: ".", workflow: "fixture", args: ["--label", "review"] }, {});
  assert.deepEqual(result.structured, [
    join(project, "muzzle.kujo"), "--interpreter", "--", "run",
    "--json", "--policy", "enforce", "--validate-args", "--", "fixture", "--label", "review",
  ]);
});

test("canonical adapter resolves its own source while preserving project data access", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-source-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const source = join(root, "source");
  await mkdir(project);
  await mkdir(source);
  await writeFile(join(project, "fixture.txt"), "project-data");
  await writeFile(join(project, "messages.kujo"), 'export func greeting() { return "project" }\n');
  await writeFile(join(source, "messages.kujo"), 'export func greeting() { return "tool" }\n');
  await writeFile(join(source, "shipcheck.kujo"), 'from messages import greeting\nprintln(greeting() + ":" + read_file("fixture.txt"))\n');
  const adapter = handlers({ project, config: { kujo_bin: resolveKujoBinary(), sources: { shipcheck: { path: source } } } }).shipcheck;
  assert.equal((await adapter({ path: "." }, {})).stdout.trim(), "tool:project-data");
});

test("process supervision rejects pre-cancellation, timeout and excess output", async () => {
  await assert.rejects(run("missing-test-binary", [], { signal: AbortSignal.abort() }), { name: "AbortError" });
  await assert.rejects(run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 50 }), { code: "ability_command_timeout" });
  await assert.rejects(run(process.execPath, ["-e", "console.log('x'.repeat(1024))"], { maxBytes: 32 }), { code: "ability_output_limit" });
});

test("Kujo child environment retains explicit module roots without forwarding service credentials", () => {
  const env = kujoChildEnvironment({ KUJO_MODULE_PATH: "reviewed-root" }, {
    KUJO_MODULE_PATH: "ambient-root", KUJO_SCRIPT_ARGS: "ambient-args", KUJO_SCRIPT_ARGS_JSON: "[]",
    KUJO_ABILITY_GATEWAY_TOKEN: "gateway", KUJO_LEASH_TOKEN: "leash", KUJO_WATCHDOG_TOKEN: "watchdog",
    WDG_API_AUTH_TOKEN: "telemetry", PATH: "fixture-path",
  });
  assert.deepEqual(env, { PATH: "fixture-path", KUJO_MODULE_PATH: "reviewed-root", KUJO_ISOLATED_IMPORTS: "1" });
});

test("receipt tails preserve UTF-8 and omit lines outside the byte budget", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-receipt-tail-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "receipts.jsonl");
  await writeFile(file, 'abcdef\n"🧪"\n');
  assert.deepEqual(await readLastLines(file, 1, 7), ['"🧪"']);
  assert.deepEqual(await readLastLines(file, 2, 6), []);
  assert.deepEqual(await readLastLines(file, 2, 8), ['"🧪"']);
});

test("configuration and receipt readers reject FIFOs", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-regular-file-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fifo = join(root, "config.json");
  execFileSync("mkfifo", [fifo]);
  await assert.rejects(readJson(fifo), /expected a JSON file/);
  await assert.rejects(readLastLines(fifo, 1), /expected a regular receipt file/);
});

test("loopback Watchdog health responses have a byte limit", async t => {
  const server = createServer((_request, response) => response.end("x".repeat(256 * 1024 + 1)));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const adapter = handlers({ project: process.cwd(), config: { sources: {} } }).watchdog;
  const input = { url: `http://127.0.0.1:${server.address().port}` };
  await assert.rejects(adapter(input), { code: "watchdog_response_limit" });
});

test("loopback Watchdog transport bypasses environment proxies and withholds echoed credentials", async t => {
  const credential = "watchdog-fixture-token";
  let targetAuth;
  let proxyRequests = 0;
  const target = createServer((request, response) => {
    targetAuth = request.headers.authorization;
    request.resume();
    response.end(JSON.stringify({ fixture: credential }));
  });
  const proxy = createServer((_request, response) => { proxyRequests += 1; response.writeHead(502).end(); });
  for (const server of [target, proxy]) {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
  }
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  const script = `
    import { handlers } from './lib/executor.mjs';
    const adapter = handlers({ project: process.cwd(), config: { sources: {} } }).watchdog_record;
    for (const url of [process.env.HTTP_PROXY, process.env.KUJO_WATCHDOG_TELEMETRY_URL]) {
      try { await adapter({ name: 'fixture', url }); }
      catch (error) { console.log(error.code); }
    }
  `;
  const result = await run(process.execPath, ["--input-type=module", "-e", script], { env: {
    ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxyUrl, http_proxy: proxyUrl,
    NO_PROXY: "", no_proxy: "", WDG_API_AUTH_TOKEN: credential, KUJO_WATCHDOG_TELEMETRY_URL: `http://127.0.0.1:${target.address().port}`,
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ["watchdog_destination_forbidden", "watchdog_credential_echo"]);
  assert.equal(targetAuth, `Bearer ${credential}`);
  assert.equal(proxyRequests, 0);
});

test("configured Watchdog reads connect directly to a loopback service", async t => {
  let authorization;
  let proxyRequests = 0;
  const service = createServer((request, response) => {
    authorization = request.headers.authorization;
    response.end('{"ok":true}');
  });
  const proxy = createServer((_request, response) => { proxyRequests++; response.writeHead(502).end(); });
  for (const server of [service, proxy]) {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
  }
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  const script = `
    import { readWatchdog } from './lib/watchdog-read.mjs';
    const result = await readWatchdog();
    console.log(result.http_status, result.body.ok);
  `;
  const result = await run(process.execPath, ["--input-type=module", "-e", script], { env: {
    ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, NO_PROXY: "", no_proxy: "",
    KUJO_WATCHDOG_URL: `http://127.0.0.1:${service.address().port}`, KUJO_WATCHDOG_TOKEN: "fixture-token",
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), "200 true");
  assert.equal(authorization, "Bearer fixture-token");
  assert.equal(proxyRequests, 0);
});

test("Watchdog telemetry adapter emits accepted metadata-only canonical v2", async () => {
  let body = null;
  const server = createServer((request, response) => {
    let text = ""; request.setEncoding("utf8"); request.on("data", (chunk) => { text += chunk; }); request.on("end", () => {
      body = JSON.parse(text); response.writeHead(200, { "Content-Type": "application/json" }); response.end('{"ok":true}');
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  try {
    const port = server.address().port;
    const adapter = handlers({ config: { version: "test", kujo_bin: process.execPath, sources: {} }, project: process.cwd(), runtime: null }).watchdog_record;
    const result = await adapter({ name: "adapter.test", status: "ok", session_id: "session", run_id: "run", url: `http://127.0.0.1:${port}` });
    assert.equal(result.accepted, true); assert.equal(body.schema_version, "watchdog.telemetry.v2"); assert.equal(body.records[0].attributes["watchdog.outcome.code"], "success");
    assert.deepEqual(body.records[0].content, []); assert.equal(body.records[0].privacy.content_mode, "off"); assert.deepEqual(body.records[0].references.map((item) => item.type), ["session", "run"]);
    await assert.rejects(() => adapter({ name: "adapter.test", url: "https://example.com" }), { code: "ability_url_forbidden" });
  } finally {
    await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
  }
});

test("Lens browser status requires both the bridge dependency and browser launch", async () => {
  const root = await mkdtemp(join(tmpdir(), "kujo-opencode-lens-")); const bridge = join(root, "bridge"); const moduleRoot = join(bridge, "node_modules", "playwright-core"); const executable = join(root, "chromium");
  await mkdir(moduleRoot, { recursive: true });
  assert.equal((await lensBrowserStatus(root)).ready, false);
  await writeFile(executable, "fixture");
  await writeFile(join(moduleRoot, "index.js"), `module.exports={chromium:{executablePath(){return ${JSON.stringify(executable)}},async launch(){return {async close(){}}}}};\n`);
  const status = await lensBrowserStatus(root); assert.equal(status.ready, true); assert.equal(status.executable, executable);
  const adapter = handlers({ config: { kujo_bin: process.execPath, sources: { lens: { path: root } } }, project: root, runtime: null }).lens_check;
  await assert.rejects(() => adapter({ path: ".", url: "https://example.com", output_dir: ".lens/test" }, {}), { code: "ability_url_forbidden" });
});

test("Lens browser installer uses the locked bridge lifecycle and verifies Chromium", async () => {
  const root = await mkdtemp(join(tmpdir(), "kujo-opencode-lens-install-")); const bridge = join(root, "bridge"); const fakeNpm = join(root, "npm-fixture.cjs"); const executable = join(root, "chromium");
  await mkdir(bridge, { recursive: true }); await writeFile(join(bridge, "package-lock.json"), "{}\n"); await writeFile(join(bridge,"package.json"),"{}\n");
  await writeFile(fakeNpm, `#!/usr/bin/env node\nconst fs=require('node:fs');const path=require('node:path');const root=process.cwd();const moduleRoot=path.join(root,'node_modules','playwright-core');fs.mkdirSync(moduleRoot,{recursive:true});fs.writeFileSync(${JSON.stringify(executable)},'fixture');fs.writeFileSync(path.join(moduleRoot,'index.js'),${JSON.stringify(`module.exports={chromium:{executablePath(){return ${JSON.stringify(executable)}},async launch(){return {async close(){}}}}};\n`)});\n`);
  await chmod(fakeNpm, 0o755);
  const status = await installLensBrowser(root, { npmCommand: [process.execPath,fakeNpm] }); assert.equal(status.ready, true); assert.equal(status.executable, executable);
});

test('Lens readiness accepts the installed headless-shell distribution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kujo-opencode-headless-'));
  const moduleRoot = join(root, 'bridge', 'node_modules', 'playwright-core');
  await mkdir(moduleRoot, {recursive:true});
  await writeFile(join(moduleRoot,'index.js'), `module.exports={chromium:{executablePath(){return '/nonexistent/kujo-test-chrome'},async launch(options){if(options.headless!==true)throw Error('not headless');return {async close(){}}}}};\n`);
  const result=await lensBrowserStatus(root);
  assert.equal(result.ready,true);
  assert.equal(result.mode,'headless-shell');
  assert.equal(result.executable,undefined);
});

test('Dispatch inspection rejects escaping identifiers and symlinked canonical storage',async()=>{
 const {symlink}=await import('node:fs/promises');
 const root=await mkdtemp(join(tmpdir(),'kujo-dispatch-inspect-'));
 const adapter=handlers({project:root,runtime:null,config:{kujo_bin:'must-not-execute',sources:{dispatch:{path:root}}}}).dispatch_inspect;
 await assert.rejects(adapter({path:'.',run_id:'../outside'},{}),{code:'ability_input_invalid'});
 await assert.rejects(adapter({path:'.',run_id:'--help'},{}),{code:'ability_input_invalid'});
 await mkdir(join(root,'runs/run-one'),{recursive:true});await writeFile(join(root,'runs/run-one/state.json'),'{}');
 await mkdir(join(root,'runs/.dispatch'));await writeFile(join(root,'outside'),'private');await symlink(join(root,'outside'),join(root,'runs/.dispatch/state.db'));
 await assert.rejects(adapter({path:'.',run_id:'run-one',output_dir:'runs'},{}),{code:'ability_path_invalid'});
});

test('RunLedger correlation requires explicit bounded links and confined records',async()=>{
 const {symlink}=await import('node:fs/promises');const root=await mkdtemp(join(tmpdir(),'kujo-ledger-link-'));await mkdir(join(root,'.runledger/runs'),{recursive:true});
 const adapter=handlers({project:root,runtime:null,config:{kujo_bin:'must-not-execute',sources:{runledger:{path:root}}}}).runledger_correlate;
 for(const input of [{run_id:'run-one'},{run_id:'../escape',eval_run_id:'eval-one'},{run_id:'run-one',eval_run_id:'--help'},{run_id:'run-one',watchdog_trace_id:'not-a-trace'}])await assert.rejects(adapter(input,{}),{code:'ability_input_invalid'});
 await writeFile(join(root,'outside'),'{}');await symlink(join(root,'outside'),join(root,'.runledger/runs/run-one.json'));
 await assert.rejects(adapter({run_id:'run-one',eval_run_id:'eval-one'},{}),{code:'ability_path_invalid'});
});

test('Dispatch discovery rejects index traversal and symlinked run state before canonical reads',async()=>{
 const {symlink,unlink}=await import('node:fs/promises');const root=await mkdtemp(join(tmpdir(),'kujo-dispatch-discover-'));await mkdir(join(root,'runs'));
 const adapter=handlers({project:root,runtime:null,config:{kujo_bin:'must-not-execute',sources:{dispatch:{path:root}}}}).dispatch_list;
 const index=join(root,'runs/.dispatch-run-index.json');await writeFile(index,JSON.stringify({runs:{'../outside':{}}}));
 await assert.rejects(adapter({output_dir:'runs'},{}),{code:'ability_path_forbidden'});await unlink(index);
 await mkdir(join(root,'runs/run-one'));await writeFile(join(root,'outside'),'{}');await symlink(join(root,'outside'),join(root,'runs/run-one/state.json'));
 await assert.rejects(adapter({output_dir:'runs'},{}),{code:'ability_path_invalid'});
});

