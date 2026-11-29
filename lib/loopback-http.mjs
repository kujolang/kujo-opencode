import { request } from "node:http";
import { Readable } from "node:stream";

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

export async function fetchService(url, options) {
  if (url.protocol === "https:") return fetch(url, options);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) {
    throw Error("Cleartext service requests require a loopback origin");
  }
  const response = await openLoopbackRequest(url, options);
  const status = response.statusCode ?? 500;
  if (status >= 300 && status < 400) {
    response.destroy();
    throw Error("Service redirects are forbidden");
  }
  if (status === 204 || status === 205) {
    response.destroy();
    return new Response(null, { status });
  }
  const body = Readable.toWeb(response, {
    strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength },
  });
  return new Response(body, { status });
}
