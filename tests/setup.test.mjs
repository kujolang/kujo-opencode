import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../lib/app.mjs";
import { homePaths, withDataRoot } from "../lib/paths.mjs";
import { loadCatalog } from "../lib/catalog.mjs";
import { installSources } from "../lib/install.mjs";

const exec = promisify(execFile); const cli = resolve("bin/kujo-opencode.mjs");

test("setup rejects unknown options and values for effect flags before writing state", async t => {
  const project = await mkdtemp(join(tmpdir(), "kujo-option-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const env = { ...process.env, KUJO_OPENCODE_HOME: join(project, "state") };
  for (const [options, expected] of [[['--home', 'fixture'], /unknown option: --home/], [['--force=false'], /--force does not take a value/]]) {
    await assert.rejects(exec(process.execPath, [cli, "setup", "--project", project, ...options], { env }), expected);
  }
  await assert.rejects(lstat(join(project, "state")), { code: "ENOENT" });
});

test("pinned source reuse preserves past local changes for review", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-pinned-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  await mkdir(source);
  await exec("git", ["init", "-q"], { cwd: source });
  await exec("git", ["config", "--local", "core.autocrlf", "false"], { cwd: source });
  await exec("git", ["config", "--local", "core.longpaths", "true"], { cwd: source });
  await writeFile(join(source, "fixture.txt"), "original\n");
  await exec("git", ["add", "fixture.txt"], { cwd: source });
  await exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture"], { cwd: source });
  const commit = (await exec("git", ["rev-parse", "HEAD"], { cwd: source })).stdout.trim();
  const catalog = { sources: [{ id: "example", commit }] };
  await withDataRoot(join(root, "home"), async () => {
    const { sources } = homePaths();
    const installed = join(sources, `example-${commit}`);
    await mkdir(sources, { recursive: true });
    await rename(source, installed);
    assert.deepEqual((await installSources(catalog)).example, { path: installed, commit, mode: "pinned" });
    await writeFile(join(installed, "fixture.txt"), "operator change\n");
    await assert.rejects(installSources(catalog), /Pinned source contains local changes/);
    assert.equal(await readFile(join(installed, "fixture.txt"), "utf8"), "operator change\n");
  });
});

test("setup, profiles, repair, and uninstall preserve unrelated host config", async t => {
  const root = await mkdtemp(join(tmpdir(), "kujo-opencode-setup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project"); const sources = join(root, "sources"); const home = join(root, "home"); const linkedRuntime = join(root, "kujo-runtime"); await mkdir(project); await mkdir(sources); await symlink(process.execPath, linkedRuntime);
  const catalog = await loadCatalog();
  for (const source of catalog.sources) { await mkdir(join(sources, source.id, "skills"), { recursive: true }); }
  for (const name of ["kujo-scout-workflows", "kujo-patchbrief-workflows", "kujo-shipcheck-workflows", "kujo-changebucket-workflows", "kujo-fence-workflows", "kujo-spec-workflows", "kujo-scent-workflows", "kujo-eval-workflows", "kujo-dispatch-workflows", "kujo-runledger-workflows", "kujo-watchdog-workflows", "kujo-rag-workflows", "kujo-casefile-workflows", "kujo-concord-workflows", "kujo-muzzle-workflows", "kujo-kennel-workflows", "kujo-redact-workflows", "kujo-versionseal-workflows", "kujo-packwrite-workflows", "kujo-tribunal-workflows", "kujo-dossier-workflows", "kujo-howl-workflows", "kujo-lens-workflows"]) { const path = join(sources, "kujo-skills", "skills", name); await mkdir(path, { recursive: true }); await writeFile(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: fixture\n---\n`); }
  await mkdir(join(project, ".opencode"));
  await writeFile(join(project, ".opencode", "opencode.json"), JSON.stringify({ model: "opencode/glm-5.3-flash-free", mcp: { servers: { existing: { type: "local", command: ["existing"] } } } }));
  const env = { ...process.env, KUJO_OPENCODE_HOME: home, KUJO_BIN: linkedRuntime };
  let call = await exec(process.execPath, [cli, "setup", "--project", project, "--source-root", sources, "--json"], { env }); let result = JSON.parse(call.stdout); assert.equal(result.abilities, 5); assert.equal(result.hosted_service_required, false); assert.equal(result.host_assets, 12);
  await assert.rejects(() => exec(process.execPath, [cli, "browser", "status", "--project", project, "--json"], { env }), (error) => { const status = JSON.parse(error.stdout); return status.ready === false && status.browser === "chromium"; });
  call = await exec(process.execPath, [cli, "profile", "review", "--project", project, "--json"], { env }); result = JSON.parse(call.stdout); assert.equal(result.abilities, 18);
  await exec(process.execPath, [cli, "disable", "fence", "--project", project, "--json"], { env });
  await exec(process.execPath, [cli, "enable", "kujo_eval_run", "--project", project, "--json"], { env });
  const overridden=await withDataRoot(home,()=>createApp(project));
  const visible=overridden.runtime.describe().map(item=>item.definition.id);
  assert.ok(visible.includes('kujo.eval.suite.run'),'enabled outside-profile tools must reach runtime visibility');
  assert.ok(!visible.includes('kujo.fence.architecture.check'),'disabled inherited tools must stay hidden');
  const catalogResult=await overridden.runtime.execute({abilityId:'kujo.ability.catalog.list',input:{}});
  const exported=JSON.parse((await exec(process.execPath,[cli,'evidence','--project',project,'--receipt',catalogResult.receipt.receipt_id,'--json'],{env})).stdout);
  assert.equal(exported.schema,'kujo.opencode.evidence/v1');assert.equal(exported.receipts.length,1);assert.equal(exported.receipts[0].receipt_id,catalogResult.receipt.receipt_id);
  assert.equal(catalogResult.receipt.metadata.project_root,await (await import('node:fs/promises')).realpath(project));
  assert.ok(catalogResult.receipt.result.abilities.some(item=>item.id==='kujo.eval.suite.run'));
  call = await exec(process.execPath, [cli, "update", "--project", project, "--source-root", sources, "--json"], { env }); result = JSON.parse(call.stdout);
  assert.equal(result.profile, "kujo.profile.review");
  assert.deepEqual(result.disabled, ["kujo.fence.architecture.check"]);
  assert.deepEqual(result.enabled, ["kujo.eval.suite.run"]);
  await exec(process.execPath, [cli, "setup", "--project", project, "--source-root", sources, "--json"], {env});
  await assert.rejects(exec(process.execPath, [cli, "approve", "11111111-1111-1111-1111-111111111111", "--project", project], {env}), /interactive human terminal/);
  const updated = JSON.parse(await readFile(join(project, ".kujo", "opencode.json"), "utf8"));
  assert.equal(updated.profile, "kujo.profile.review");
  assert.deepEqual(updated.disabled, ["kujo.fence.architecture.check"]);
  assert.deepEqual(updated.enabled, ["kujo.eval.suite.run"]);
  assert.equal(updated.sources, undefined);
  assert.equal(updated.kujo_bin, undefined);
  const installation = JSON.parse(await readFile(join(home, "installation.json"), "utf8"));
  assert.equal(installation.schema, "kujo.opencode.installation/v1");
  assert.equal(Object.keys(installation.sources).length, catalog.sources.length);
  assert.equal((await lstat(installation.kujo_bin)).isSymbolicLink(), false);
  const mcp = JSON.parse(await readFile(join(project, ".opencode", "opencode.json"), "utf8")); assert.ok(mcp.mcp.servers.existing); assert.equal(mcp.mcp.servers.kujo.type, "local");
  assert.equal(mcp.model, "opencode/glm-5.3-flash-free");
  assert.equal(mcp.mcp.servers.kujo.codemode, false);
  assert.equal(mcp.mcp.servers.kujo.disabled,true);
  assert.match(await readFile(join(project,".opencode/plugins/kujo/index.ts"),"utf8"),/setupPlugin/);
  await exec(process.execPath, [cli, "repair", "--project", project, "--json"], { env });
  await exec(process.execPath, [cli, "uninstall", "--project", project, "--json"], { env });
  await assert.rejects(lstat(join(project,'.opencode/plugins/kujo')),{code:'ENOENT'});
  const after = JSON.parse(await readFile(join(project, ".opencode", "opencode.json"), "utf8")); assert.ok(after.mcp.servers.existing); assert.equal(after.mcp.servers.kujo, undefined); assert.ok(await readFile(join(home, "receipts.jsonl"), "utf8"));
  await assert.rejects(() => readFile(join(project, ".opencode", "skills", "kujo-opencode", "SKILL.md"), "utf8"), { code: "ENOENT" });
});
