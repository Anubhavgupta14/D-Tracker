import versesData from "./gita.json";

/**
 * Bhagavad Gita wisdom, for consoling her when she's overthinking, anxious, low,
 * or carrying something she can't say out loud.
 *
 * Source: Kaggle "a2m2a2n2/bhagwad-gita-dataset" (700 verses, Sanskrit +
 * transliteration + English meaning), converted to ./gita.json.
 *
 * Retrieval is two-layered so quotes are accurate, not hallucinated:
 *   1. a small, hand-verified set of the most fitting famous verses per feeling,
 *   2. a keyword search over the English meaning, to pick up what she wrote.
 */

export interface Verse {
  id: string; // "2.47"
  ch: number;
  v: number;
  tr: string; // transliteration
  en: string; // English meaning
}

const VERSES = versesData as Verse[];
const BY_ID = new Map(VERSES.map((x) => [x.id, x]));

export type Feeling =
  | "overthinking"
  | "anxiety"
  | "sadness"
  | "grief"
  | "fear"
  | "anger"
  | "guilt"
  | "loneliness"
  | "stress"
  | "hopelessness"
  | "attachment"
  | "peace"
  | "purpose"
  | "general";

/** Curated famous verses + search keywords for each feeling. IDs are chapter.verse. */
const THEMES: Record<Feeling, { boost: string[]; keywords: string[] }> = {
  overthinking: {
    boost: ["6.5", "6.26", "6.35", "2.70"],
    keywords: ["mind", "restless", "wander", "control", "doubt", "thought", "steady", "calm"],
  },
  anxiety: {
    boost: ["2.47", "2.48", "12.15", "18.66"],
    keywords: ["anxiety", "fear", "worry", "fruit", "result", "attachment", "equanimity", "surrender"],
  },
  sadness: {
    boost: ["2.14", "2.11", "2.27", "5.22"],
    keywords: ["grief", "sorrow", "mourn", "wise", "pleasure", "pain", "fleeting", "impermanent"],
  },
  grief: {
    boost: ["2.13", "2.20", "2.22", "2.27"],
    keywords: ["death", "soul", "imperishable", "eternal", "body", "born", "grieve"],
  },
  fear: {
    boost: ["4.10", "2.40", "18.30", "2.3"],
    keywords: ["fear", "fearless", "danger", "refuge", "protect", "brave", "weakness"],
  },
  anger: {
    boost: ["2.62", "2.63", "16.21", "5.26"],
    keywords: ["anger", "wrath", "desire", "delusion", "craving", "senses"],
  },
  guilt: {
    boost: ["18.66", "4.36", "9.30", "4.37"],
    keywords: ["sin", "forgive", "evil", "purify", "fire", "worst", "redeem"],
  },
  loneliness: {
    boost: ["6.30", "9.29", "18.61", "6.31"],
    keywords: ["everywhere", "all beings", "heart", "never lost", "dwells", "present"],
  },
  stress: {
    boost: ["2.47", "2.48", "3.35", "2.50"],
    keywords: ["duty", "action", "work", "balance", "equanimity", "skill", "burden"],
  },
  hopelessness: {
    boost: ["2.3", "6.5", "18.78", "2.37"],
    keywords: ["weakness", "arise", "elevate", "victory", "despair", "strength", "yield"],
  },
  attachment: {
    boost: ["2.62", "2.47", "3.19", "2.71"],
    keywords: ["attachment", "desire", "cling", "detached", "fruit", "longing"],
  },
  peace: {
    boost: ["2.70", "2.71", "5.29", "2.66"],
    keywords: ["peace", "calm", "ocean", "tranquil", "contentment", "still"],
  },
  purpose: {
    boost: ["2.47", "3.35", "18.47", "18.63"],
    keywords: ["duty", "purpose", "own", "path", "reflect", "act", "nature"],
  },
  general: {
    boost: ["2.47", "2.48", "6.5", "2.14", "18.66", "2.70"],
    keywords: ["mind", "peace", "attachment", "duty", "equanimity", "soul"],
  },
};

const STOP = new Set(
  "the a an and or but of to in on for with is am are was were be been being i you he she it we they my your his her this that these those not no so very just really feel feeling about over cant can't dont don't im i'm me".split(
    /\s+/,
  ),
);

function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z']{3,}/g) ?? []).filter((w) => !STOP.has(w));
}

export interface WisdomHit {
  ref: string; // "Chapter 2, Verse 47"
  id: string;
  transliteration: string;
  meaning: string;
}

const toHit = (v: Verse): WisdomHit => ({
  ref: `Chapter ${v.ch}, Verse ${v.v}`,
  id: v.id,
  transliteration: v.tr,
  meaning: v.en,
});

/**
 * Return a few relevant verses for a feeling and (optionally) what she wrote.
 * Hand-verified verses come first; keyword matches fill the rest.
 */
export function findWisdom(feeling: Feeling, about = "", limit = 3): WisdomHit[] {
  const theme = THEMES[feeling] ?? THEMES.general;
  const words = [...new Set([...theme.keywords, ...tokens(about)])];

  // 1) Curated verses that actually exist in the dataset.
  const picked: Verse[] = [];
  const seen = new Set<string>();
  for (const id of theme.boost) {
    const v = BY_ID.get(id);
    if (v && !seen.has(id)) {
      picked.push(v);
      seen.add(id);
    }
  }

  // 2) Keyword scoring over English meaning for anything she wrote.
  if (words.length) {
    const scored = VERSES.filter((v) => !seen.has(v.id))
      .map((v) => {
        const hay = v.en.toLowerCase();
        let s = 0;
        for (const w of words) if (hay.includes(w)) s += 1;
        return { v, s };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    for (const { v } of scored) {
      if (picked.length >= Math.max(limit, theme.boost.length)) break;
      picked.push(v);
      seen.add(v.id);
    }
  }

  return picked.slice(0, limit).map(toHit);
}

/** Look up one verse by "chapter.verse", if the agent wants a specific one. */
export function verseById(id: string): WisdomHit | null {
  const v = BY_ID.get(id.trim());
  return v ? toHit(v) : null;
}
