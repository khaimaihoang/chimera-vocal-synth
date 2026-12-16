/**
 * The sung part, rendered offline: every phrase planned by the engine (`planSong`, as
 * `chimera render notes` does) and scheduled on one voice shortly before it's due, then the voice
 * rendered block by block, yielding now and then so a page stays responsive.
 */
import type { BodyMix } from "../wasm/types.ts";
import type { Chimera } from "./chimera.ts";
import type { SungPhrase } from "./melody.ts";

export interface VoiceOptions {
  body: BodyMix;
  /** vibrato depth on held notes (cents) */
  vibrato: number;
  /** source settings (engine units): tension 0..1, breathiness 0..1, brightness, drift */
  tension: number;
  breathiness: number;
  drift: number;
  /** lung pressure (cmH2O-ish, the CLI sings at 9) */
  pressure: number;
}

/** how far ahead of the song's first beat the audio starts: consonants sing before their beat (s) */
export const PRE_ROLL = 0.6;
/** a phrase is scheduled this long before its first beat (s) */
const AHEAD = 2.5;

const midiToHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

export async function renderVocal(
  engine: Chimera,
  song: SungPhrase[],
  o: VoiceOptions,
  sampleRate: number,
  onProgress?: (done: number) => void,
  cancelled?: () => boolean,
  /** called after each rendered stretch `audio[from, to)` (for playing while it renders) */
  onChunk?: (audio: Float32Array, from: number, to: number) => void,
): Promise<{ audio: Float32Array; peak: number }> {
  const plans = song.map((p) => engine.planSong(p.notes, { body: o.body, bpm: 60, t0: p.t0 + PRE_ROLL, vibrato: o.vibrato }));
  const end = Math.max(PRE_ROLL, ...plans.map((p) => p.end)) + 0.6;
  const frames = Math.ceil(end * sampleRate);
  const audio = new Float32Array(frames);
  const v = engine.voice(sampleRate);
  try {
    v.setBody(o.body);
    const first = song[0]?.notes[0];
    v.setSource({ f0: first ? midiToHz(first.midi) : 120, voiced: true, pressure: o.pressure, tension: o.tension, breathiness: o.breathiness, drift: o.drift });
    let next = 0;
    const chunk = Math.round(sampleRate * 0.25);
    let lastYield = Date.now();
    for (let i = 0; i < frames; i += chunk) {
      const now = i / sampleRate;
      while (next < plans.length && song[next].t0 + PRE_ROLL - AHEAD <= now) v.schedule(plans[next++].gestures);
      v.renderInto(audio, i, Math.min(frames, i + chunk));
      onChunk?.(audio, i, Math.min(frames, i + chunk));
      if (Date.now() - lastYield > 40) {
        onProgress?.(Math.min(1, (i + chunk) / frames));
        await new Promise((r) => setTimeout(r, 0));
        lastYield = Date.now();
        if (cancelled?.()) throw new Error("cancelled");
      }
    }
  } finally {
    v.free();
  }
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    const a = Math.abs(audio[i]);
    if (a > peak) peak = a;
    if (!Number.isFinite(audio[i])) audio[i] = 0;
  }
  onProgress?.(1);
  return { audio, peak };
}

/** 16-bit PCM WAV of interleaved channels. */
export function wav(channels: Float32Array[], sampleRate: number): Uint8Array {
  const n = channels[0].length;
  const ch = channels.length;
  const buf = new ArrayBuffer(44 + n * ch * 2);
  const d = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  d.setUint32(4, 36 + n * ch * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, ch, true);
  d.setUint32(24, sampleRate, true);
  d.setUint32(28, sampleRate * ch * 2, true);
  d.setUint16(32, ch * 2, true);
  d.setUint16(34, 16, true);
  str(36, "data");
  d.setUint32(40, n * ch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      d.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  return new Uint8Array(buf);
}

let crcTable: Uint32Array | null = null;

function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A .zip holding one file, stored uncompressed (for hosts that download no .wav). */
export function zip(name: string, data: Uint8Array): Uint8Array {
  const fname = new TextEncoder().encode(name);
  const crc = crc32(data);
  const out = new Uint8Array(30 + fname.length + data.length + 46 + fname.length + 22);
  const d = new DataView(out.buffer);
  const head = (o: number, central: boolean) => {
    d.setUint32(o, central ? 0x02014b50 : 0x04034b50, true);
    let p = o + 4;
    if (central) d.setUint16(p, 20, true), (p += 2); // made by
    d.setUint16(p, 20, true); // version needed
    d.setUint16(p + 2, 0x0800, true); // UTF-8 name
    d.setUint16(p + 4, 0, true); // stored
    d.setUint16(p + 6, 0, true); // time
    d.setUint16(p + 8, 0x21, true); // date: 1980-01-01
    d.setUint32(p + 10, crc, true);
    d.setUint32(p + 14, data.length, true);
    d.setUint32(p + 18, data.length, true);
    d.setUint16(p + 22, fname.length, true);
    p += 26; // extra length 0 (and, central: comment, disk, attributes, offset 0)
    if (central) p += 14; // comment length, disk, attributes and local header offset: all 0
    out.set(fname, p);
    return p + fname.length;
  };
  let o = head(0, false);
  out.set(data, o);
  const cd = o + data.length;
  o = head(cd, true);
  d.setUint32(o, 0x06054b50, true);
  d.setUint16(o + 8, 1, true);
  d.setUint16(o + 10, 1, true);
  d.setUint32(o + 12, o - cd, true);
  d.setUint32(o + 16, cd, true);
  return out;
}
