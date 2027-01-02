import { Worker } from "node:worker_threads";
import type { Embedder } from "./rag.ts";

export interface ModelFile {
  path: string;
  sha256: string;
}

export interface ModelInfo {
  /** Repository on Hugging Face, and the exact version of it. */
  repository: string;
  revision: string;
  weights: ModelFile;
  tokenizer: ModelFile;
  tokenizerConfig: ModelFile;
}

/** BGE-M3, MIT licence. The smaller models tried were much worse at Uzbek: see tests/search. */
export const MODEL: ModelInfo = {
  repository: "Xenova/bge-m3",
  revision: "4de13258303883538bd53b696b452bf8099f0858",
  weights: {
    path: "onnx/model_quantized.onnx",
    sha256: "0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d",
  },
  tokenizer: {
    path: "tokenizer.json",
    sha256: "6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790",
  },
  tokenizerConfig: {
    path: "tokenizer_config.json",
    sha256: "7e4c1cc848840aeccdd763458c18dd525eb0f795c992e00ebe9c28554e7db2d4",
  },
};

interface Job {
  resolve: (vector: Float32Array) => void;
  reject: (error: Error) => void;
}

export interface Request {
  id: number;
  text: string;
}

export interface Reply {
  id: number;
  vector?: Float32Array;
  error?: string;
}

/**
 * Runs the model on this server, so no text leaves it. The work happens in a
 * thread of its own, because it would otherwise hold up every other request.
 */
export class LocalEmbedder implements Embedder {
  readonly model: string;
  private info: ModelInfo;
  private dir: string;
  private worker?: Worker;
  private jobs = new Map<number, Job>();
  private nextId = 1;

  /** The model is downloaded into `dir` the first time. */
  constructor(info: ModelInfo, dir: string) {
    this.info = info;
    this.dir = dir;
    this.model = `${info.repository}@${info.revision.slice(0, 12)}:${info.weights.path}`;
  }

  embed(text: string): Promise<Float32Array> {
    const worker = (this.worker ??= this.start());
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      worker.postMessage({ id, text } satisfies Request);
    });
  }

  async close() {
    await this.worker?.terminate();
  }

  private start(): Worker {
    const worker = new Worker(new URL("./embed-worker.ts", import.meta.url), {
      workerData: { info: this.info, dir: this.dir },
    });
    worker.unref();
    worker.on("message", ({ id, vector, error }: Reply) => {
      const job = this.jobs.get(id);
      this.jobs.delete(id);
      if (vector) job?.resolve(vector);
      else job?.reject(new Error(error));
    });
    // The model could not be loaded, or the thread crashed. The next call starts a new one.
    const stop = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const job of this.jobs.values()) job.reject(error);
      this.jobs.clear();
    };
    worker.on("error", stop);
    worker.on("exit", (code) => stop(new Error(`The model's thread stopped with code ${code}`)));
    return worker;
  }
}
