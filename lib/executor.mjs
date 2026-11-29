import {dispatchDecision} from './dispatch-decision.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
import {validateDispatchDiscovery} from './dispatch-discovery.mjs';
import {readWatchdog} from './watchdog-read.mjs';
import {listGateway,callGateway} from './gateway.mjs';
import {leashStatus,deliverLeash} from './leash.mjs';
import {previewKnowledge,indexKnowledge,knowledgeStatus,queryKnowledge,recoverKnowledge} from './knowledge.mjs';
import {previewStarter,createStarter,inspectStarter} from './starters.mjs';
import {mcpWorkflow,agentsSmoke} from './build-workflows.mjs';
import {previewExecution,executeSource} from './source-execution.mjs';
import { specialistCapabilities } from "./specialists.mjs";
import { inspectSource } from "./source-tools.mjs";
import { join, relative, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { openLoopbackRequest } from "./loopback-http.mjs";
import { kujoChildEnvironment, run } from "./process.mjs";
import { readLastLines } from "./io.mjs";
import { safeExistingDirectory, safeExistingFile, safeOutputPath } from "./paths.mjs";
import { lensBrowserStatus } from "./lens.mjs";

const MAX_COMMAND_OUTPUT_BYTES = 512 * 1024;
const MAX_DIAGNOSTIC_CHARS = 32 * 1024;

function parsedOutput(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch {}
  const lines = trimmed.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) try { return JSON.parse(lines[index]); } catch {}
  return null;
}

async function executeCommand(binary, args, cwd, context, env = {}) {
  const outcome = await run(binary, args, {
    cwd, signal: context.signal, timeoutMs: 240_000, maxBytes: MAX_COMMAND_OUTPUT_BYTES,
    env: kujoChildEnvironment(env), killTree: true,
  });
  const structured = parsedOutput(outcome.stdout);
  const diagnostics = { exit_code: outcome.exitCode, stdout: outcome.stdout.slice(-MAX_DIAGNOSTIC_CHARS), stderr: outcome.stderr.slice(-MAX_DIAGNOSTIC_CHARS) };
  if (outcome.exitCode !== 0) throw Object.assign(new Error(`canonical Kujo command exited ${outcome.exitCode}`), { code: "kujo_command_failed", details: diagnostics });
  return { exit_code: outcome.exitCode, ...(structured === null ? { stdout: diagnostics.stdout } : { structured }), ...(diagnostics.stderr ? { stderr: diagnostics.stderr } : {}) };
}

function receiptView(receipt, includeResult) {
  if (includeResult) return receipt;
  const { result, error, ...summary } = receipt;
  return { ...summary, result: result === null ? null : { omitted: true }, error: error ? { code: error.code, message: error.message } : null };
}

function loopbackUrl(value) {
  const url = new URL(value || "http://127.0.0.1:7700");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error("Watchdog URL must be unauthenticated loopback HTTP"), { code: "ability_url_forbidden" });
  }
  return url;
}

function lensUrl(value, allowExternal) {
  let url; try { url = new URL(value); } catch { throw Object.assign(new Error("Lens URL must be a valid HTTP or HTTPS URL"), { code: "ability_url_forbidden" }); }
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (!loopback && !allowExternal)) {
    throw Object.assign(new Error("Lens accepts loopback URLs unless allow_external is explicitly true"), { code: "ability_url_forbidden" });
  }
  return url;
}

