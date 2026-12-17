/**
 * Vietnamese lyrics → sung syllables, in the page (no engine change): chữ quốc ngữ spells its
 * sounds closely, so each written syllable is read by rule into IPA segments the engine already
 * has, and its tone mark becomes pitch bends inside the note.
 *
 * Northern (Hà Nội) speech: d gi r → z, s x → s, ch tr → tɕ, and the rhymes Hà Nội moves (Kirby
 * 2011, "Vietnamese (Hanoi Vietnamese)", JIPA 41(3)): anh ach ênh êch glide to i before the closure
 * ([ăjŋ̟] [ə̆jk̟]), inh ich open to [ɪ], and ong ông ung (oc ôc uc) round into their final
 * ([ăwŋ͡m] [ə̆wŋ͡m] [ʊŋ͡m]: the engine has no lip closure at the same time as the velar one, so
 * the rounding glide carries it). What the engine has no sound for is approximated: the
 * implosives ɓ ɗ as b d, the centring diphthongs iê uô ươ as the nearest nucleus it can glide
 * (ie, ʊɔ) or their first vowel (ư). An off-glide (ai ao âu ui…) joins its vowel as one of the
 * engine's falling diphthongs where it has one, and stays a glide j w after the vowel where not.
 *
 * Sung like Mandarin, whose rhymes are built the same way: the rhyme's end (an off-glide, a final
 * nasal or stop) is one short closing movement at the end of the note, not a consonant held on its
 * own. Held as the engine's default coda, lòng and nắng sang as [lɔ]+[ŋ], two sounds, which a
 * listener heard as not Vietnamese. Wants a native speaker's ear, as every front end does.
 */
import type { Bend, Segment, SungNote, Syllable } from "../wasm/types.ts";
import type { SungPhrase } from "./melody.ts";

/** The six tones: ngang (none), huyền, sắc, hỏi, ngã, nặng. */
export type Tone = "ngang" | "huyen" | "sac" | "hoi" | "nga" | "nang";

const TONE_MARKS: Record<string, Tone> = { "̀": "huyen", "́": "sac", "̉": "hoi", "̃": "nga", "̣": "nang" };

/** The tone's pitch bends at full strength (semitones; a sung note keeps its written pitch). */
function bends(tone: Tone, strength: number): Bend[] {
  const s = (st: number) => st * strength;
  switch (tone) {
    case "huyen":
      return [{ at: "end", len: 0.6, max: 0.35, st: s(-1.5) }];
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
      return [{ at: "end", len: 0.4, max: 0.2, st: s(-2) }];
    default:
      return [];
  }
}

/** Mandarin's sung rhyme timing (crates/chimera/src/phonetics/mandarin.rs), which fits Vietnamese's
 * rhymes too: the ending's closing movement (s), the share of the vowel nasalised before a final
 * nasal, and the share of the time between vowels the consonants may take. */
const CLOSING = 0.2;
const NASAL_LEAD = 0.6;
const ONSET_SHARE = 0.55;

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
  ["tr", [{ ipa: "tɕ", aspirated: false }]],
  ["ch", [{ ipa: "tɕ", aspirated: false }]],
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
  // Hà Nội's anh ach ênh êch glide to i before the closure ([ăjŋ̟] [ăjk̟] [ə̆jŋ̟] [ə̆jk̟]); inh ich
  // open to [ɪ] (and keep their front closure: the engine's ŋ pulls a front vowel back, as 英 ying)
  if ((codaSpelling === "nh" || codaSpelling === "ch") && (nucleus === "a" || nucleus === "e")) {
    nucleus = nucleus === "a" ? "aɪ" : "eɪ";
    coda = [{ ipa: codaSpelling === "nh" ? "ŋ" : "k" }];
  } else if ((codaSpelling === "nh" || codaSpelling === "ch") && nucleus === "i") nucleus = "ɪ";
  // and its ong ông ung, oc ôc uc round into the velar ([ăwŋ͡m] [ə̆wŋ͡m] [ʊŋ͡m]); not oo (xoong, boong)
  if ((codaSpelling === "ng" || codaSpelling === "c") && rest.length === 1) {
    const rounded: Record<string, string> = { "ɔ": "aʊ̠", o: "əʊ̠", u: "ʊ" };
    if (rounded[nucleus]) nucleus = rounded[nucleus];
  }
  // an off-glide joins its vowel where the engine has that falling diphthong
  const glide = coda[0]?.ipa;
  if (glide === "j" || glide === "w") {
    const d = DIPHTHONGS[nucleus + glide];
    if (d) {
      nucleus = d;
      coda = [];
    }
  }
  return { onset, nucleus, coda };
}

