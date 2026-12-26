import { inflateSync } from "node:zlib";
import PDFDocument from "pdfkit";
import { UserError } from "./audit.ts";

const MAX_BYTES = 1024 * 1024, MAX_SIDE = 2000;

function size(b: Buffer): { mime: string; width: number; height: number } | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.length > 33) {
    return { mime: "image/png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < b.length && b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
    const marker = b[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { mime: "image/jpeg", width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) };
  }
  return null;
}

function pngData(b: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= b.length;) {
    const length = b.readUInt32BE(at);
    if (b.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(b.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  return Buffer.concat(parts);
}

/** Accepts a logo only after decoding it, because it is drawn on every quote and a bad one would break them all. */
export async function checkLogo(b: Buffer): Promise<string> {
  const problem = new UserError(`The logo must be a PNG or JPEG under 1 MB and at most ${MAX_SIDE} pixels wide and tall.`);
  const image = b.length <= MAX_BYTES ? size(b) : null;
  if (!image || !image.width || !image.height || image.width > MAX_SIDE || image.height > MAX_SIDE) throw problem;
  try {
    // The size in the header can lie, so also cap what the pixel data unpacks to: 8 bytes a pixel is the most PNG allows.
    if (image.mime === "image/png") inflateSync(pngData(b), { maxOutputLength: (image.width * 8 + 1) * image.height + 65_536 });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the logo could not be drawn")), 5000);
      const doc = new PDFDocument();
      doc.on("data", () => {}).on("end", () => { clearTimeout(timer); resolve(); }).on("error", reject);
      doc.image(b, 0, 0, { fit: [150, 50] });
      doc.end();
    });
  } catch {
    throw new UserError("That logo file is damaged. Save it again as a PNG or JPEG and upload the new file.");
  }
  return image.mime;
}
