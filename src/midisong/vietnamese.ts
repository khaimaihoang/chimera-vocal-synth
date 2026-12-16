/**
 * Vietnamese lyrics → sung syllables, in the page (no engine change): chữ quốc ngữ spells its
 * sounds closely, so each written syllable is read by rule into IPA segments the engine already
 * has, and its tone mark becomes pitch bends inside the note.
 *
 * Northern (Hà Nội) speech: d gi r → z, s x → s, ch tr → c. What the engine has no sound for is
 * approximated: the implosives ɓ ɗ as b d, the centring diphthongs iê uô ươ as the nearest
 * nucleus it can glide (ie, ʊɔ) or their first vowel (ư), the off-glides of ai ao ui… as the
 * glides j w after the vowel. Wants a native speaker's ear, as every front end does.
 */
import type { Bend, Segment, Syllable } from "../wasm/types.ts";

/** The six tones: ngang (none), huyền, sắc, hỏi, ngã, nặng. */
export type Tone = "ngang" | "huyen" | "sac" | "hoi" | "nga" | "nang";

const TONE_MARKS: Record<string, Tone> = { "̀": "huyen", "́": "sac", "̉": "hoi", "̃": "nga", "̣": "nang" };

/** The tone's pitch bends at full strength (semitones; a sung note keeps its written pitch). */
function bends(tone: Tone, strength: number): Bend[] {
  const s = (st: number) => st * strength;
  switch (tone) {
    case "huyen":
      return [{ at: "end", len: 0.6, max: 0.35, st: s(-2) }];
    case "sac":
      return [{ at: "end", len: 0.5, max: 0.3, st: s(2.5) }];
    case "hoi":
      return [{ at: "middle", len: 0.5, max: 0.3, st: s(-3) }];
    case "nga":
      return [
        { at: "middle", len: 0.3, max: 0.15, st: s(-1.5) },
        { at: "end", len: 0.4, max: 0.25, st: s(3) },
      ];
    case "nang":
      return [{ at: "end", len: 0.4, max: 0.2, st: s(-3) }];
    default:
      return [];
  }
}

const VOWELS = "aăâeêioôơuưy";
const isVowel = (c: string | undefined) => !!c && VOWELS.includes(c);

/** Onsets, longest spelling first. */
const ONSETS: [string, Segment[]][] = [
  ["ngh", [{ ipa: "ŋ" }]],
  ["ng", [{ ipa: "ŋ" }]],
  ["nh", [{ ipa: "ɲ" }]],
  ["gh", [{ ipa: "ɣ" }]],
  ["kh", [{ ipa: "x" }]],
  ["ph", [{ ipa: "f" }]],
  ["th", [{ ipa: "t̪", aspirated: true, vot: 0.06 }]],
  ["tr", [{ ipa: "c", aspirated: false }]],
  ["ch", [{ ipa: "c", aspirated: false }]],
  ["qu", [{ ipa: "k", aspirated: false }, { ipa: "w" }]],
  ["b", [{ ipa: "b" }]],
  ["c", [{ ipa: "k", aspirated: false }]],
  ["k", [{ ipa: "k", aspirated: false }]],
  ["q", [{ ipa: "k", aspirated: false }]],
  ["d", [{ ipa: "z" }]],
  ["đ", [{ ipa: "d" }]],
  ["g", [{ ipa: "ɣ" }]],
  ["h", [{ ipa: "h" }]],
  ["l", [{ ipa: "l" }]],
  ["m", [{ ipa: "m" }]],
  ["n", [{ ipa: "n" }]],
  ["p", [{ ipa: "p", aspirated: false }]],
  ["r", [{ ipa: "z" }]],
  ["s", [{ ipa: "s" }]],
  ["t", [{ ipa: "t̪", aspirated: false }]],
  ["v", [{ ipa: "v" }]],
  ["x", [{ ipa: "s" }]],
];

/** Codas, longest spelling first: consonants, and the vowel letters that write an off-glide. */
const CODAS: [string, string][] = [
  ["ng", "ŋ"],
  ["nh", "ɲ"],
  ["ch", "c"],
  ["c", "k"],
  ["m", "m"],
  ["n", "n"],
  ["p", "p"],
  ["t", "t̪"],
  ["i", "j"],
  ["y", "j"],
  ["o", "w"],
  ["u", "w"],
];

/** Nuclei, longest spelling first. */
const NUCLEI: [string, string][] = [
  ["iê", "ie"],
  ["yê", "ie"],
  ["ia", "ie"],
  ["ya", "ie"],
  ["uô", "ʊɔ"],
  ["ua", "ʊɔ"],
  ["ươ", "ɨ"],
  ["ưa", "ɨ"],
  ["oo", "ɔ"],
  ["a", "a"],
  ["ă", "ɐ"],
  ["â", "ə"],
  ["e", "ɛ"],
  ["ê", "e"],
  ["i", "i"],
  ["y", "i"],
  ["o", "ɔ"],
  ["ô", "o"],
  ["ơ", "ɤ"],
  ["u", "u"],
  ["ư", "ɨ"],
];

