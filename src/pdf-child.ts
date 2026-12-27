import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
// pdf.js would load it with the first file; loading it now keeps it out of that file's memory count.
import "pdfjs-dist/legacy/build/pdf.worker.mjs";

// Runs in its own process so a hostile PDF can only take down this one. See pdf-text.ts.

const MAX_PDF_PAGES = 100;

class Refused extends Error {}

interface Item { str: string; x: number; y: number; hasEOL: boolean }
interface Annotation { subtype: string; rect: number[]; fieldValue?: unknown; fieldType?: string; hidden?: boolean; contentsObj?: { str?: string } }

/** Answers typed into a fillable form, and notes typed over a page, are stored apart from the page's own text. */
function typedValues(annotations: Annotation[]): Item[] {
  return annotations.flatMap((a) => {
    const typed = a.subtype === "Widget" ? (a.fieldType === "Btn" ? "" : [a.fieldValue].flat().filter((v) => typeof v === "string").join(" "))
      : a.subtype === "FreeText" || a.subtype === "Text" ? a.contentsObj?.str ?? "" : "";
    return a.hidden || !typed.trim() ? [] : [{ str: typed, x: a.rect[0]!, y: (a.rect[1]! + a.rect[3]!) / 2, hasEOL: true }];
  });
}

/** Puts each typed answer after the printed words to its left, so a question and its answer read as one line. */
function merge(printed: Item[], typed: Item[]): Item[] {
  const all = [...printed];
  for (const t of typed) {
    let after = -1;
    all.forEach((p, i) => { if (p.str.trim() && Math.abs(p.y - t.y) < 12 && p.x < t.x) after = i; });
    if (after < 0) all.push(t);
    else all.splice(after + 1, 0, t);
  }
  return all;
}

async function parsePdf(bytes: Uint8Array): Promise<string[]> {
  if (!Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 1024)).includes("%PDF-")) {
    throw new Refused("This file is not a PDF. If it is a photo or a Word file, open it, choose Print, and save it as a PDF.");
  }
  const task = getDocument({ data: bytes, verbosity: VerbosityLevel.ERRORS, useSystemFonts: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new Refused(`This PDF has ${doc.numPages} pages. Split it into files of ${MAX_PDF_PAGES} pages or fewer.`);
    }
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const printed = items.flatMap((i) => ("str" in i ? [{ str: i.str, x: i.transform[4] as number, y: i.transform[5] as number, hasEOL: i.hasEOL }] : []));
      const typed = typedValues(await page.getAnnotations().catch(() => []) as Annotation[]);
      // Postgres jsonb cannot hold NUL characters or half of a surrogate pair.
      pages.push(merge(printed, typed).map((i) => i.str + (i.hasEOL ? "\n" : " ")).join("").replaceAll("\0", "").toWellFormed());
      page.cleanup();
    }
    return pages;
  } catch (err) {
    if (err instanceof Refused) throw err;
    if (err instanceof Error && err.name === "PasswordException") {
      throw new Refused("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new Refused("This PDF is damaged and could not be opened.");
  } finally {
    await task.destroy();
  }
}

process.once("message", async (bytes: Uint8Array) => {
  process.send!(await parsePdf(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)).then((pages) => ({ pages }), (err: Error) => ({ error: err.message })));
});
process.on("disconnect", () => process.exit(0));
process.send!("ready");
