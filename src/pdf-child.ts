import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";

// Runs in its own process so a hostile PDF can only take down this one. See pdf-text.ts.

const MAX_PDF_PAGES = 100;

class Refused extends Error {}

async function parsePdf(bytes: Uint8Array): Promise<string[]> {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) throw new Refused("This file is not a PDF.");
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS, useSystemFonts: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new Refused(`This PDF has ${doc.numPages} pages. Split it into files of ${MAX_PDF_PAGES} pages or fewer.`);
    }
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      // Postgres jsonb cannot hold NUL characters.
      pages.push(items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : " ") : "")).join("").replaceAll("\0", ""));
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
  const reply = await parsePdf(bytes).then((pages) => ({ pages }), (err: Error) => ({ error: err.message }));
  process.send!(reply, () => process.exit(0));
});
process.send!("ready");
