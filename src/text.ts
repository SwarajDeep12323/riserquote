const ALIASES: Record<string, string> = {
  street: "st", avenue: "ave", road: "rd", drive: "dr", boulevard: "blvd", lane: "ln", court: "ct", place: "pl",
  highway: "hwy", parkway: "pkwy", suite: "ste", building: "bldg", north: "n", south: "s", east: "e", west: "w",
  apartments: "apts", center: "ctr", centre: "ctr", saint: "st",
};
const NOISE = new Set(["the", "at", "of", "and", "inc", "llc", "co", "a", "in", "on", "to", "for", "is", "was", "with"]);

export const words = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim().split(" ")
    .filter((w) => w && !NOISE.has(w)).map((w) => ALIASES[w] ?? w);

export function similarity(a: string, b: string): number {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / Math.min(x.size, y.size);
}

interface Place { building: string; address: string }

/** Street number plus the first street word, or a strongly overlapping building name when an address is missing. */
export function samePlace(a: Place, b: Place): boolean {
  const street = (s: string) => /^(\d+[a-z]?) (?:(?:n|s|e|w|ne|nw|se|sw) )?(\S+)/.exec(words(s).join(" "))?.slice(1).join(" ");
  const x = street(a.address), y = street(b.address);
  if (x && y) return x === y;
  return similarity(a.building, b.building) >= 0.75;
}

const squash = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** Is the quoted evidence really on the cited page? Ignores spacing and punctuation, which PDF text garbles. */
export function checkEvidence(evidence: string, pageText: string | undefined): "found" | "not_found" | "no_text" {
  const page = squash(pageText ?? "");
  if (page.length < 20) return "no_text"; // a scan
  const quote = squash(evidence);
  return quote.length >= 4 && page.includes(quote) ? "found" : "not_found";
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

/** A quantity counts as stated only if that number appears in the words the reader quoted for it. */
export function statesQuantity(quote: string, quantity: number): boolean {
  const s = quote.toLowerCase();
  if ((s.replaceAll(",", "").match(/\d+(\.\d+)?/g) ?? []).some((n) => Number(n) === quantity)) return true;
  const word = NUMBER_WORDS[quantity];
  return !!word && new RegExp(`\\b${word}\\b`).test(s);
}
