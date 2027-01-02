import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { LocalEmbedder, MODEL } from "../server/embed.ts";

test("a file that isn't the tested model is refused, and the next call tries again", async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    response.end("something else");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  vi.stubEnv("HF_ENDPOINT", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const dir = await mkdtemp(join(tmpdir(), "model-"));
  const embedder = new LocalEmbedder(MODEL, dir);
  try {
    await expect(embedder.embed("a")).rejects.toThrow("is not the expected file");
    const before = requests.length;
    await expect(embedder.embed("a")).rejects.toThrow("is not the expected file");
    expect(requests.length).toBeGreaterThan(before);
    expect(requests[0]).toContain(`/${MODEL.repository}/resolve/${MODEL.revision}/`);
    expect((await readdir(dir, { recursive: true })).filter((name) => /onnx|json/.test(name))).toEqual([]);
  } finally {
    await embedder.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
