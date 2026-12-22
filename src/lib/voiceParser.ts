// Turns spoken (or typed) text into separate shopping items.
// Primary spoken line break: the word "next" (case-insensitive), plus the
// French words "suivant", "suivante", "prochain" and the Spanish word "siguiente".
// Commas, semicolons, new lines, "and", "plus", "also", "et", "&" also split.
// Pure functions, no UI or network code, so an AI-based parser (e.g. via an AI
// Gateway) could be swapped in later behind the same signatures.

export interface VoiceLines {
  /** Finished lines (a "next" was said after them). */
  done: string[];
  /** The line currently being spoken (after the last "next"). */
  current: string;
}

const LEADING_FILLERS = [
  /^(please\s+)?(can you\s+)?(add|buy|get|need|pick up|grab)\s+/i,
  /^(i|we)\s+(need|want|have to buy|have to get)\s+/i,
  /^(put|write)\s+(down\s+)?/i,
  /^(some|a|an|the)\s+/i,
];

const TRAILING_FILLERS = [/\s+(please|thanks|thank you)$/i];

const SECONDARY_SEPARATORS = /\s*(?:,|;|\n|\band\b|\bplus\b|\balso\b|\bet\b|\by\b|\baussi\b|&)\s*/i;

// "next" (and FR suivant/suivante/prochain, ES siguiente), optionally wrapped in
// punctuation: "next", "Next.", ", suivant,"
const NEXT_WORD = /(?:^|[\s,.;:!?])(?:next|suivants?|suivantes?|prochaine?s?|siguientes?)(?=$|[\s,.;:!?])/gi;

function stripEdges(s: string): string {
  return s.replace(/^[\s,.;:!?]+/, "").replace(/[\s,.;:!?]+$/, "");
}

/** Clean one item phrase: trim punctuation and filler words, capitalize. */
export function cleanItem(raw: string): string {
  let s = stripEdges(raw ?? "");
  let cleaned = s;
  for (const re of TRAILING_FILLERS) cleaned = cleaned.replace(re, "");
  s = stripEdges(cleaned);
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of LEADING_FILLERS) {
      const next = s.replace(re, "");
      if (next !== s) {
        s = stripEdges(next);
        changed = true;
      }
    }
  }
  if (!s || /^(and|et|y|plus|also|aussi|next|suivants?|suivantes?|prochaine?s?|siguientes?)$/i.test(s)) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Split one segment (between "next" words) on commas / "and" etc. */
function splitSegment(segment: string): string[] {
  let s = (segment ?? "").trim();
  for (const re of TRAILING_FILLERS) s = s.replace(re, "").trim();
  return s
    .split(SECONDARY_SEPARATORS)
    .map(cleanItem)
    .filter((x) => x.length > 0);
}

/** Split a transcript on the spoken word "next". */
export function splitOnNext(text: string): { segments: string[]; endsWithNext: boolean } {
  const t = text ?? "";
  const segments: string[] = [];
  let last = 0;
  let endsWithNext = false;
  NEXT_WORD.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NEXT_WORD.exec(t)) !== null) {
    segments.push(t.slice(last, m.index));
    last = m.index + m[0].length;
    endsWithNext = true;
    if (m[0].length === 0) NEXT_WORD.lastIndex++;
  }
  const tail = t.slice(last);
  if (stripEdges(tail) !== "") endsWithNext = false;
  segments.push(tail);
  return { segments, endsWithNext };
}

/**
 * Live view of dictation: finished lines plus the current line.
 * "milk next eggs next paper" -> done [Milk, Eggs], current "Paper".
 */
export function splitVoiceLines(text: string): VoiceLines {
  const { segments, endsWithNext } = splitOnNext(text);
  const pieces = segments.map((seg) => splitSegment(seg));
  if (endsWithNext) {
    return { done: pieces.flat(), current: "" };
  }
  const currentPieces = pieces.length ? pieces[pieces.length - 1] : [];
  const done = pieces.slice(0, -1).flat();
  // Commas / "and" inside the current line finish the earlier pieces.
  if (currentPieces.length > 1) done.push(...currentPieces.slice(0, -1));
  return { done, current: currentPieces.length ? currentPieces[currentPieces.length - 1] : "" };
}

/** All items in a phrase, e.g. for typed input: "milk, eggs and bread" -> [Milk, Eggs, Bread]. */
export function parseItems(text: string): string[] {
  if (!text) return [];
  const { segments } = splitOnNext(text);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const seg of segments) {
    for (const item of splitSegment(seg)) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
}
