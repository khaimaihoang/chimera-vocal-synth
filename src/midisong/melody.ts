/**
 * A MIDI track → a sung melody: one note at a time (the top note of a chord), the lyrics'
 * syllables laid on the notes in order, and the phrases (split at rests) that the engine's
 * `planSong` plans one breath each. Times are in seconds, so a phrase is planned at 60 bpm with a
 * note's length in seconds as its beats.
 */
import type { SungNote, Syllable } from "../wasm/types.ts";
import type { SmfTrack } from "./smf.ts";

export interface MelodyNote {
  /** start and length (s), at the file's own tempo */
  t: number;
  dur: number;
  midi: number;
}

/** chord notes starting within this of each other are one chord (s) */
const CHORD = 0.03;
/** a gap longer than this between two notes is a rest: the phrase ends and the voice breathes (s) */
export const REST_GAP = 0.18;
/** A held-on note (`holdEnds`) ends this long (s) before the next note: a breath, and room for the
 * next word's first consonant, which starts 70-100 ms before its beat. At 120 ms the held vowel ran
 * straight into it (ta về: sound until 10 ms before the v; nắng ơi, 70 ms of silence) and a listener
 * heard the words linked; 250 leaves 150 ms or more of silence. */
export const SUSTAIN_GAP = 0.25;
/** notes shorter than this are dropped (grace notes, glitches) (s) */
const MIN_NOTE = 0.04;

/** The track's top line: one note at a time, each cut where the next begins. */
export function melodyOf(track: SmfTrack): MelodyNote[] {
  const src = [...track.notes].sort((a, b) => a.t - b.t || b.midi - a.midi);
  const out: MelodyNote[] = [];
  for (const n of src) {
    const last = out[out.length - 1];
    if (last && n.t - last.t < CHORD) {
      // a chord: keep its top note (sorted highest first within a start)
      if (n.midi > last.midi) last.midi = n.midi;
      continue;
    }
    if (last && last.t + last.dur > n.t) last.dur = n.t - last.t;
    out.push({ t: n.t, dur: n.dur, midi: n.midi });
  }
  return out.filter((n) => n.dur >= MIN_NOTE);
}

/**
 * The lyrics written in a track's lyric events (karaoke text events when it has none): a piece
 * ending in "-" joins the next into one word, "/" and "\" start a new line (karaoke), "@" lines
 * are karaoke headers.
 */
