import { fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Its message is safe to show to the person who uploaded the file. */
export class UnreadablePdf extends Error {}

// Time is counted in processor seconds, because a slow server can take minutes over a long but harmless report.
const MAX_GROWTH_MB = 130, MAX_CPU_SECONDS = 15, MAX_SECONDS = 240;
let queue: Promise<unknown> = Promise.resolve();

/**
 * Reads the text of each page. One file at a time, in a separate process that is stopped if it uses too much memory or time.
 * Every file gets its own process, so nothing from one contractor's report can end up in another's.
 */
export function readPdfPages(bytes: Uint8Array): Promise<string[]> {
  const result = queue.then(() => parseInChild(bytes));
  queue = result.catch(() => {});
  return result;
}

async function usage(pid: number | undefined) {
  const [status, stat] = await Promise.all(["status", "stat"].map((f) => readFile(`/proc/${pid}/${f}`, "utf8").catch(() => "")));
  const times = stat!.slice(stat!.lastIndexOf(")") + 2).split(" "); // user and system time, in hundredths of a second
  return { kb: Number(/VmRSS:\s+(\d+)/.exec(status!)?.[1] ?? 0), cpu: (Number(times[11] ?? 0) + Number(times[12] ?? 0)) / 100 };
}

function parseInChild(bytes: Uint8Array): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const script = new URL(import.meta.url.endsWith(".ts") ? "./pdf-child.ts" : "./pdf-child.js", import.meta.url);
    const child = fork(fileURLToPath(script), { serialization: "advanced", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    const started = Date.now();
    let before = { kb: Infinity, cpu: Infinity };
    const settle = (finish: () => void) => {
      clearInterval(watch);
      child.kill("SIGKILL");
      finish();
    };
    const tooHeavy = () => settle(() => reject(new UnreadablePdf("This PDF is too complex to open safely. Print it to a new PDF and upload that.")));
    // pdf.js unpacks streams outside the JavaScript heap, so Node's own heap limit would not catch it.
    const watch = setInterval(async () => {
      const now = await usage(child.pid);
      if (now.kb - before.kb > MAX_GROWTH_MB * 1024 || now.cpu - before.cpu > MAX_CPU_SECONDS || Date.now() - started > MAX_SECONDS * 1000) tooHeavy();
    }, 50);
    child.on("message", async (reply: "ready" | { pages: string[] } | { error: string }) => {
      if (reply === "ready") {
        before = await usage(child.pid);
        child.send(bytes, () => {}); // if the process has just gone, its exit below is what counts
      } else settle(() => ("pages" in reply ? resolve(reply.pages) : reject(new UnreadablePdf(reply.error))));
    });
    child.once("error", (err) => settle(() => reject(err)));
    child.once("exit", tooHeavy); // does nothing once a reply has arrived
  });
}