function watchdogId(value, length) {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

async function watchdogRequest(url, { method = "GET", body, credential, signal } = {}) {
  const timeout = AbortSignal.timeout(5000);
  const response = await openLoopbackRequest(url, {
    method, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
  });
  const status = response.statusCode;
  if (status >= 300 && status < 400) {
    response.destroy();
    throw Object.assign(new Error("Watchdog redirects are forbidden"), { code: "watchdog_redirect" });
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.byteLength;
    if (bytes > 256 * 1024) throw Object.assign(new Error("Watchdog response exceeded 256 KiB"), { code: "watchdog_response_limit" });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (credential && (text.includes(credential) || JSON.stringify(parsedOutput(text)).includes(credential))) {
    throw Object.assign(new Error("Watchdog response echoed a credential; content withheld"), { code: "watchdog_credential_echo" });
  }
  return { status, ok: status >= 200 && status < 300, text };
}

export function handlers({ config, project, runtime }) {
  const kujoBinary = config.kujo_bin;
  const source = (id) => {
    const path = config.sources[id]?.path;
    if (!path) throw Object.assign(new Error(`Kujo source '${id}' is not installed`), { code: "ability_source_missing" });
    return path;
  };
  return {
    watchdog_read: (input,context) => readWatchdog(input,{signal:context.signal}),
    gateway_list: (_input,context) => listGateway({signal:context.signal}),
    gateway_call: (input,context) => callGateway(input,{signal:context.signal}),
    leash_status: () => leashStatus(),
    leash_deliver: (input,context) => deliverLeash(input,{signal:context.signal}),
    knowledge_preview: (input,context) => previewKnowledge({project,config,input,signal:context.signal}),
    knowledge_index: (input,context) => indexKnowledge({project,config,input,signal:context.signal}),
    knowledge_status: (input,context) => knowledgeStatus({project,config,input,signal:context.signal}),
    knowledge_query: (input,context) => queryKnowledge({project,config,input,signal:context.signal}),
    knowledge_recover: input => recoverKnowledge({project,input}),
    starter_preview: (input,context) => previewStarter({project,binary:kujoBinary,sources:config.sources,input,signal:context.signal}),
    starter_create: (input,context) => createStarter({project,binary:kujoBinary,sources:config.sources,input,signal:context.signal}),
    starter_inspect: (input,context) => inspectStarter({project,binary:kujoBinary,sources:config.sources,input,signal:context.signal}),
    mcp_preview: (input,context) => mcpWorkflow({project,binary:kujoBinary,source:source("mcp"),input,signal:context.signal,preview:true}),
    mcp_generate: (input,context) => mcpWorkflow({project,binary:kujoBinary,source:source("mcp"),input,signal:context.signal}),
    agents_smoke: (_input,context) => agentsSmoke({binary:kujoBinary,source:source("agents-sdk"),signal:context.signal}),
    source_preview: (input,context) => previewExecution({project,binary:kujoBinary,input,signal:context.signal}),
    source_execute: (input,context) => executeSource({project,binary:kujoBinary,input,signal:context.signal}),
    source_inspect: (input,context) => inspectSource({project,binary:kujoBinary,file:input.file,mode:"inspect",signal:context.signal}),
    source_format: (input,context) => inspectSource({project,binary:kujoBinary,file:input.file,mode:"format",signal:context.signal}),
    catalog: async (_input,context) => ({ profile: config.profile, abilities: specialistCapabilities(context?.controls?.agentId,runtime.describe()).map((item) => ({ id: item.definition.id, version: item.definition.version, title: item.definition.title, effects: item.definition.effects, digest: item.definitionDigest, tool: item.tool.name })) }),
    receipts: async (input) => {
      const limit = input.limit || 20;
      const lines = await readLastLines(config.receiptsPath, limit, 1024 * 1024);
      return { receipts: lines.map((line) => receiptView(JSON.parse(line), input.include_result === true)).reverse(), total_visible: lines.length, results_included: input.include_result === true };
    },
    scout: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const artifact = await safeOutputPath(cwd, input.output_dir || ".kujo/scout"); const result = await executeCommand(kujoBinary, ["run", join(source("scout"), "scout.kujo"), "--interpreter", "--", cwd, "-o", artifact, ...(input.quick !== false ? ["--quick"] : [])], cwd, context); return { ...result, artifacts: [artifact] }; },
    scent: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const artifact = await safeOutputPath(cwd, ".kujo/scent"); const result = await executeCommand(kujoBinary, ["run", join(source("scent"), "scent.kujo"), "--interpreter", "--", "pack", "--task", input.task, "--budget", String(input.budget || 12000), "--target", "generic", "--json", ...(input.dry_run ? ["--dry-run"] : ["--out", artifact, "--format", "both"])], cwd, context); return { ...result, artifacts: input.dry_run ? [] : [artifact] }; },
    patchbrief: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("patchbrief"), "patchbrief.kujo"), "--", "summarize", "--format", input.format || "json", ...(input.format === "markdown" ? [] : ["--pretty"])], cwd, context); },
    changebucket: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const args = ["run", join(source("changebucket"), "changebucket.kujo"), "--", "--json", "--repo", cwd, "--base", input.base || "HEAD"]; if (input.max_files) args.push("--max-files", String(input.max_files)); if (input.max_churn) args.push("--max-churn", String(input.max_churn)); return executeCommand(kujoBinary, args, cwd, context); },
    shipcheck: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("shipcheck"), "shipcheck.kujo"), "--interpreter", "--", "scan", "--dir", cwd, "--format", "json"], cwd, context); },
    fence: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("fence"), "fence.kujo"), "--", "check", "--format", "json", ...(input.changed_only ? ["--changed-only"] : []), ...(input.baseline ? ["--baseline"] : [])], cwd, context); },
    spec: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const file = await safeExistingFile(cwd, input.file); return executeCommand("bash", [join(source("spec"), "scripts", "spec"), "validate", file, "--json", ...(input.strict ? ["--strict"] : [])], cwd, context, { KUJO_BIN: kujoBinary }); },
    eval: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const artifact = await safeOutputPath(cwd, input.output_dir || ".kujo/eval"); const configPath = await safeExistingFile(cwd, input.config); const result = await executeCommand(kujoBinary, ["run", join(source("eval"), "main.kujo"), "--interpreter", "--", "run", configPath, "--output-dir", artifact, "--json"], cwd, context); return { ...result, artifacts: [artifact] }; },
    runledger: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("runledger"), "runledger.kujo"), "--interpreter", "--", "report", ...(input.task ? ["--task", input.task] : [])], cwd, context); },
    dispatch: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const workflow = await safeExistingFile(cwd, input.workflow_file); return executeCommand(kujoBinary, ["run", join(source("dispatch"), "dispatch.kujo"), "--interpreter", "--", "validate", "--workflow-file", relative(cwd, workflow).split(sep).join("/"), "--json"], cwd, context, { DISPATCH_ROOT: source("dispatch") }); },
    rag: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("rag"), "main.kujo"), "--interpreter", "--", "query", "--question", input.question, "--namespace", input.namespace || "default"], cwd, context); },
    watchdog: async (input, context = {}) => {
      const url = loopbackUrl(input.url);
      const { status, ok, text } = await watchdogRequest(new URL("/healthz", url), { signal: context.signal });
      return { url: url.origin, status, ok, body: parsedOutput(text) || text };
    },
    concord: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("concord"), "concord.kujo"), "--interpreter", "--", "scan", "--dir", cwd, "--format", "json"], cwd, context); },
    casefile: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const log = await safeExistingFile(cwd, input.log_file); const artifact = await safeOutputPath(cwd, input.output_dir || ".casefile/cases");
      const result = await executeCommand(kujoBinary, ["run", join(source("casefile"), "casefile.kujo"), "--interpreter", "--", "capture", "--name", input.name || "opencode-failure", "--from-log", log, "--output-dir", artifact, "--format", "json", ...(input.notes ? ["--notes", input.notes] : [])], cwd, context);
      return { ...result, artifacts: [artifact] };
    },
    muzzle: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path);
      const args = ["run", join(source("muzzle"), "muzzle.kujo"), "--interpreter", "--", "run",
        "--json", "--policy", "enforce", "--validate-args", ...(input.approve_network ? ["--approve"] : []),
        "--", input.workflow, ...(input.args || [])];
      return executeCommand(kujoBinary, args, cwd, context);
    },
    kennel_validate: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("kennel"), "kennel.kujo"), "--interpreter", "--", "validate", "--project-dir", cwd], cwd, context); },
    kennel_install: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); return executeCommand(kujoBinary, ["run", join(source("kennel"), "kennel.kujo"), "--interpreter", "--", "install", "--project-dir", cwd, ...(input.allow_mutable_ref ? ["--allow-mutable-ref"] : [])], cwd, context); },
    redact_scan: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const file = await safeExistingFile(cwd, input.file); const policy = await safeExistingFile(cwd, input.policy); const audit = await safeOutputPath(cwd, input.audit_dir || ".redact");
      const result = await executeCommand(kujoBinary, ["run", join(source("redact"), "redact.kujo"), "--interpreter", "--", "scan", file, "--policy", policy, "--audit-dir", audit], cwd, context);
      return { ...result, artifacts: [audit] };
    },
    redact_sanitize: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const file = await safeExistingFile(cwd, input.file); const policy = await safeExistingFile(cwd, input.policy); const output = await safeOutputPath(cwd, input.output_file); const audit = await safeOutputPath(cwd, input.audit_dir || ".redact");
      const result = await executeCommand(kujoBinary, ["run", join(source("redact"), "redact.kujo"), "--interpreter", "--", "sanitize", file, "--policy", policy, "--out", output, "--audit-dir", audit, "--fail-on-risk", input.fail_on_risk || "high"], cwd, context);
      return { ...result, artifacts: [output, audit] };
    },
    versionseal_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const state = await safeExistingDirectory(cwd, input.state_dir || ".versionseal");
      return executeCommand(kujoBinary, ["run", join(source("versionseal"), "versionseal.kujo"), "--interpreter", "--", "validate", "--state", state, "--json", ...(input.record_id ? ["--id", input.record_id] : [])], cwd, context);
    },
    packwrite_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const output = await safeExistingDirectory(cwd, input.output_dir || "agent"); const configPath = input.config ? await safeExistingFile(cwd, input.config) : null;
      return executeCommand(kujoBinary, ["run", join(source("packwrite"), "packwrite.kujo"), "--interpreter", "--", "validate", "--output", output, "--json", ...(configPath ? ["--config", configPath] : [])], cwd, context);
    },
    packwrite_summary: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const output = await safeExistingDirectory(cwd, input.output_dir || "agent"); const configPath = input.config ? await safeExistingFile(cwd, input.config) : null;
      return executeCommand(kujoBinary, ["run", join(source("packwrite"), "packwrite.kujo"), "--interpreter", "--", "summary", "--output", output, "--json", ...(configPath ? ["--config", configPath] : [])], cwd, context);
    },
    packwrite_init: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const prompt = await safeExistingFile(cwd, input.prompt_file); const output = await safeOutputPath(cwd, input.output_dir || "agent"); const configPath = input.config ? await safeExistingFile(cwd, input.config) : null;
      const result = await executeCommand(kujoBinary, ["run", join(source("packwrite"), "packwrite.kujo"), "--interpreter", "--", "init", prompt, "--provider", input.provider, "--model", input.model, "--output", output, ...(configPath ? ["--config", configPath] : []), ...(input.overwrite ? ["--overwrite"] : [])], cwd, context);
      return { ...result, artifacts: [output] };
    },
    runledger_start: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const ledger = await safeOutputPath(cwd, input.ledger_dir || ".runledger"); const prompt = input.prompt_file ? await safeExistingFile(cwd, input.prompt_file) : null;
      const result = await executeCommand(kujoBinary, ["run", join(source("runledger"), "runledger.kujo"), "--interpreter", "--", "start", "--provider", input.provider, "--model", input.model, "--task", input.task, ...(prompt ? ["--prompt", prompt] : []), "--repo", cwd, "--ledger", ledger], cwd, context);
      const runId = result.stdout?.match(/Started run:\s*(\S+)/)?.[1];
      return { ...result, ...(runId ? { run_id: runId } : {}), artifacts: [ledger] };
    },
    runledger_correlate: async (input,context) => {
      const cwd=await safeExistingDirectory(project,input.path),ledger=await safeExistingDirectory(cwd,input.ledger_dir||'.runledger');
      const invalid = () => Object.assign(new Error('Provide a valid RunLedger ID and at least one Watchdog trace or Eval run ID'), {code:'ability_input_invalid'});
      if (typeof input.run_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(input.run_id)) throw invalid();
      const links=[];
      if(input.watchdog_trace_id!==undefined){if(typeof input.watchdog_trace_id!=='string'||!/^[a-f0-9]{32}$/.test(input.watchdog_trace_id))throw invalid();links.push('--watchdog-trace',input.watchdog_trace_id);}
      if(input.eval_run_id!==undefined){if(typeof input.eval_run_id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(input.eval_run_id))throw invalid();links.push('--eval-run',input.eval_run_id);}
      if(!links.length)throw invalid();
      await safeExistingFile(ledger,join('runs',input.run_id+'.json'));
      return executeCommand(kujoBinary,['run',join(source('runledger'),'runledger.kujo'),'--interpreter','--','correlate',input.run_id,...links,'--ledger',ledger],cwd,context);
    },
    runledger_finish: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const ledger = await safeExistingDirectory(cwd, input.ledger_dir || ".runledger");
      const result = await executeCommand(kujoBinary, ["run", join(source("runledger"), "runledger.kujo"), "--interpreter", "--", "finish", input.run_id, "--status", input.status, "--verdict", input.verdict, ...(input.notes ? ["--notes", input.notes] : []), "--repo", cwd, "--ledger", ledger], cwd, context);
      return { ...result, artifacts: [ledger] };
    },
    tribunal_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const file = await safeExistingFile(cwd, input.file);
      return executeCommand(kujoBinary, ["run", join(source("tribunal"), "tribunal.kujo"), "--interpreter", "--", "validate", file, "--json"], cwd, context);
    },
    tribunal_review: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const file = await safeExistingFile(cwd, input.file); const storage = await safeOutputPath(cwd, input.storage_dir || ".tribunal");
      const result = await executeCommand(kujoBinary, ["run", join(source("tribunal"), "tribunal.kujo"), "--interpreter", "--", "review", file, "--panel", input.panel || "fast-two-model", "--mock", "--storage-dir", storage], cwd, context);
      return { ...result, artifacts: [storage] };
    },
    dossier_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const state = await safeExistingDirectory(cwd, input.state_dir || ".dossier");
      return executeCommand(kujoBinary, ["run", join(source("dossier"), "dossier.kujo"), "--interpreter", "--", "validate", "--state", state, "--json"], cwd, context);
    },
    dossier_report: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const state = await safeExistingDirectory(cwd, input.state_dir || ".dossier");
      return executeCommand(kujoBinary, ["run", join(source("dossier"), "dossier.kujo"), "--interpreter", "--", "report", "--state", state, "--limit", String(input.limit || 100), "--json"], cwd, context);
    },
    howl_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const manifest = await safeExistingFile(cwd, input.manifest || "howl.json");
      return executeCommand(kujoBinary, ["run", join(source("howl"), "howl.kujo"), "--interpreter", "--", "validate", "--manifest", manifest], cwd, context);
    },
    howl_render: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const manifest = await safeExistingFile(cwd, input.manifest || "howl.json"); const output = await safeOutputPath(cwd, input.output_dir || "dist/howl");
      const result = await executeCommand(kujoBinary, ["run", join(source("howl"), "howl.kujo"), "--interpreter", "--", "render", "--manifest", manifest, "--out", output, "--format", input.format || "all"], cwd, context);
      return { ...result, artifacts: [output] };
    },
    lens_flow_validate: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const flow = await safeExistingFile(cwd, input.flow_file);
      const lensRoot = source("lens"); return executeCommand(kujoBinary, ["run", join(lensRoot, "lens.kujo"), "--interpreter", "--", "flow", flow, "--validate", "--json"], lensRoot, context);
    },
    lens_check: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const lensRoot = source("lens"); const url = lensUrl(input.url, input.allow_external === true); if (!(await lensBrowserStatus(lensRoot,{signal:context.signal})).ready) throw Object.assign(new Error("Lens Chromium could not launch; open /kujo → Browser readiness, or run 'kujo-opencode browser install'"), { code: "ability_dependency_missing" }); const output = await safeOutputPath(cwd, input.output_dir || ".lens/runs/opencode");
      const result = await executeCommand(kujoBinary, ["run", join(lensRoot, "lens.kujo"), "--interpreter", "--", "check", url.toString(), "--out", output, "--json", "--timeout", String(input.timeout_seconds || 30), ...(input.quick !== false ? ["--quick"] : []), ...(input.html !== false ? ["--html"] : []), ...(input.allow_external ? ["--allow-external"] : [])], lensRoot, context);
      return { ...result, artifacts: [output] };
    },
    dispatch_list: async (input, context) => {
      const cwd=await safeExistingDirectory(project,input.path),output=await validateDispatchDiscovery(cwd,input.output_dir);
      const limit=input.limit??50,offset=input.offset??0;
      if(!Number.isInteger(limit)||limit<1||limit>200||!Number.isInteger(offset)||offset<0||offset>1000000)throw Object.assign(Error('Invalid Dispatch discovery pagination'),{code:'ability_input_invalid'});
      return executeCommand(kujoBinary,['run',join(source('dispatch'),'dispatch.kujo'),'--interpreter','--','runs','--output-root',relative(cwd,output).split(sep).join('/'),'--limit',String(limit),'--offset',String(offset),'--json','--diagnostics'],cwd,context,{DISPATCH_ROOT:source('dispatch')});
    },
    dispatch_inspect: async (input, context) => {
      if (typeof input.run_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(input.run_id)) throw Object.assign(new Error("Dispatch run_id must be a single canonical identifier"), { code: "ability_input_invalid" });
      const cwd = await safeExistingDirectory(project, input.path);
      const output = await safeExistingDirectory(cwd, input.output_dir || ".kujo/dispatch");
      await safeExistingFile(output, join(input.run_id, "state.json"));
      // Canonical inspection may open its SQLite store; confine existing files,
      // including SQLite sidecars, before handing control to the source tool.
      for (const file of ["state.db", "state.db-wal", "state.db-shm", "state.db-journal"]) {
        try { await safeExistingFile(output, join(".dispatch", file)); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      return executeCommand(kujoBinary, ["run", join(source("dispatch"), "dispatch.kujo"), "--interpreter", "--", "inspect", input.run_id, "--output-root", relative(cwd, output).split(sep).join("/"), "--json"], cwd, context, { DISPATCH_ROOT: source("dispatch") });
    },
    dispatch_decide: async (input, context) => {
      const cwd=await safeExistingDirectory(project,input.path),output=await validateDispatchDiscovery(cwd,input.output_dir);
      if(typeof input.run_id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(input.run_id))throw Object.assign(Error('Invalid Dispatch run ID'),{code:'ability_input_invalid'});
      await safeExistingFile(output,join(input.run_id,'state.json'));
      for(const file of ['state.db','state.db-wal','state.db-shm','state.db-journal']){try{await safeExistingFile(output,join('.dispatch',file));}catch(error){if(error.code!=='ENOENT')throw error;}}
      const rootArg=relative(cwd,output).split(sep).join('/');
      const observed=await executeCommand(kujoBinary,['run',join(source('dispatch'),'dispatch.kujo'),'--interpreter','--','inspect',input.run_id,'--output-root',rootArg,'--json'],cwd,context,{DISPATCH_ROOT:source('dispatch')});
      const decision=dispatchDecision(input,observed.structured?.control);
      const evidence=await safeOutputPath(cwd,'.kujo/dispatch-decisions');await mkdir(evidence,{recursive:true});
      const file=await safeOutputPath(cwd,join('.kujo/dispatch-decisions',randomUUID()+'.json'));
      await writeFile(file,JSON.stringify(decision)+'\n',{flag:'wx',mode:0o600});
      try{
        const result=await executeCommand(kujoBinary,['run',join(source('dispatch'),'dispatch.kujo'),'--interpreter','--','resume-decision',relative(cwd,file).split(sep).join('/'),'--output-root',rootArg,'--non-interactive'],cwd,context,{DISPATCH_ROOT:source('dispatch')});
        return {...result,artifacts:[file,output]};
      }catch(error){error.details={...error.details,decision_artifact:file};throw error;}
    },
    dispatch_run: async (input, context) => {
      const cwd = await safeExistingDirectory(project, input.path); const workflow = await safeExistingFile(cwd, input.workflow_file); const artifact = await safeOutputPath(cwd, input.output_dir || ".kujo/dispatch");
      let runInput; try { runInput = JSON.parse(input.input_json || "{}"); } catch { throw Object.assign(new Error("input_json must contain valid JSON"), { code: "ability_input_invalid" }); }
      if (!runInput || Array.isArray(runInput) || typeof runInput !== "object") throw Object.assign(new Error("input_json must contain a JSON object"), { code: "ability_input_invalid" });
      const result = await executeCommand(kujoBinary, ["run", join(source("dispatch"), "dispatch.kujo"), "--interpreter", "--", "run", input.topic, "--workflow-file", relative(cwd, workflow).split(sep).join("/"), "--input-json", JSON.stringify(runInput), "--output-root", relative(cwd, artifact).split(sep).join("/"), "--non-interactive"], cwd, context, { DISPATCH_ROOT: source("dispatch") });
      return { ...result, artifacts: [artifact] };
    },
    rag_ingest: async (input, context) => { const cwd = await safeExistingDirectory(project, input.path); const ingest = await safeExistingDirectory(cwd, input.ingest_path); return executeCommand(kujoBinary, ["run", join(source("rag"), "main.kujo"), "--interpreter", "--", "ingest", "--path", ingest, "--namespace", input.namespace || "default", "--recursive", input.recursive === false ? "false" : "true"], cwd, context); },
    watchdog_record: async (input, context = {}) => {
      const url = loopbackUrl(input.url);
      const credential = process.env.WDG_API_AUTH_TOKEN;
      if (credential && url.origin !== loopbackUrl(process.env.KUJO_WATCHDOG_TELEMETRY_URL).origin) {
        throw Object.assign(new Error("Watchdog telemetry destination differs from the operator-configured origin"), { code: "watchdog_destination_forbidden" });
      }
      const observedAt = new Date().toISOString(); const recordId = randomUUID(); const correlation = input.run_id || input.session_id || recordId;
      const references = [["session", input.session_id], ["run", input.run_id], ["agent", input.agent_id], ["tool_call", input.tool_call_id]].filter(([, id]) => id).map(([type, id]) => ({ type, id }));
      const status = input.status || "ok"; const outcome = status === "ok" ? "success" : status === "unset" ? "unknown" : status;
      const batch = { schema_version: "watchdog.telemetry.v2", batch_id: `kujo-opencode:${recordId}`, sent_at: observedAt, producer: { name: "kujo-opencode", version: config.version || "unknown", adapter_id: "kujo.opencode.mcp", adapter_version: "1.0.0", original_schema: "kujo.ability/v1" }, records: [{ record_id: recordId, record_type: "event", trace_id: watchdogId(correlation, 32), observed_at: observedAt, kind: "internal", name: input.name, status, source: { "watchdog.semantic_profile": "watchdog.observability.v1", "application.name": "kujo-opencode", "harness.name": "opencode", "instrumentation.name": "kujo.opencode.mcp", "instrumentation.version": "1.0.0" }, references, attributes: { "watchdog.outcome.code": outcome, "watchdog.outcome.terminal": true }, content: [], privacy: { content_mode: "off", policy_version: "watchdog.privacy.v1", transformations: ["metadata_only"] } }] };
      const { status: httpStatus, ok, text } = await watchdogRequest(new URL("/telemetry/v2/batches", url), {
        method: "POST", body: JSON.stringify(batch), credential, signal: context.signal,
      });
      if (!ok) throw Object.assign(new Error(`Watchdog rejected telemetry with HTTP ${httpStatus}`), { code: "kujo_command_failed", details: { status: httpStatus, body: text.slice(0, 4096) } });
      return { url: url.origin, status: httpStatus, accepted: true, record_id: recordId, response: parsedOutput(text) || text };
    },
  };
}
