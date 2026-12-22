// Free ($0) translation of list / template items and preparation notes.
// Display-only: nothing here writes to the shared database.
//
// Order used for each text:
//   1. localStorage cache ("sl.tr", keyed by target language + original text)
//   2. built-in EN/FR/ES grocery & recipe dictionary (works offline)
//   3. Google's free translate endpoint (clients5.google.com, CORS *, auto source)
//   4. Google translate_a/single (gtx) as a second try
//   5. MyMemory free API (CORS *) as a third try
// If a text cannot be translated, it is left as the original.
import type { Lang } from "./i18n";

const CACHE_KEY = "sl.tr";
const MAX_CACHE = 3000;

// [en, fr, es]
const DICT: [string, string, string][] = [
  ["milk", "lait", "leche"],
  ["eggs", "œufs", "huevos"],
  ["egg", "œuf", "huevo"],
  ["butter", "beurre", "mantequilla"],
  ["flour", "farine", "harina"],
  ["all-purpose flour", "farine tout usage", "harina de trigo"],
  ["sugar", "sucre", "azúcar"],
  ["powdered sugar", "sucre à glacer", "azúcar glas"],
  ["icing sugar", "sucre à glacer", "azúcar glas"],
  ["brown sugar", "cassonade", "azúcar morena"],
  ["salt", "sel", "sal"],
  ["pepper", "poivre", "pimienta"],
  ["black pepper", "poivre noir", "pimienta negra"],
  ["water", "eau", "agua"],
  ["oil", "huile", "aceite"],
  ["olive oil", "huile d'olive", "aceite de oliva"],
  ["vegetable oil", "huile végétale", "aceite vegetal"],
  ["phyllo", "pâte phyllo", "masa filo"],
  ["phyllo dough", "pâte phyllo", "masa filo"],
  ["filo pastry", "pâte phyllo", "masa filo"],
  ["semolina", "semoule", "sémola"],
  ["cream", "crème", "crema"],
  ["whipping cream", "crème à fouetter", "crema para batir"],
  ["heavy cream", "crème 35 %", "crema espesa"],
  ["sour cream", "crème sure", "crema agria"],
  ["cheese", "fromage", "queso"],
  ["cream cheese", "fromage à la crème", "queso crema"],
  ["yogurt", "yogourt", "yogur"],
  ["greek yogurt", "yogourt grec", "yogur griego"],
  ["bread", "pain", "pan"],
  ["rice", "riz", "arroz"],
  ["pasta", "pâtes", "pasta"],
  ["spaghetti", "spaghettis", "espaguetis"],
  ["potatoes", "pommes de terre", "papas"],
  ["potato", "pomme de terre", "papa"],
  ["onions", "oignons", "cebollas"],
  ["onion", "oignon", "cebolla"],
  ["garlic", "ail", "ajo"],
  ["tomatoes", "tomates", "tomates"],
  ["tomato", "tomate", "tomate"],
  ["tomato sauce", "sauce tomate", "salsa de tomate"],
  ["tomato paste", "pâte de tomate", "pasta de tomate"],
  ["carrots", "carottes", "zanahorias"],
  ["lettuce", "laitue", "lechuga"],
  ["cucumbers", "concombres", "pepinos"],
  ["cucumber", "concombre", "pepino"],
  ["peppers", "poivrons", "pimientos"],
  ["bell pepper", "poivron", "pimiento"],
  ["mushrooms", "champignons", "champiñones"],
  ["spinach", "épinards", "espinaca"],
  ["broccoli", "brocoli", "brócoli"],
  ["celery", "céleri", "apio"],
  ["lemons", "citrons", "limones"],
  ["lemon", "citron", "limón"],
  ["lemon juice", "jus de citron", "jugo de limón"],
  ["lemon zest", "zeste de citron", "ralladura de limón"],
  ["oranges", "oranges", "naranjas"],
  ["orange", "orange", "naranja"],
  ["orange juice", "jus d'orange", "jugo de naranja"],
  ["apples", "pommes", "manzanas"],
  ["apple", "pomme", "manzana"],
  ["bananas", "bananes", "plátanos"],
  ["banana", "banane", "plátano"],
  ["strawberries", "fraises", "fresas"],
  ["blueberries", "bleuets", "arándanos"],
  ["grapes", "raisins", "uvas"],
  ["chicken", "poulet", "pollo"],
  ["chicken breasts", "poitrines de poulet", "pechugas de pollo"],
  ["ground beef", "bœuf haché", "carne molida de res"],
  ["beef", "bœuf", "carne de res"],
  ["pork", "porc", "cerdo"],
  ["bacon", "bacon", "tocino"],
  ["ham", "jambon", "jamón"],
  ["sausages", "saucisses", "salchichas"],
  ["fish", "poisson", "pescado"],
  ["salmon", "saumon", "salmón"],
  ["shrimp", "crevettes", "camarones"],
  ["turkey", "dinde", "pavo"],
  ["vanilla", "vanille", "vainilla"],
  ["vanilla extract", "extrait de vanille", "extracto de vainilla"],
  ["cinnamon", "cannelle", "canela"],
  ["honey", "miel", "miel"],
  ["syrup", "sirop", "jarabe"],
  ["maple syrup", "sirop d'érable", "jarabe de arce"],
  ["nuts", "noix", "nueces"],
  ["walnuts", "noix de Grenoble", "nueces"],
  ["almonds", "amandes", "almendras"],
  ["raisins", "raisins secs", "pasas"],
  ["chocolate", "chocolat", "chocolate"],
  ["baking powder", "poudre à pâte", "polvo de hornear"],
  ["baking soda", "bicarbonate de soude", "bicarbonato de sodio"],
  ["yeast", "levure", "levadura"],
  ["cornstarch", "fécule de maïs", "maicena"],
  ["corn starch", "fécule de maïs", "maicena"],
  ["bread crumbs", "chapelure", "pan rallado"],
  ["breadcrumbs", "chapelure", "pan rallado"],
  ["coffee", "café", "café"],
  ["tea", "thé", "té"],
  ["juice", "jus", "jugo"],
  ["paper towels", "essuie-tout", "toallas de papel"],
  ["toilet paper", "papier hygiénique", "papel higiénico"],
  ["dish soap", "savon à vaisselle", "jabón para platos"],
  ["laundry detergent", "détergent à lessive", "detergente para ropa"],
  ["soap", "savon", "jabón"],
  ["frozen peas", "pois surgelés", "guisantes congelados"],
  ["beans", "haricots", "frijoles"],
  ["chickpeas", "pois chiches", "garbanzos"],
  ["lentils", "lentilles", "lentejas"],
  ["oats", "flocons d'avoine", "avena"],
  ["cereal", "céréales", "cereal"],
  ["jam", "confiture", "mermelada"],
  ["mayonnaise", "mayonnaise", "mayonesa"],
  ["mustard", "moutarde", "mostaza"],
  ["ketchup", "ketchup", "ketchup"],
  ["vinegar", "vinaigre", "vinagre"],
  ["parsley", "persil", "perejil"],
  ["mint", "menthe", "menta"],
  ["dill", "aneth", "eneldo"],
  ["oregano", "origan", "orégano"],
  ["basil", "basilic", "albahaca"],
  ["rose water", "eau de rose", "agua de rosas"],
  ["orange blossom water", "eau de fleur d'oranger", "agua de azahar"],
  ["pistachios", "pistaches", "pistachos"],
  ["ice cream", "crème glacée", "helado"],
  ["whipped cream", "crème fouettée", "crema batida"],
];

