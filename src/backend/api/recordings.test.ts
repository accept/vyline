import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// index.ts と同じように Request を作り直してからルーターへ渡す。
// サーバーごと別プロセスで動かし、ほかのテストの DB に触らない。
const server = `
  const { recordingRouter } = await import(${JSON.stringify(join(import.meta.dir, "recordings.ts"))});
  const { Hono } = await import("hono");
  const app = new Hono().route("/:accountId/recordings", recordingRouter);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => app.fetch(new Request(req, { headers: new Headers(req.headers) })),
  });
  console.log(server.url.href);
`;

test("大きすぎる本文には 413 を返し、次の要求も受け付ける", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vyline-recordings-api-"));
  const child = Bun.spawn([process.execPath, "-e", server], {
    cwd: import.meta.dir,
    env: { ...process.env, VYLINE_DATA_DIR: dir, VYLINE_STORAGE_DIR: dir, VYLINE_LOG_DIR: dir },
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    let url = "";
    for await (const chunk of child.stdout) {
      url += new TextDecoder().decode(chunk);
      if (url.includes("\n")) break;
    }
    const start = (body: string | ReadableStream) =>
      fetch(`${url.trim()}u1/recordings/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(3_000),
      }).then((response) => response.status);

    // 同時に受け付けるのは 4 件まで。終わった分が数えられたままなら、5 件目から 429 になる。
    for (let i = 0; i < 5; i++) {
      expect(await start("a".repeat(17 * 1024))).toBe(413);
      // 大きさを知らせずに送る
      expect(await start(new Blob(["a".repeat(1024 * 1024)]).stream())).toBe(413);
    }
    expect(await start("{}")).toBe(400);
  } finally {
    child.kill();
    await child.exited;
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