/** Vowel + off-glide → the engine's falling diphthong (or a triphthong it holds on its middle). */
const DIPHTHONGS: Record<string, string> = {
  aj: "aɪ", // ai
  ɐj: "aɪ", // ay
  aw: "aʊ", // ao
  ɐw: "aʊ", // au
  ɔj: "ɔɪ", // oi
  oj: "oi", // ôi
  əw: "əʊ", // âu
  ew: "eu̝", // êu
  iw: "iu̝", // iu
  uj: "u̝i", // ui
  // (iêu stays ie + w: the engine's iəʊ holds its middle, and yêu sang as yơu)
};

/** Sung lengths (s) of the consonants that end a rhyme: short, the vowel moving into them. */
const CODA_DUR: Record<string, number> = { "ŋ": 0.08, "ɲ": 0.07, n: 0.07, m: 0.07, p: 0.06, "t̪": 0.06, k: 0.06, c: 0.06, j: 0.08, w: 0.08, "ʔ": 0.05 };

/** Onset lengths where the engine's defaults blur Vietnamese (as Mandarin found: n heard as y). */
const ONSET_DUR: Record<string, number> = { n: 0.09, m: 0.09, "ŋ": 0.09, "ɲ": 0.09, f: 0.13, "tɕ": 0.08 };