const IDX: Record<Lang, number> = { en: 0, fr: 1, es: 2 };

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFC")
    .replace(/[’]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "")
    .trim();
}

const lookup = new Map<string, [string, string, string]>();
for (const row of DICT) for (const v of row) lookup.set(norm(v), row);

function dictTranslate(text: string, target: Lang): string | null {
  const row = lookup.get(norm(text));
  return row ? row[IDX[target]] : null;
}

type Cache = Record<string, string>;
function loadCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const v = raw ? (JSON.parse(raw) as Cache) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function saveCache(c: Cache): void {
  try {
    const keys = Object.keys(c);
    if (keys.length > MAX_CACHE) for (const k of keys.slice(0, keys.length - MAX_CACHE)) delete c[k];
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    /* ignore */
  }
}
const ck = (target: Lang, text: string) => target + "\u0001" + text;

function matchCase(original: string, translated: string): string {
  const o = original.trim();
  if (o && o[0] === o[0].toUpperCase() && o[0] !== o[0].toLowerCase() && translated) {
    return translated[0].toUpperCase() + translated.slice(1);
  }
  return translated;
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const ctrl = new AbortController();
  const id = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally {
    window.clearTimeout(id);
  }
}

/** clients5.google.com: returns [["lait","en"], ...] in the same order as the q params. */
async function googleClients5(texts: string[], target: Lang): Promise<string[]> {
  const qs = texts.map((x) => "&q=" + encodeURIComponent(x)).join("");
  const data = await fetchJson("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=" + target + qs);
  const arr = Array.isArray(data) ? data : [data];
  if (arr.length !== texts.length) throw new Error("bad response");
  return arr.map((x) => (Array.isArray(x) ? String(x[0] ?? "") : String(x ?? "")));
}

