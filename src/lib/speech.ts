// Browser Web Speech API helpers (SpeechRecognition / webkitSpeechRecognition),
// including handling for iPhone/iPad Safari and Android Chrome quirks.

export interface SpeechRecognitionResultLike {
  0: { transcript: string };
  isFinal: boolean;
  length: number;
}
export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type Ctor = new () => SpeechRecognitionLike;

export function getSpeechRecognition(): Ctor | null {
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.webkitSpeechRecognition ?? w.SpeechRecognition ?? null;
}

export function isIOS(): boolean {
  const ua = navigator.userAgent || "";
  const iOSDevice = /iPad|iPhone|iPod/.test(ua);
  const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return iOSDevice || iPadOS;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim();
}

/** Length of the raw prefix of t that corresponds to acc (normalized match). */
function prefixLength(t: string, acc: string): number {
  const target = norm(acc).length;
  let count = 0;
  for (let i = 0; i < t.length; i++) {
    if (count >= target) return i;
    if (/[\p{L}\p{N}']/u.test(t[i])) count++;
  }
  return t.length;
}

/**
 * Join recognition results into one transcript.
 *
 * Normal browsers: results are sequential pieces, so join them.
 * iOS Safari bug: later results can repeat everything said so far
 * (cumulative), e.g. ["milk", "milk next eggs"]. Detect when a result starts
 * with the text collected so far and treat it as the full transcript instead of
 * appending, so words are not repeated.
 */
export function joinResults(results: ArrayLike<SpeechRecognitionResultLike>): { finalText: string; interim: string } {
  let acc = "";
  let interim = "";
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const t = (r[0]?.transcript ?? "").trim();
    if (!t) continue;
    const nAcc = norm(acc);
    const nT = norm(t);
    if (!r.isFinal) {
      if (nAcc && nT === nAcc) {
        interim = ""; // interim repeats the last final result (seen on Android Chrome)
      } else if (nAcc && nT.startsWith(nAcc + " ")) {
        interim = t.slice(prefixLength(t, acc)).trim(); // cumulative interim
      } else {
        interim = t;
      }
      continue;
    }
    if (!acc) acc = t;
    else if (nT === nAcc) continue; // exact repeat
    else if (nT.startsWith(nAcc + " ")) acc = t; // cumulative: replaces what we had
    else acc = acc + " " + t;
  }
  return { finalText: acc.trim(), interim: interim.trim() };
}
