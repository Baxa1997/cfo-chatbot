import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parentPort, workerData } from "node:worker_threads";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-node";
import type { ModelFile, ModelInfo, Reply, Request } from "./embed.ts";

const MAX_TOKENS = 512;
const { info, dir } = workerData as { info: ModelInfo; dir: string };
const host = process.env.HF_ENDPOINT || "https://huggingface.co";

/** Downloads a file once. Only the exact file that was tested is accepted. */
async function file({ path, sha256 }: ModelFile): Promise<string> {
  const target = join(dir, info.revision, basename(path));
  if (existsSync(target)) return target;
  await mkdir(join(dir, info.revision), { recursive: true });
  const response = await fetch(`${host}/${info.repository}/resolve/${info.revision}/${path}`);
  if (!response.ok || !response.body) throw new Error(`${path}: HTTP ${response.status} from ${host}`);
  const part = `${target}.part`;
  const hash = createHash("sha256");
  try {
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      new Transform({ transform: (chunk: Buffer, _, done) => done(null, (hash.update(chunk), chunk)) }),
      createWriteStream(part),
    );
    if (hash.digest("hex") !== sha256) throw new Error(`${path} is not the expected file`);
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
  }
  return target;
}

async function load() {
  // One at a time, the large one last, so that a failure leaves nothing half finished.
  const config = await file(info.tokenizerConfig);
  const tokenizer = await file(info.tokenizer);
  const weights = await file(info.weights);
  const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as object;
  return {
    tokenizer: new Tokenizer(await read(tokenizer), await read(config)),
    session: await InferenceSession.create(weights, {
      // One processor stays free for the server itself.
      intraOpNumThreads: Math.max(1, availableParallelism() - 1),
    }),
  };
}

// If this fails the thread ends with the error, and the next call starts a new one.
const { tokenizer, session } = await load();

async function embed(text: string): Promise<Float32Array> {
  const { ids } = tokenizer.encode(text, { truncation: true, max_length: MAX_TOKENS });
  const shape = [1, ids.length];
  const outputs = await session.run({
    input_ids: new Tensor("int64", BigInt64Array.from(ids, BigInt), shape),
    attention_mask: new Tensor("int64", new BigInt64Array(ids.length).fill(1n), shape),
  });
  const output = outputs[session.outputNames[0]];
  // In this model the first token stands for the whole text.
  const vector = (output.data as Float32Array).slice(0, output.dims[2]);
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

parentPort!.on("message", async ({ id, text }: Request) => {
  let reply: Reply;
  try {
    reply = { id, vector: await embed(text) };
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error) };
  }
  parentPort!.postMessage(reply);
});