/** translate.googleapis.com gtx: one text per call. */
async function googleGtx(text: string, target: Lang): Promise<string> {
  const data = (await fetchJson(
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" + target + "&dt=t&q=" + encodeURIComponent(text),
  )) as unknown[];
  const parts = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
  const out = parts.map((p) => (Array.isArray(p) ? String(p[0] ?? "") : "")).join("");
  if (!out) throw new Error("bad response");
  return out;
}

async function myMemory(text: string, target: Lang): Promise<string> {
  const data = (await fetchJson(
    "https://api.mymemory.translated.net/get?q=" + encodeURIComponent(text) + "&langpair=autodetect|" + target,
  )) as { responseStatus?: number | string; responseData?: { translatedText?: string } };
  const out = data?.responseData?.translatedText;
  if (!out || Number(data.responseStatus) !== 200) throw new Error("bad response");
  return out;
}

export interface TranslateResult {
  /** original text -> translated text (original kept when translation failed) */
  map: Record<string, string>;
  /** true when at least one text could not be translated by any method */
  failed: boolean;
}

/** Translate texts into the target language (display only). */
export async function translateTexts(texts: string[], target: Lang): Promise<TranslateResult> {
  const map: Record<string, string> = {};
  const cache = loadCache();
  let cacheDirty = false;
  const pending: string[] = [];
  for (const raw of texts) {
    const text = raw;
    if (map[text] !== undefined || pending.includes(text)) continue;
    if (!text.trim() || !/\p{L}/u.test(text)) {
      map[text] = text;
      continue;
    }
    const hit = cache[ck(target, text)];
    if (hit) {
      map[text] = hit;
      continue;
    }
    const d = dictTranslate(text, target);
    if (d) {
      map[text] = matchCase(text, d);
      cache[ck(target, text)] = map[text];
      cacheDirty = true;
      continue;
    }
    pending.push(text);
  }

  let failed = false;
  const store = (text: string, out: string) => {
    const v = out.trim();
    if (!v) return false;
    map[text] = matchCase(text, v);
    cache[ck(target, text)] = map[text];
    cacheDirty = true;
    return true;
  };

  if (pending.length > 0) {
    let left = pending;
    // Batch in chunks so URLs stay short.
    const still: string[] = [];
    for (let i = 0; i < left.length; i += 20) {
      const chunk = left.slice(i, i + 20);
      try {
        const outs = await googleClients5(chunk, target);
        chunk.forEach((x, j) => {
          if (!store(x, outs[j])) still.push(x);
        });
      } catch {
        still.push(...chunk);
      }
    }
    left = still;
    const still2: string[] = [];
    for (const x of left) {
      try {
        if (!store(x, await googleGtx(x, target))) still2.push(x);
      } catch {
        still2.push(x);
      }
    }
    for (const x of still2) {
      try {
        if (!store(x, await myMemory(x, target))) {
          map[x] = x;
          failed = true;
        }
      } catch {
        map[x] = x;
        failed = true;
      }
    }
  }
  if (cacheDirty) saveCache(cache);
  return { map, failed };
}

/** Translate multi-line notes, keeping line breaks. */
export async function translateNotes(notes: string, target: Lang): Promise<{ text: string; failed: boolean }> {
  const lines = notes.split("\n");
  const r = await translateTexts(lines.filter((l) => l.trim()), target);
  return { text: lines.map((l) => (l.trim() ? (r.map[l] ?? l) : l)).join("\n"), failed: r.failed };
}
