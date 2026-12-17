/**
 * The MIDI song page (midi.html): reading a multi-track MIDI file, fitting its lyrics to the sung
 * track, the band's notes for the other tracks, and the voice actually singing.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { WASM_PATH } from "./harness.ts";
import { parseSmf, writeSmf } from "../src/midisong/smf.ts";
import { demoMidi } from "../src/midisong/demo.ts";
import { assign, holdEnds, lyricsOf, melodyOf, phrases, SUSTAIN_GAP } from "../src/midisong/melody.ts";
import { bandNotes as band } from "../src/midisong/synth.ts";
import { Chimera } from "../src/midisong/chimera.ts";
import { renderVocal, zip } from "../src/midisong/render.ts";
import { SoundFont, splitSoundFont, wavSamples } from "../src/midisong/sf2.ts";
import { breakNga, vietnamesePhrase, vietnameseSyllables } from "../src/midisong/vietnamese.ts";

const engine = await Chimera.load(new Uint8Array(readFileSync(WASM_PATH)));
engine.loadDictionary(gunzipSync(readFileSync(new URL("../public/data/cmudict.txt.gz", import.meta.url))).toString());

describe("MIDI song page", () => {
  test("a written file reads back with its notes, tempo and lyrics", () => {
    const smf = parseSmf(writeSmf([[60, 1], [62, 1], [64, 2]], 120, ["do", "re", "mi"]));
    const notes = smf.tracks.flatMap((t) => t.notes);
    expect(notes.map((n) => n.midi)).toEqual([60, 62, 64]);
    expect(notes.map((n) => +n.t.toFixed(3))).toEqual([0, 0.5, 1]);
    expect(lyricsOf(smf.tracks.find((t) => t.notes.length)!)).toBe("do re mi");
  });

  test("the demo's sung track gets one syllable a note and breathes at each lyric line", () => {
    const smf = parseSmf(demoMidi());
    expect(smf.tracks.map((t) => t.name)).toEqual(["Tempo", "Melody (sing me)", "Piano", "Bass", "Drums"]);
    const sung = smf.tracks[1];
    const syls = engine.syllables(lyricsOf(sung), "en");
    const mel = melodyOf(sung);
    expect(syls.length).toBe(mel.length);
    const a = assign(mel, syls, new Set(), "la", null);
    expect(a.unsung).toBe(0);
    const song = phrases(mel, a.notes, -12, 1);
    expect(song.map((p) => p.notes.length)).toEqual([7, 7, 7, 7, 7, 7]);
    // a breath: each line's last note ends before the next line starts
    for (let i = 1; i < song.length; i++) {
      const p = song[i - 1];
      const end = p.t0 + p.notes.reduce((s, n) => s + n.beats, 0);
      expect(end).toBeLessThan(song[i].t0);
    }
  });

  test("the other tracks play as their own instruments, drums on the percussion bank", () => {
    const notes = band(parseSmf(demoMidi()), new Set([2, 3, 4]));
    const kinds = new Set(notes.map((n) => `${n.bank}:${n.program}`));
    expect(kinds).toEqual(new Set(["0:0", "0:33", "128:0"]));
    expect(notes.every((n) => n.end > n.t && n.gain > 0)).toBe(true);
  });

  test("the voice sings a phrase: sound, no NaN, silence in the rest", async () => {
    const smf = parseSmf(writeSmf([[57, 1], [59, 1], [60, 2]], 60, ["hel", "lo", "there"]));
    const track = smf.tracks.find((t) => t.notes.length)!;
    const mel = melodyOf(track);
    const song = phrases(mel, assign(mel, engine.syllables(lyricsOf(track), "en"), new Set(), "la", null).notes);
    const body = { female: 0, child: 0 };
    const r = await renderVocal(engine, song, { body, vibrato: 30, tension: 0.55, breathiness: 0.1, drift: 0.3, pressure: 9 }, 16000);
    expect(r.peak).toBeGreaterThan(0.05);
    expect(r.audio.every((x) => Number.isFinite(x))).toBe(true);
  });

  test("Vietnamese lyrics read into IPA syllables, tone marks as pitch bends", () => {
    const { syllables, skipped } = vietnameseSyllables("Người yêu ơi, chiếc giường nó khoẻ quá. Gì thuý vẫy", 1);
    expect(skipped).toEqual([]);
    const read = syllables.map((s) => [s.onset.map((x) => x.ipa).join(""), s.nucleus.ipa, s.coda.map((x) => x.ipa).join("")].join("."));
    expect(read).toEqual(["ŋ.ɨ.j", "ʔ.ie.w", "ʔ.ɤ.j", "tɕ.ie.k", "z.ɨ.ŋ", "n.ɔ.", "xw.ɛ.", "kw.a.", "z.i.", "t̪w.i.", "v.ə.j"]);
    expect(syllables[2].phraseEnd).toBe(true);
    expect(syllables[7].phraseEnd).toBe(true);
    // ngang has no bend; huyền falls, sắc rises, hỏi dips, ngã dips then rises
    expect(syllables[1].pitch).toBeUndefined();
    expect(syllables[0].pitch?.[0].st).toBeLessThan(0);
    expect(syllables[3].pitch?.[0].st).toBeGreaterThan(0);
    expect(syllables[6].pitch?.[0].at).toBe("middle");
    expect(syllables[10].pitch?.map((b) => b.at)).toEqual(["middle", "end"]);
    // nặng with no closing stop ends in a glottal catch
    expect(vietnameseSyllables("mạ").syllables[0].coda.map((x) => x.ipa)).toEqual(["ʔ"]);
  });

  test("Vietnamese rhymes sing as one closing movement, as Mandarin's do (lòng was lɔ + a held ŋ)", () => {
    const { syllables } = vietnameseSyllables("nắng lòng chàng đông anh sách hai cau");
    const read = syllables.map((s) => [s.onset.map((x) => x.ipa).join(""), s.nucleus.ipa, s.coda.map((x) => x.ipa).join("")].join("."));
    expect(read).toEqual(["n.ɐ.ŋ", "l.aʊ̠.ŋ", "tɕ.a.ŋ", "d.əʊ̠.ŋ", "ʔ.aɪ.ŋ", "s.aɪ.k", "h.aɪ.", "k.aʊ."]);
    for (const s of syllables) {
      expect(s.closing).toBe(0.2);
      expect(s.onsetShare).toBe(0.55);
      for (const c of s.coda) expect(c.dur).toBeLessThanOrEqual(0.08);
    }
    // the vowel before a final nasal is nasalised, before a stop it isn't
    expect(syllables[1].nasalLead).toBe(0.6);
    expect(syllables[5].nasalLead).toBeUndefined();
    // Hà Nội's other rhymes: ung ôc round into the final, inh opens to ɪ, oo (xoong) stays [ɔ]
    const more = vietnameseSyllables("cũng bốc tình xoong").syllables.map((s) => s.nucleus.ipa + s.coda.map((x) => x.ipa).join(""));
    expect(more).toEqual(["ʊŋ", "əʊ̠k", "ɪɲ", "ɔŋ"]);
  });

  test("Ngân holds a staccato phrase's last note longer, up to a breath before the next note", () => {
    // three staccato notes: a, b (a rest after it), then c 1 s after b
    const mel = [
      { t: 0, dur: 0.2, midi: 60 },
      { t: 0.3, dur: 0.2, midi: 62 },
      { t: 1.3, dur: 0.2, midi: 64 },
    ];
    const { syllables } = vietnameseSyllables("a ba ca");
    const song = phrases(mel, assign(mel, syllables, new Set(), "la", null).notes);
    expect(song.length).toBe(2);
    const last = (s: typeof song) => s.map((p) => +p.notes[p.notes.length - 1].beats.toFixed(3));
    expect(last(song)).toEqual([0.2, 0.2]);
    expect(last(holdEnds(song, mel, 1, 0.4))).toEqual([0.6, 0.6]);
    // capped a breath before the next note; the track's last note has nothing after it
    expect(last(holdEnds(song, mel, 1, 5))).toEqual([+(1.0 - SUSTAIN_GAP).toFixed(3), 5.2]);
    // at double speed the room halves
    const fast = phrases(mel, assign(mel, syllables, new Set(), "la", null).notes, 0, 2);
    expect(last(holdEnds(fast, mel, 2, 5))[0]).toBeCloseTo(0.5 - SUSTAIN_GAP);
    // never shorter than written, and off by default
    expect(last(holdEnds(song, mel, 1, 0))).toEqual([0.2, 0.2]);
  });

  test("a note held by Ngân stops before the next word: silence between them, not a slur", async () => {
    // "ta" staccato, "về" a second later: held as long as Ngân allows, at 120 ms the vowel ran into the v
    const mel = [
      { t: 0.5, dur: 0.2, midi: 60 },
      { t: 2.0, dur: 0.6, midi: 62 },
    ];
    const { syllables } = vietnameseSyllables("ta về");
    const song = holdEnds(phrases(mel, assign(mel, syllables, new Set(), "la", null).notes).map(vietnamesePhrase), mel, 1, 5);
    const r = await renderVocal(engine, song, { body: { female: 0, child: 0 }, vibrato: 30, tension: 0.55, breathiness: 0.1, drift: 0.3, pressure: 9 }, 16000);
    const rms: number[] = [];
    for (let i = 0; i + 160 <= r.audio.length; i += 160) rms.push(Math.sqrt(r.audio.subarray(i, i + 160).reduce((s, x) => s + x * x, 0) / 160));
    const peak = Math.max(...rms);
    // 10 ms frames from the held note's middle to the next beat (render time = song time + 0.6 s pre-roll)
    const quiet = rms.slice(Math.round((0.6 + 1.2) * 100), Math.round((0.6 + 2.0) * 100)).filter((x) => x < peak * 10 ** (-35 / 20)).length;
    expect(quiet).toBeGreaterThanOrEqual(12);
  });

  test("người+hầu shares one note: two syllables, the note split evenly, the line end on the last", () => {
    const { syllables } = vietnameseSyllables("Người+hầu ơi, cô+gái+ấy - đi.");
    expect(syllables.map((s) => s.text)).toEqual(["Người+hầu", "ơi", "cô+gái+ấy", "~", "đi"]);
    const notes = syllables.map((syl, i) => ({ midi: 60 + i, beats: 0.6, syl: { ...syl } }));
    const p = vietnamesePhrase({ t0: 0, notes, index: [0, 1, 2, 3, 4] });
    expect(p.notes.map((n) => `${n.syl.text}@${n.midi}`)).toEqual(["Người@60", "hầu@60", "ơi@61", "cô@62", "gái@62", "ấy@62", "~@63", "đi@64"]);
    expect(p.notes.map((n) => +n.beats.toFixed(2))).toEqual([0.3, 0.3, 0.6, 0.2, 0.2, 0.2, 0.6, 0.6]);
    expect(p.index).toEqual([0, 0, 1, 2, 2, 2, 3, 4]);
    expect(p.notes.map((n) => !!n.syl.phraseEnd)).toEqual([false, false, true, false, false, false, false, true]);
    // the - after a joined note holds its last syllable's vowel, and the engine gets no extra field
    expect(p.notes[6].syl.nucleus.ipa).toBe(p.notes[5].syl.nucleus.ipa);
    expect(p.notes.every((n) => !("__joined" in n.syl))).toBe(true);
  });

  test("a long ngã note is sung broken: a glottal catch on the same vowel, the rise after it", () => {
    const { syllables } = vietnameseSyllables("mãi nhé, ngã");
    const notes = syllables.map((syl, i) => ({ midi: 60, beats: [0.5, 0.5, 0.2][i], syl }));
    const p = breakNga({ t0: 0, notes, index: [3, 4, 5] });
    expect(p.notes.map((n) => n.syl.onset.map((x) => x.ipa).join("") + "." + n.syl.nucleus.ipa)).toEqual(["m.a", "ʔ.aɪ", "ɲ.ɛ", "ŋ.a"]);
    expect(p.index).toEqual([3, 3, 4, 5]);
    expect(p.notes[0].beats + p.notes[1].beats).toBeCloseTo(0.5);
    expect(p.notes[1].syl.pitch?.[0].st).toBeGreaterThan(0);
    // the short ngã keeps its bends; the phrase still ends where the lyric did
    expect(p.notes[3].syl.pitch?.length).toBe(2);
    expect(p.notes[2].syl.phraseEnd).toBe(true);
  });

  test("the voice sings Vietnamese with its tone bends: sound, no NaN", async () => {
    const { syllables } = vietnameseSyllables("Một con vịt xòe ra hai cái cánh");
    const notes = syllables.map((syl, i) => ({ midi: [57, 57, 59, 60, 60, 59, 57, 55][i], beats: 0.4, syl }));
    const r = await renderVocal(engine, [{ t0: 0, notes, index: notes.map((_, i) => i) }], { body: { female: 1, child: 0 }, vibrato: 30, tension: 0.55, breathiness: 0.1, drift: 0.3, pressure: 9 }, 16000);
    expect(r.peak).toBeGreaterThan(0.05);
    expect(r.audio.every((x) => Number.isFinite(x))).toBe(true);
  });

  test("the WAV export's zip (claude.ai pages download no .wav) holds the file with its CRC", () => {
    const z = zip("é.wav", new TextEncoder().encode("hello"));
    const d = new DataView(z.buffer);
    expect(d.getUint32(0, true)).toBe(0x04034b50);
    expect(d.getUint32(14, true)).toBe(0x3610a686);
    const end = z.length - 22;
    expect(d.getUint32(end, true)).toBe(0x06054b50);
    const cd = d.getUint32(end + 16, true);
    expect(d.getUint32(cd, true)).toBe(0x02014b50);
    expect(d.getUint32(end + 12, true)).toBe(end - cd);
  });

  test("a SoundFont split into WAV samples and preset tables reads back the same", () => {
    // a minimal SoundFont: one preset, one instrument, one 4-frame sample
    const sf2 = tinySoundFont();
    const whole = new SoundFont(sf2.slice().buffer);
    const { wav, tables } = splitSoundFont(sf2);
    const split = new SoundFont(tables.slice().buffer, wavSamples(wav.slice().buffer));
    expect([...split.data]).toEqual([...whole.data]);
    expect(split.presetName(0, 0)).toBe(whole.presetName(0, 0));
    const p = split.preset(0, 0)!;
    expect(JSON.stringify(split.regions(p, 60, 100))).toBe(JSON.stringify(whole.regions(whole.preset(0, 0)!, 60, 100)));
  });
});

function tinySoundFont(): Uint8Array {
  const parts: number[] = [];
  const u8 = (n: number) => parts.push(n & 255);
  const u16 = (n: number) => (u8(n), u8(n >> 8));
  const u32 = (n: number) => (u16(n), u16(n >>> 16));
  const str = (s: string, n = s.length) => {
    for (let i = 0; i < n; i++) u8(i < s.length ? s.charCodeAt(i) : 0);
  };
  const chunk = (id: string, body: () => void) => {
    str(id);
    const at = parts.length;
    u32(0);
    body();
    const len = parts.length - at - 4;
    if (len & 1) u8(0);
    [0, 1, 2, 3].forEach((i) => (parts[at + i] = (len >>> (8 * i)) & 255));
  };
  const list = (id: string, body: () => void) => chunk("LIST", () => (str(id), body()));
  chunk("RIFF", () => {
    str("sfbk");
    list("INFO", () => chunk("ifil", () => (u16(2), u16(1))));
    list("sdta", () => chunk("smpl", () => [0, 1000, -1000, 0, ...Array(46).fill(0)].forEach(u16)));
    list("pdta", () => {
      chunk("phdr", () => {
        str("Tiny", 20), u16(0), u16(0), u16(0), u32(0), u32(0), u32(0);
        str("EOP", 20), u16(0), u16(0), u16(1), u32(0), u32(0), u32(0);
      });
      chunk("pbag", () => (u16(0), u16(0), u16(1), u16(0)));
      chunk("pmod", () => str("", 10));
      chunk("pgen", () => (u16(41), u16(0), u16(0), u16(0)));
      chunk("inst", () => (str("Tone", 20), u16(0), str("EOI", 20), u16(1)));
      chunk("ibag", () => (u16(0), u16(0), u16(1), u16(0)));
      chunk("imod", () => str("", 10));
      chunk("igen", () => (u16(54), u16(1), u16(53), u16(0), u16(0), u16(0)));
      chunk("shdr", () => {
        str("Saw", 20), u32(0), u32(4), u32(0), u32(4), u32(44100), u8(60), u8(0), u16(0), u16(1);
        str("EOS", 20), u32(0), u32(0), u32(0), u32(0), u32(0), u8(0), u8(0), u16(0), u16(0);
      });
    });
  });
  return new Uint8Array(parts);
}