export function lyricsOf(track: SmfTrack): string {
  let ev = track.texts.filter((x) => x.kind === 0x05);
  if (!ev.length) ev = track.texts.filter((x) => x.kind === 0x01 && !x.text.startsWith("@"));
  if (!ev.length) return "";
  let s = "";
  let join = false;
  for (const e of ev) {
    let piece = e.text.replace(/\r\n?/g, "\n");
    let newline = false;
    if (/^[\\/]/.test(piece)) {
      newline = true;
      piece = piece.slice(1);
    }
    if (piece.trim() === "") {
      if (/\n/.test(e.text)) s = s.trimEnd() + "\n";
      continue;
    }
    if (newline && s) s = s.trimEnd() + "\n";
    piece = piece.trim();
    const hyph = piece.endsWith("-");
    if (hyph) piece = piece.slice(0, -1);
    if (s && !join && !/\n$/.test(s)) s += " ";
    s += piece;
    join = hyph;
    if (/[\n]$/.test(e.text)) s += "\n";
  }
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type ExtraNotes = "la" | "hold" | "repeat" | "silent";

export interface Assigned {
  /** index into the melody */
  note: number;
  /** the syllable sung (null: the note is left silent) */
  syl: Syllable | null;
  /** index of the lyric syllable, -1 for a filler "la" or a held vowel */
  from: number;
}

/**
 * Lay the syllables on the notes in order, skipping the notes in `skip`. Notes left over after
 * the lyrics run out: "la" sings la, "hold" holds the last vowel on (a melisma), "repeat" starts
 * the lyrics over, "silent" leaves them out. Returns the notes and how many syllables went unsung.
 */
export function assign(melody: MelodyNote[], syls: Syllable[], skip: ReadonlySet<number>, extra: ExtraNotes, la: Syllable | null): { notes: Assigned[]; unsung: number } {
  const out: Assigned[] = [];
  let k = 0;
  for (let i = 0; i < melody.length; i++) {
    if (skip.has(i)) continue;
    if (k < syls.length) {
      out.push({ note: i, syl: syls[k], from: k });
      k++;
      continue;
    }
    if (!syls.length && extra !== "la") {
      out.push({ note: i, syl: null, from: -1 });
      continue;
    }
    switch (extra) {
      case "la":
        out.push({ note: i, syl: la, from: -1 });
        break;
      case "hold":
        out.push({ note: i, syl: { text: "~", onset: [], nucleus: syls[syls.length - 1].nucleus, coda: [], melisma: true, wordEnd: true, phraseEnd: false }, from: -1 });
        break;
      case "repeat": {
        const j = (k - syls.length) % syls.length;
        out.push({ note: i, syl: syls[j], from: j });
        k++;
        break;
      }
      default:
        out.push({ note: i, syl: null, from: -1 });
    }
  }
  return { notes: out, unsung: Math.max(0, syls.length - Math.min(k, syls.length)) };
}

export interface SungPhrase {
  /** when its first note's beat falls (s) */
  t0: number;
  notes: SungNote[];
  /** the melody index of each note */
  index: number[];
}

/**
 * The sung notes cut into phrases at rests, at silent notes and at the lyric's line ends, each note lasting until the
 * next one in its phrase starts (the last keeps its own length). `shift`: semitones; `speed`:
 * tempo multiplier (2 = twice as fast).
 */
export function phrases(melody: MelodyNote[], notes: Assigned[], shift = 0, speed = 1): SungPhrase[] {
  const out: SungPhrase[] = [];
  let cur: SungPhrase | null = null;
  let lastStart = 0;
  let prevEnd = -Infinity;
  let parent: Syllable | null = null;
  let lineEnded = false;
  for (const a of notes) {
    const m = melody[a.note];
    const t = m.t / speed;
    const dur = m.dur / speed;
    if (!a.syl) {
      cur = null;
      continue;
    }
    if (!cur || t - prevEnd > REST_GAP || lineEnded) {
      // a lyric line that ends with no rest after it: take a short breath before the next note
      if (cur && lineEnded && t - prevEnd <= REST_GAP) {
        const last = cur.notes[cur.notes.length - 1];
        last.beats = Math.max(0.08, Math.min(last.beats, t - lastStart - 0.12));
      }
      cur = { t0: t, notes: [], index: [] };
      out.push(cur);
    } else {
      // legato within the phrase: the previous note lasts until this one
      cur.notes[cur.notes.length - 1].beats = t - lastStart;
    }
    lastStart = t;
    let syl: Syllable = { ...a.syl };
    if (!syl.melisma) parent = a.syl;
    // a held vowel can't start a phrase: sing its word's vowel afresh
    if (syl.melisma && cur.notes.length === 0) syl = parent ? { ...parent, onset: [], melisma: false } : { ...syl, melisma: false };
    cur.notes.push({ midi: m.midi + shift, beats: dur, syl });
    cur.index.push(a.note);
    prevEnd = t + dur;
    lineEnded = !!a.syl.phraseEnd && !a.syl.melisma;
  }
  for (const p of out) {
    // keep the lyric's own line ends inside a phrase (a breath there), and end the phrase
    p.notes.forEach((n, i) => (n.syl = { ...n.syl, phraseEnd: i === p.notes.length - 1 || n.syl.phraseEnd }));
  }
  return out;
}

/**
 * Each phrase's last note held `sustain` (s) longer, but ending a breath (`SUSTAIN_GAP`) before the
 * track's next note, and never shorter than written: many MIDI files write their melody staccato,
 * and sung as written its words were clipped. After any splitting of notes (Vietnamese's
 * người+hầu), so only the last syllable is held. `speed` as `phrases` took it.
 */
export function holdEnds(song: SungPhrase[], melody: MelodyNote[], speed: number, sustain: number): SungPhrase[] {
  if (!(sustain > 0)) return song;
  return song.map((p) => {
    const k = p.notes.length - 1;
    if (k < 0) return p;
    const start = p.t0 + p.notes.slice(0, k).reduce((s, n) => s + n.beats, 0);
    const next = melody[p.index[k] + 1];
    const room = next ? next.t / speed - start - SUSTAIN_GAP : Infinity;
    const n = p.notes[k];
    const beats = Math.max(n.beats, Math.min(n.beats + sustain, room));
    return { ...p, notes: [...p.notes.slice(0, k), { ...n, beats }] };
  });
}

const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
export const noteName = (midi: number): string => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

/** Octave shift (in octaves) that puts the melody's middle nearest this voice's comfortable middle. */
export function suggestOctave(melody: MelodyNote[], center: number): number {
  if (!melody.length) return 0;
  const sorted = melody.map((n) => n.midi).sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  return Math.round((center - mid) / 12);
}
