import { request } from "node:http";

// Neither the global fetch dispatcher nor proxy settings should receive local
// Watchdog headers. Callers validate the loopback origin before dispatch.
export function openLoopbackRequest(url, { method, body, headers = {}, signal }) {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      agent: false, method, signal,
      headers: { ...headers, ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) },
    }, resolve);
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}
