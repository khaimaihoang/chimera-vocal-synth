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