/** How long after the onset the voice starts (s): a burst, an aspiration, a fricative's release. */
function voiceLag(onset: Segment[]): number | undefined {
  const c = onset.filter((s) => s.ipa !== "w").pop();
  if (!c) return undefined;
  if (c.aspirated) return c.vot ?? 0.06;
  switch (c.ipa) {
    case "p":
    case "t̪":
    case "k":
      return 0.015;
    case "tɕ":
      return 0.018;
    case "f":
    case "x":
      return 0.027;
    case "s":
      return 0.034;
    default:
      return undefined;
  }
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
 * another note; `+` between words shares one note between them (người+hầu: two syllables, one
 * note, split evenly when sung: see `joinedOf`, `vietnamesePhrase`); a line end or , . ! ? ; :
 * ends a phrase. `toneStrength` scales the tone bends
 * (0: none, 1: full). Syllables that don't read as Vietnamese are skipped and returned in `skipped`.
 */
export function vietnameseSyllables(text: string, toneStrength = 0.6): { syllables: Syllable[]; skipped: string[] } {
  const out: Syllable[] = [];
  const skipped: string[] = [];
  const tokens = text.match(/[\p{L}̀-ͯ]+|[-~+]+|[,.!?;:\n]/gu) ?? [];
  let join = false;
  for (const tok of tokens) {
    const last = out[out.length - 1];
    if (/^\++$/.test(tok)) {
      join = !!last && !last.melisma;
      continue;
    }
    if (/^[,.!?;:\n]$/.test(tok)) {
      if (last) last.phraseEnd = true;
      continue;
    }
    if (/^[-~]+$/.test(tok)) {
      join = false;
      // the held vowel is the note's last syllable's (người+hầu - holds hầu's)
      const base = last && (joinedOf(last).at(-1) ?? last);
      if (base) out.push({ ...base, text: "~", onset: [], coda: base.coda, melisma: true, phraseEnd: false, pitch: undefined, voiceLag: undefined });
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
    const joinThis = join;
    join = false;
    // a syllable written with no initial starts with a soft glottal catch (anh, ơi, uống)
    const onset = r.onset.length ? r.onset : [{ ipa: "ʔ" }];
    const lag = voiceLag(onset);
    const syl: Syllable = {
      text: tok,
      onset: onset.map((c) => (ONSET_DUR[c.ipa] ? { ...c, dur: ONSET_DUR[c.ipa] } : c)),
      nucleus: { ipa: r.nucleus, stress: 1 },
      coda: coda.map((c) => ({ ...c, dur: CODA_DUR[c.ipa] ?? 0.06 })),
      wordEnd: true,
      phraseEnd: false,
      ...(pitch.length ? { pitch } : {}),
      closing: CLOSING,
      onsetShare: ONSET_SHARE,
      ...(coda.length && "mnŋɲ".includes(coda[0].ipa) ? { nasalLead: NASAL_LEAD } : {}),
      ...(lag ? { voiceLag: lag } : {}),
    };
    if (joinThis && last) {
      // sung on the note before, after its own syllables: the note shows them all
      out[out.length - 1] = { ...last, text: `${last.text}+${tok}`, [JOINED_KEY]: [...joinedOf(last), syl] } as Syllable;
    } else out.push(syl);
  }
  return { syllables: out, skipped };
}

/** The syllables `+` put on a note after its own (người+hầu: hầu) ride on the note's syllable in
 * this field, which its copies keep (`phrases` spreads them); `splitJoined` takes it off before
 * the engine sees the syllable. */
const JOINED_KEY = "__joined";

/** The syllables sung on a note after its own, if `+` joined any (none: []). */
export function joinedOf(s: Syllable): Syllable[] {
  return (s as unknown as Record<string, Syllable[] | undefined>)[JOINED_KEY] ?? [];
}

/** A falling diphthong's first vowel (the engine's planner.rs `expand`). */
const HELD: Record<string, string> = { "aɪ": "a", "aʊ": "a", "ɔɪ": "ɔ", oi: "o", "əʊ": "ə", "eu̝": "e", "iu̝": "i", "u̝i": "u̝", "aʊ̠": "a", "əʊ̠": "ə", "eɪ": "e", ie: "i", "ʊɔ": "u̝" };

/** A ngã note at least this long (s) is sung broken: its glottal break as a catch in the note. */
const BREAK_MIN = 0.3;
/** Share of the note before ngã's break (the catch comes at about a third). */
const BREAK_AT = 0.4;

/**
 * Ngã is a broken tone: in Hà Nội the voice catches in the glottis about a third of the way in, then
 * rises ("A laryngographic and laryngoscopic study of Northern Vietnamese tones", Phonetica 2010). A pitch bend alone sang
 * it as a dip; here a long enough ngã note is cut in two at the break, the second half starting with
 * a soft glottal catch [ʔ] on the same vowel and carrying the rise. Shorter notes keep the bends.
 */
export function breakNga(p: SungPhrase): SungPhrase {
  const notes: SungNote[] = [];
  const index: number[] = [];
  p.notes.forEach((n, i) => {
    const s = n.syl;
    const nga = !s.melisma && s.text !== "~" && splitTone(s.text).tone === "nga";
    if (!nga || n.beats < BREAK_MIN) {
      notes.push(n);
      index.push(p.index[i]);
      return;
    }
    const [dip, rise] = s.pitch ?? [];
    // the first half holds the vowel itself: a diphthong (mãi, ngõ) glides off only once, at the end
    const first: Syllable = {
      ...s,
      nucleus: { ...s.nucleus, ipa: HELD[s.nucleus.ipa] ?? s.nucleus.ipa },
      coda: [],
      wordEnd: false,
      phraseEnd: false,
      pitch: dip ? [{ ...dip, at: "end", len: 0.5, max: 0.1 }] : [],
    };
    const second: Syllable = { ...s, text: "", onset: [{ ipa: "ʔ", dur: 0.04 }], pitch: rise ? [rise] : [], voiceLag: undefined };
    notes.push({ ...n, beats: n.beats * BREAK_AT, syl: first }, { ...n, beats: n.beats * (1 - BREAK_AT), syl: second });
    index.push(p.index[i], p.index[i]);
  });
  return { ...p, notes, index };
}

/**
 * The notes `+` shares between syllables split into one note each, evenly (người+hầu on a crotchet:
 * two quavers), at the note's pitch. The note's tone bends go with each syllable; the phrase's
 * line end, with the last.
 */
export function splitJoined(p: SungPhrase): SungPhrase {
  const notes: SungNote[] = [];
  const index: number[] = [];
  p.notes.forEach((n, i) => {
    const more = n.syl.melisma ? [] : joinedOf(n.syl);
    const { [JOINED_KEY]: _, ...own } = n.syl as Syllable & { [JOINED_KEY]?: unknown };
    if (!more.length) {
      notes.push({ ...n, syl: own as Syllable });
      index.push(p.index[i]);
      return;
    }
    const parts: Syllable[] = [{ ...(own as Syllable), text: (own as Syllable).text.split("+")[0] }, ...more];
    const beats = n.beats / parts.length;
    parts.forEach((syl, k) => {
      const last = k === parts.length - 1;
      notes.push({ ...n, beats, syl: { ...syl, phraseEnd: last ? !!n.syl.phraseEnd : false } });
      index.push(p.index[i]);
    });
  });
  return { ...p, notes, index };
}

/** A Vietnamese phrase as sung: joined syllables split onto their notes, long ngã notes broken. */
export function vietnamesePhrase(p: SungPhrase): SungPhrase {
  return breakNga(splitJoined(p));
}
