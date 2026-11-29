import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const OPEN_FILE = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const MAX_JSON_BYTES = 1024 * 1024;

export async function openRegularRead(path) {
  const expected = await lstat(path);
  if (!expected.isFile() || expected.nlink !== 1) throw Error("expected an unlinked regular file");
  const file = await open(path, OPEN_FILE);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.dev !== expected.dev || info.ino !== expected.ino) {
      throw Error("regular file identity changed before inspection");
    }
    return { file, size: info.size };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readAt(file, buffer, position) {
  let total = 0;
  while (total < buffer.length) {
    const { bytesRead } = await file.read(buffer, total, buffer.length - total, position + total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

export async function readJson(path, fallback = null) {
  try {
    const file = await open(path, OPEN_FILE);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_JSON_BYTES) throw Error("expected a JSON file of at most 1 MiB");
      const bytes = await readAt(file, Buffer.alloc(info.size + 1), 0);
      if (bytes.length !== info.size) throw Error("JSON file changed size during the read");
      return JSON.parse(bytes.toString("utf8"));
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`cannot parse ${path}: ${error.message}`);
  }
}

export async function writeJson(path, value, mode = 0o600) {
  return writeText(path, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export async function writeText(path, text, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  const file = await open(temporary, "wx", mode);
  try {
    try { await file.writeFile(text); }
    finally { await file.close(); }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function readLastLines(path, limit, maxBytes = 1024 * 1024) {
  let file;
  try { file = await open(path, OPEN_FILE); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  try {
    const info = await file.stat();
    if (!info.isFile()) throw Error("expected a regular receipt file");
    let position = info.size;
    let bytes = 0;
    let lines = 0;
    const chunks = [];
    while (position > 0 && bytes < maxBytes && lines <= limit + 1) {
      const length = Math.min(64 * 1024, position, maxBytes - bytes);
      position -= length;
      const buffer = await readAt(file, Buffer.alloc(length), position);
      if (buffer.length !== length) {
        chunks.length = 0;
        lines = 0;
      }
      chunks.push(buffer);
      bytes += length;
      for (let offset = buffer.indexOf(10); offset !== -1; offset = buffer.indexOf(10, offset + 1)) lines += 1;
    }
    let buffer = Buffer.concat(chunks.reverse());
    if (position > 0 && (await readAt(file, Buffer.alloc(1), position - 1))[0] !== 10) {
      const boundary = buffer.indexOf(10);
      if (boundary === -1) return [];
      buffer = buffer.subarray(boundary + 1);
    }
    return buffer.toString("utf8").split("\n").filter(Boolean).slice(-limit);
  } finally {
    await file.close();
  }
}
