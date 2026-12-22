// Turns a spoken (or typed) phrase into separate shopping items.
// Kept free of UI and network code so an AI-based parser (e.g. via an AI Gateway)
// could be swapped in later behind the same signature: (text) => string[].

const LEADING_FILLERS = [
  /^(please\s+)?(can you\s+)?(add|buy|get|need|pick up|grab)\s+/i,
  /^(i|we)\s+(need|want|have to buy|have to get)\s+/i,
  /^(put|write)\s+(down\s+)?/i,
  /^(some|a|an|the)\s+/i,
];

const TRAILING_FILLERS = [/\s+(please|thanks|thank you)$/i];

const SEPARATORS = /\s*(?:,|;|\n|\band\b|\bplus\b|\balso\b|\bet\b|&)\s*/i;

function cleanOne(raw: string): string {
  let s = raw.trim().replace(/[.!?]+$/g, "").trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of LEADING_FILLERS) {
      const next = s.replace(re, "");
      if (next !== s) {
        s = next.trim();
        changed = true;
      }
    }
  }
  for (const re of TRAILING_FILLERS) s = s.replace(re, "").trim();
  return s;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function parseItems(text: string): string[] {
  if (!text) return [];
  let cleaned = text.trim();
  for (const re of TRAILING_FILLERS) cleaned = cleaned.replace(re, "").trim();
  const parts = cleaned
    .split(SEPARATORS)
    .map(cleanOne)
    .filter((s) => s.length > 0 && !/^(and|et|plus|also)$/i.test(s))
    .map(capitalize);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const key = p.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}
