#!/usr/bin/env node
import { executeWithApproval } from "../lib/approvals.mjs";
import { createApp } from "../lib/app.mjs";
import { VERSION } from "../lib/version.mjs";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_ACTIVE_REQUESTS = 32;
const MAX_TEXT_CONTENT_BYTES = 32 * 1024;
const project = process.env.KUJO_OPENCODE_PROJECT || process.cwd();
const app = await createApp(project);
const inflight = new Map();
const write = value => new Promise((resolve, reject) => {
  process.stdout.write(`${JSON.stringify(value)}\n`, error => error ? reject(error) : resolve());
});
const reply = (id, result) => write({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => write({ jsonrpc: "2.0", id, error: { code, message } });
function mcpResult(value, isError = false) {
  const full = JSON.stringify(value);
  const receipt = value?.receipt;
  const summary = { ok: value?.ok === true, ...(value?.code ? { code: value.code } : {}), ...(value?.error ? { error: { code: value.error.code, message: value.error.message } } : {}), ...(receipt ? { receipt: { receipt_id: receipt.receipt_id, invocation_id: receipt.invocation_id, ability_id: receipt.ability_id, status: receipt.status, ...(receipt.error ? { error: { code: receipt.error.code, message: receipt.error.message } } : {}) } } : {}) };
  const text = Buffer.byteLength(full) <= MAX_TEXT_CONTENT_BYTES ? full : JSON.stringify(summary);
  return { content: [{ type: "text", text }], structuredContent: value, ...(isError ? { isError: true } : {}) };
}

function inputSchema(schema) {
  return { ...schema, properties: { ...(schema.properties || {}), _kujo: { type: "object", description: "Optional Kujo identity, idempotency, and approval controls.", properties: {
    invocationId: { type: "string" }, idempotencyKey: { type: "string" }, approvalId: { type: "string" }, requestId: { type: "string" }, traceId: { type: "string" },
    sessionId: { type: "string" }, runId: { type: "string" }, agentId: { type: "string" }, modelId: { type: "string" }
  }, additionalProperties: false } } };
}

const tools = new Map(app.runtime.describe().map((item) => [item.tool.name, item]));

async function handle(request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string" ||
      (request.id !== undefined && request.id !== null && !["string", "number"].includes(typeof request.id))) {
    return fail(null, -32600, "invalid request");
  }
  const { id, method, params = {} } = request;
  if (!params || Array.isArray(params) || typeof params !== "object") {
    if (id !== undefined) return fail(id, -32602, "invalid params");
    return;
  }
  if (method === "notifications/initialized") return;
  if (method === "notifications/cancelled") { inflight.get(params.requestId)?.abort(); return; }
  if (id === undefined) return;
  if (method === "initialize") {
    const supported = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
    const requested = params.protocolVersion || "2025-11-25";
    if (!supported.has(requested)) return fail(id, -32602, `unsupported MCP protocol version: ${requested}`);
    return reply(id, { protocolVersion: requested, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "kujo-opencode", version: VERSION } });
  }
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: [...tools.values()].map((item) => ({ name: item.tool.name, title: item.definition.title, description: item.tool.description, inputSchema: inputSchema(item.definition.input_schema), outputSchema: item.definition.output_schema, annotations: { readOnlyHint: item.definition.effects.every((effect) => effect.kind === "read") }, _meta: { "kujo/abilityId": item.definition.id, "kujo/abilityVersion": item.definition.version, "kujo/abilityDigest": item.definitionDigest, "kujo/effects": item.definition.effects } })) });
  if (method === "tools/call") {
    const item = tools.get(params.name); if (!item) return reply(id, mcpResult({ ok: false, error: { code: "ability_not_found", message: `Unknown tool: ${params.name}` } }, true));
    if (inflight.has(id)) return fail(null, -32600, "duplicate active request ID");
    if (inflight.size >= MAX_ACTIVE_REQUESTS) return fail(id, -32000, "MCP tool execution capacity reached");
    const controller = new AbortController();
    inflight.set(id, controller);
    try {
      const input = { ...(params.arguments || {}) }; const controls = input._kujo || {}; delete input._kujo;
      let result;
      try {
        result = await executeWithApproval(app, { abilityId: item.definition.id, input, controls: { ...controls, principal: { type: "workload", id: "opencode", tenant_id: "local", claims: {} }, host: "opencode", surface: "mcp" }, signal: controller.signal });
      } catch (error) {
        result = { ok: false, error: { code: error.code || "internal_error", message: String(error.message || error).slice(0, 4096) } };
      }
      return await reply(id, mcpResult(result, !result.ok));
    } finally { inflight.delete(id); }
  }
  return fail(id, -32601, `method not found: ${method}`);
}

async function* frames(stream) {
  const buffer = Buffer.allocUnsafe(MAX_REQUEST_BYTES);
  let bytes = 0;
  let oversized = false;
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (!oversized) {
        const length = end - start;
        if (bytes + length <= buffer.length) {
          chunk.copy(buffer, bytes, start, end);
          bytes += length;
        } else {
          oversized = true;
          yield null;
        }
      }
      if (newline === -1) break;
      if (!oversized) yield buffer.toString("utf8", 0, bytes);
      bytes = 0;
      oversized = false;
      start = newline + 1;
    }
  }
}

const running = new Set();
let closing = false;
const writeFailed = error => {
  if (closing) return;
  closing = true;
  for (const controller of inflight.values()) controller.abort();
  if (error?.code !== "EPIPE") process.exitCode = 1;
  process.stdin.destroy();
};
process.stdout.on("error", writeFailed);

try {
  for await (const line of frames(process.stdin)) {
    if (line === null) {
      await fail(null, -32600, "MCP request exceeded safety limit");
      continue;
    }
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); }
    catch { await fail(null, -32700, "parse error"); continue; }
    if (request?.method === "tools/call" && inflight.size < MAX_ACTIVE_REQUESTS) {
      const task = handle(request).catch(writeFailed);
      running.add(task);
      task.then(() => running.delete(task));
    } else {
      await handle(request);
    }
  }
} catch (error) {
  writeFailed(error);
} finally {
  await Promise.allSettled(running);
}
