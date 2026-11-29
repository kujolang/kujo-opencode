import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";

const cancelled = () => Object.assign(new Error("operation cancelled"), { name: "AbortError" });

export function kujoChildEnvironment(overrides = {}, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    if (/^(KUJO_(MODULE_PATH|ISOLATED_IMPORTS|SCRIPT_ARGS(_JSON)?|(ABILITY_GATEWAY|LEASH|WATCHDOG)_TOKEN)|WDG_API_AUTH_TOKEN)$/i.test(key)) delete env[key];
  }
  return { ...env, ...overrides, KUJO_ISOLATED_IMPORTS: "1" };
}

export function run(command, args, options = {}) {
  if (options.signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const group = options.killTree && process.platform !== "win32";
    const child = spawn(command, args, {
      cwd: options.cwd, env: options.env || process.env, stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true, detached: group,
    });
    function kill() {
      if (!child.pid) return;
      if (group) {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) { if (error.code !== "ESRCH") child.kill("SIGKILL"); }
      } else if (options.killTree) {
        const system = process.env.SystemRoot || process.env.WINDIR;
        if (!system || !isAbsolute(system)) return child.kill("SIGKILL");
        const task = spawn(join(system, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        task.once("error", () => child.kill("SIGKILL"));
        task.once("exit", code => { if (code !== 0 && child.exitCode === null) child.kill("SIGKILL"); });
      } else {
        child.kill("SIGKILL");
      }
    }
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let failure;
    const limit = options.maxBytes ?? 8 * 1024 * 1024;
    function terminate(error) {
      if (failure) return;
      failure = error;
      kill();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    const collect = bucket => chunk => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > limit) {
        terminate(Object.assign(new Error("command output exceeded safety limit"), { code: "ability_output_limit" }));
        return;
      }
      bucket.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    const abort = () => terminate(cancelled());
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => terminate(Object.assign(new Error("command timed out"), { code: "ability_command_timeout" })), options.timeoutMs ?? 120_000);
    child.once("error", error => { failure ??= error; });
    if (group) child.once("exit", () => { if (!failure) kill(); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (failure) return reject(failure);
      resolve({ exitCode: code, signal, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}