/** One written syllable (lower case, tone mark removed) → onset, nucleus, coda; null if it isn't one. */
export function readSyllable(word: string): { onset: Segment[]; nucleus: string; coda: Segment[] } | null {
  let rest = word;
  let onset: Segment[] = [];
  if (rest.startsWith("gi")) {
    // gi + vowel: z + that vowel (gia, giờ, giếng); gì, gìn: z + i
    onset = [{ ipa: "z" }];
    rest = isVowel(rest[2]) ? rest.slice(2) : "i" + rest.slice(2);
  } else {
    for (const [sp, segs] of ONSETS) {
      if (rest.startsWith(sp) && isVowel(rest[sp.length])) {
        onset = segs.map((s) => ({ ...s }));
        rest = rest.slice(sp.length);
        break;
      }
    }
  }
  if (!rest || !isVowel(rest[0])) return null;
  // the medial: o before a ă e, u before y ê â ơ (hoa, hoè, thuý, tuần, huơ); qu has written its own
  const quOnset = onset.length === 2;
  if (!quOnset) {
    if (rest[0] === "o" && rest.length > 1 && "aăe".includes(rest[1])) {
      onset.push({ ipa: "w" });
      rest = rest.slice(1);
    } else if (rest[0] === "u" && rest.length > 1 && "yêâơ".includes(rest[1])) {
      onset.push({ ipa: "w" });
      rest = rest.slice(1);
    }
  }
  // the coda: a consonant, or an off-glide vowel letter after the nucleus's own letters
  let coda: Segment[] = [];
  let codaSpelling = "";
  for (const [sp, ipa] of CODAS) {
    if (!rest.endsWith(sp)) continue;
    const before = rest.slice(0, rest.length - sp.length);
    if (!before || !isVowel(before[before.length - 1])) continue;
    coda = [{ ipa }];
    codaSpelling = sp;
    rest = before;
    break;
  }
  let nucleus: string | null = null;
  for (const [sp, ipa] of NUCLEI) {
    if (rest === sp) {
      nucleus = ipa;
      break;
    }
  }
  if (!nucleus) return null;
  // a before an off-glide u y is the short ă (au, ay), â's before them too (âu, ây)
  if (nucleus === "a" && (codaSpelling === "u" || codaSpelling === "y")) nucleus = "ɐ";
  return { onset, nucleus, coda };
}

/** Lower case, the tone mark taken off, the vowel's own marks kept. */
function splitTone(word: string): { bare: string; tone: Tone } {
  let tone: Tone = "ngang";
  let bare = "";
  for (const ch of word.normalize("NFD")) {
    const t = TONE_MARKS[ch];
    if (t) tone = t;
    else bare += ch;
  }
  return { bare: bare.normalize("NFC").toLowerCase(), tone };
}

/**
 * Vietnamese lyrics → one syllable a sung note. `-` or `~` alone holds the vowel before over
 * another note; a line end or , . ! ? ; : ends a phrase. `toneStrength` scales the tone bends
 * (0: none, 1: full). Syllables that don't read as Vietnamese are skipped and returned in `skipped`.
 */
export function vietnameseSyllables(text: string, toneStrength = 0.6): { syllables: Syllable[]; skipped: string[] } {
  const out: Syllable[] = [];
  const skipped: string[] = [];
  const tokens = text.match(/[\p{L}̀-ͯ]+|[-~]+|[,.!?;:\n]/gu) ?? [];
  for (const tok of tokens) {
    const last = out[out.length - 1];
    if (/^[,.!?;:\n]$/.test(tok)) {
      if (last) last.phraseEnd = true;
      continue;
    }
    if (/^[-~]+$/.test(tok)) {
      if (last) out.push({ ...last, text: "~", onset: [], coda: last.coda, melisma: true, phraseEnd: false, pitch: undefined });
      continue;
    }
    const { bare, tone } = splitTone(tok);
    const r = readSyllable(bare);
    if (!r) {
      skipped.push(tok);
      continue;
    }
    const coda = [...r.coda];
    // nặng without a closing consonant ends in a glottal catch
    if (tone === "nang" && !coda.some((c) => "ptkc".includes(c.ipa[0]))) coda.push({ ipa: "ʔ" });
    const pitch = toneStrength > 0 ? bends(tone, toneStrength) : [];
    out.push({
      text: tok,
      onset: r.onset,
      nucleus: { ipa: r.nucleus, stress: 1 },
      coda,
      wordEnd: true,
      phraseEnd: false,
      ...(pitch.length ? { pitch } : {}),
    });
  }
  return { syllables: out, skipped };
}
