import { createReader, type Reader } from "./ai.ts";
import { processNextReport } from "./reports.ts";

/** Reads queued reports in the background, two at a time. Returns a function that stops after the current ones. */
export function startWorker(reader: Reader = createReader(), concurrency = 2, idleMs = 3000): () => Promise<void> {
  let running = true;
  const loop = async () => {
    while (running) {
      const worked = await processNextReport(reader).catch((err) => {
        console.error("worker:", err);
        return false;
      });
      if (!worked && running) await new Promise((r) => setTimeout(r, idleMs));
    }
  };
  const loops = Array.from({ length: concurrency }, loop);
  return async () => {
    running = false;
    await Promise.all(loops);
  };
}
