import { fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Its message is safe to show to the person who uploaded the file. */
export class UnreadablePdf extends Error {}

const MAX_GROWTH_MB = 200, MAX_SECONDS = 60;
let queue: Promise<unknown> = Promise.resolve();

/** Reads the text of each page. One file at a time, in a separate process that is stopped if it uses too much memory or time. */
export function readPdfPages(bytes: Uint8Array): Promise<string[]> {
  const result = queue.then(() => parseInChild(bytes));
  queue = result.catch(() => {});
  return result;
}

function parseInChild(bytes: Uint8Array): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const script = new URL(import.meta.url.endsWith(".ts") ? "./pdf-child.ts" : "./pdf-child.js", import.meta.url);
    const child = fork(fileURLToPath(script), { serialization: "advanced", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    const started = Date.now();
    let baseline = Infinity;
    const memoryKb = async () => Number(/VmRSS:\s+(\d+)/.exec(await readFile(`/proc/${child.pid}/status`, "utf8").catch(() => ""))?.[1] ?? 0);
    const settle = (finish: () => void) => {
      clearInterval(watch);
      child.kill("SIGKILL");
      finish();
    };
    const tooHeavy = () => settle(() => reject(new UnreadablePdf("This PDF is too complex to open safely. Print it to a new PDF and upload that.")));
    // pdf.js unpacks streams outside the JavaScript heap, so Node's own heap limit would not catch it.
    const watch = setInterval(async () => {
      if ((await memoryKb()) - baseline > MAX_GROWTH_MB * 1024 || Date.now() - started > MAX_SECONDS * 1000) tooHeavy();
    }, 50);
    child.on("message", async (reply: "ready" | { pages: string[] } | { error: string }) => {
      if (reply === "ready") {
        baseline = await memoryKb();
        child.send(bytes);
      } else settle(() => ("pages" in reply ? resolve(reply.pages) : reject(new UnreadablePdf(reply.error))));
    });
    child.once("error", (err) => settle(() => reject(err)));
    child.once("exit", tooHeavy); // does nothing once a reply has arrived
  });
}
