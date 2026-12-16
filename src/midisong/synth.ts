/**
 * The backing band: the MIDI file's other tracks played as written (programs, bank selects,
 * volume, expression, pan, sustain pedal, pitch bend) through a SoundFont on Web Audio. Works on
 * an AudioContext (played as it goes) and on an OfflineAudioContext (the WAV mix).
 */
import type { Smf } from "./smf.ts";
import type { Region, SoundFont } from "./sf2.ts";

export interface PlayNote {
  /** start and release (s), sustain pedal included */
  t: number;
  end: number;
  midi: number;
  velocity: number;
  channel: number;
  track: number;
  bank: number;
  program: number;
  /** channel volume × expression (0..1, as the default modulators: squared) */
  gain: number;
  /** -1..1 */
  pan: number;
  /** pitch bend in cents: the value at the start, then changes up to the release */
  bends: [number, number][];
}

interface Chan {
  program: number;
  bank: number;
  vol: number;
  expr: number;
  pan: number;
  bend: number;
  range: number;
  rpn: number;
}

/** Every note of the given tracks with its channel's state at the time, in start order. */
export function performance(smf: Smf, tracks: ReadonlySet<number>): PlayNote[] {
  type Ev = { t: number; order: number; track: number; f: () => void };
  const ch: Chan[] = Array.from({ length: 16 }, (_, i) => ({ program: 0, bank: i === 9 ? 128 : 0, vol: 100, expr: 127, pan: 64, bend: 0, range: 2, rpn: -1 }));
  const pedal: [number, number][][] = Array.from({ length: 16 }, () => []); // [down, up] intervals
  const down: number[] = Array(16).fill(-1);
  const bends: [number, number][][] = Array.from({ length: 16 }, () => []);
  const out: PlayNote[] = [];
  const evs: Ev[] = [];
  smf.tracks.forEach((tr, ti) => {
    for (const e of tr.events) {
      evs.push({
        t: e.t, order: 0, track: ti, f: () => {
          const c = ch[e.channel];
          if (e.kind === "program") c.program = e.a;
          else if (e.kind === "bend") {
            c.bend = e.a;
            bends[e.channel].push([e.t, (e.a / 8192) * c.range * 100]);
          } else if (e.a === 0) c.bank = e.channel === 9 ? 128 : e.b;
          else if (e.a === 7) c.vol = e.b;
          else if (e.a === 11) c.expr = e.b;
          else if (e.a === 10) c.pan = e.b;
          else if (e.a === 101) c.rpn = (c.rpn & 127) | (e.b << 7);
          else if (e.a === 100) c.rpn = (c.rpn & (127 << 7)) | e.b;
          else if (e.a === 6 && c.rpn === 0) c.range = e.b;
          else if (e.a === 121) Object.assign(c, { vol: 100, expr: 127, pan: 64, bend: 0 });
          else if (e.a === 64) {
            if (e.b >= 64 && down[e.channel] < 0) down[e.channel] = e.t;
            else if (e.b < 64 && down[e.channel] >= 0) {
              pedal[e.channel].push([down[e.channel], e.t]);
              down[e.channel] = -1;
            }
          }
        },
      });
    }
    if (!tracks.has(ti)) return;
    for (const n of tr.notes) {
      evs.push({
        t: n.t, order: 1, track: ti, f: () => {
          const c = ch[n.channel];
          out.push({
            t: n.t, end: n.t + n.dur, midi: n.midi, velocity: n.velocity, channel: n.channel, track: ti,
            bank: n.channel === 9 ? 128 : c.bank, program: c.program,
            gain: (c.vol / 127) ** 2 * (c.expr / 127) ** 2, pan: (c.pan - 64) / 64,
            bends: [[n.t, (c.bend / 8192) * c.range * 100]],
          });
        },
      });
    }
  });
  evs.sort((a, b) => a.t - b.t || a.order - b.order);
  for (const e of evs) e.f();
  const last = Math.max(0, ...out.map((n) => n.end));
  for (let c = 0; c < 16; c++) if (down[c] >= 0) pedal[c].push([down[c], last + 1]);
  for (const n of out) {
    const p = pedal[n.channel].find(([a, b]) => n.end >= a && n.end < b);
    if (p) n.end = p[1];
    for (const b of bends[n.channel]) if (b[0] > n.t && b[0] <= n.end) n.bends.push(b);
  }
  return out;
}

export interface SynthOptions {
  /** semitones for every channel but drums */
  shift: number;
  /** tempo multiplier */
  speed: number;
}

/** attenuation as EMU hardware and most players apply it (the spec's value is too strong) */
const ATTEN = 0.4;

interface Live {
  src: AudioBufferSourceNode;
  gain: GainNode;
  stopAt: number;
  channel: number;
  cls: number;
}

export class SoundFontPlayer {
  private readonly buffers = new Map<string, AudioBuffer>();
  private live: Live[] = [];
  constructor(readonly sf: SoundFont) {}

  private buffer(r: Region): AudioBuffer {
    const key = `${r.start}:${r.end}`;
    let b = this.buffers.get(key);
    if (!b) {
      const s = this.sf.samples[r.sample];
      const from = Math.max(0, Math.min(r.start, this.sf.data.length - 1));
      const to = Math.max(from + 1, Math.min(r.end, this.sf.data.length));
      b = new AudioBuffer({ length: to - from, sampleRate: Math.max(3000, Math.min(192000, s.rate)), numberOfChannels: 1 });
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = this.sf.data[from + i] / 32768;
      this.buffers.set(key, b);
    }
    return b;
  }

  /** Schedule one note at `when` (context time); its MIDI times are taken relative to `zero`. */
  play(ctx: BaseAudioContext, dest: AudioNode, n: PlayNote, zero: number, o: SynthOptions): void {
    const preset = this.sf.preset(n.bank, n.program);
    if (!preset) return;
    const drums = n.bank === 128;
    const key = drums ? n.midi : Math.max(0, Math.min(127, n.midi + o.shift));
    const t0 = zero + n.t / o.speed;
    const tEnd = zero + Math.max(n.t + 0.01, n.end) / o.speed;
    const velGain = (n.velocity / 127) ** 2;
    for (const r of this.sf.regions(preset, key, n.velocity)) {
      const s = this.sf.samples[r.sample];
      const buf = this.buffer(r);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 2 ** (((key - r.root) * r.scaleTuning + r.tune) / 1200);
      const looped = (r.loopMode === 1 || r.loopMode === 3) && r.loopEnd > r.loopStart + 8;
      if (looped) {
        src.loop = true;
        src.loopStart = (r.loopStart - r.start) / s.rate;
        src.loopEnd = (r.loopEnd - r.start) / s.rate;
      }
      for (const [bt, cents] of n.bends) src.detune.setValueAtTime(cents, Math.max(t0, zero + bt / o.speed));
      let node: AudioNode = src;
      const cut = (cents: number) => Math.max(20, Math.min(20000, r.filterHz * 2 ** (cents / 1200)));
      if (r.filterHz < 16000 || (r.modToFilter !== 0 && cut(Math.min(0, r.modToFilter)) < 16000)) {
        const f = ctx.createBiquadFilter();
        f.type = "lowpass";
        f.Q.value = r.filterQ / 10;
        const fq = f.frequency;
        if (r.modToFilter) {
          // the modulation envelope sweeps the cutoff: delay, attack to its peak, hold, decay to sustain
          const m0 = t0 + r.modDelay;
          const m1 = m0 + Math.max(0.001, r.modAttack);
          const mh = m1 + r.modHold;
          fq.setValueAtTime(cut(0), t0);
          fq.setValueAtTime(cut(0), m0);
          fq.exponentialRampToValueAtTime(cut(r.modToFilter), m1);
          fq.setValueAtTime(cut(r.modToFilter), mh);
          fq.setTargetAtTime(cut(r.modToFilter * r.modSustain), mh, Math.max(0.001, r.modDecay / 5));
        } else fq.value = r.filterHz;
        node.connect(f);
        node = f;
      }
      const g = ctx.createGain();
      const peak = 10 ** ((-ATTEN * r.attenuation) / 200) * velGain * n.gain;
      const sus = peak * 10 ** ((-ATTEN * r.sustain) / 200);
      const a0 = t0 + r.delay;
      const a1 = a0 + Math.max(0.001, r.attack);
      const h1 = a1 + r.hold;
      const tc = Math.max(0.001, r.decay / 5);
      const envAt = (t: number) => (t <= a0 ? 0 : t < a1 ? (peak * (t - a0)) / (a1 - a0) : t < h1 ? peak : sus + (peak - sus) * Math.exp(-(t - h1) / tc));
      g.gain.setValueAtTime(0, t0);
      g.gain.setValueAtTime(0, a0);
      if (tEnd > a1) {
        g.gain.linearRampToValueAtTime(peak, a1);
        if (tEnd > h1) {
          g.gain.setValueAtTime(peak, h1);
          g.gain.setTargetAtTime(sus, h1, tc);
        }
      }
      const rel = Math.min(6, Math.max(0.01, r.release));
      g.gain.setValueAtTime(envAt(tEnd), tEnd);
      g.gain.setTargetAtTime(0, tEnd, rel / 5);
      node.connect(g);
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.max(-1, Math.min(1, r.pan / 500 + n.pan));
      g.connect(pan).connect(dest);
      // one-shots end with their sample, loops after their release
      const natural = looped ? Infinity : t0 + buf.duration / src.playbackRate.value + 0.05;
      const stopAt = Math.min(natural, tEnd + rel * 1.2);
      if (r.exclusiveClass) {
        for (const l of this.live) if (l.channel === n.channel && l.cls === r.exclusiveClass && l.stopAt > t0) l.gain.gain.setTargetAtTime(0, t0, 0.008);
      }
      src.start(t0);
      src.stop(stopAt);
      const live: Live = { src, gain: g, stopAt, channel: n.channel, cls: r.exclusiveClass };
      this.live.push(live);
      src.onended = () => {
        const i = this.live.indexOf(live);
        if (i >= 0) this.live.splice(i, 1);
        pan.disconnect();
      };
    }
  }

  /** Silence everything scheduled. */
  stopAll(ctx: BaseAudioContext): void {
    for (const l of this.live) {
      try {
        l.gain.gain.cancelScheduledValues(ctx.currentTime);
        l.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.01);
        l.src.stop(ctx.currentTime + 0.06);
      } catch {
        // already stopped
      }
    }
    this.live = [];
  }
}

/** GM program names, for the track list when no SoundFont is loaded yet. */
export const GM = [
  "Acoustic Grand Piano", "Bright Acoustic Piano", "Electric Grand Piano", "Honky-tonk Piano", "Electric Piano 1", "Electric Piano 2", "Harpsichord", "Clavinet",
  "Celesta", "Glockenspiel", "Music Box", "Vibraphone", "Marimba", "Xylophone", "Tubular Bells", "Dulcimer",
  "Drawbar Organ", "Percussive Organ", "Rock Organ", "Church Organ", "Reed Organ", "Accordion", "Harmonica", "Tango Accordion",
  "Nylon Guitar", "Steel Guitar", "Jazz Guitar", "Clean Guitar", "Muted Guitar", "Overdriven Guitar", "Distortion Guitar", "Guitar Harmonics",
  "Acoustic Bass", "Fingered Bass", "Picked Bass", "Fretless Bass", "Slap Bass 1", "Slap Bass 2", "Synth Bass 1", "Synth Bass 2",
  "Violin", "Viola", "Cello", "Contrabass", "Tremolo Strings", "Pizzicato Strings", "Orchestral Harp", "Timpani",
  "String Ensemble 1", "String Ensemble 2", "Synth Strings 1", "Synth Strings 2", "Choir Aahs", "Voice Oohs", "Synth Voice", "Orchestra Hit",
  "Trumpet", "Trombone", "Tuba", "Muted Trumpet", "French Horn", "Brass Section", "Synth Brass 1", "Synth Brass 2",
  "Soprano Sax", "Alto Sax", "Tenor Sax", "Baritone Sax", "Oboe", "English Horn", "Bassoon", "Clarinet",
  "Piccolo", "Flute", "Recorder", "Pan Flute", "Blown Bottle", "Shakuhachi", "Whistle", "Ocarina",
  "Square Lead", "Saw Lead", "Calliope Lead", "Chiff Lead", "Charang Lead", "Voice Lead", "Fifths Lead", "Bass + Lead",
  "New Age Pad", "Warm Pad", "Polysynth Pad", "Choir Pad", "Bowed Pad", "Metallic Pad", "Halo Pad", "Sweep Pad",
  "Rain", "Soundtrack", "Crystal", "Atmosphere", "Brightness", "Goblins", "Echoes", "Sci-fi",
  "Sitar", "Banjo", "Shamisen", "Koto", "Kalimba", "Bagpipe", "Fiddle", "Shanai",
  "Tinkle Bell", "Agogo", "Steel Drums", "Woodblock", "Taiko Drum", "Melodic Tom", "Synth Drum", "Reverse Cymbal",
  "Guitar Fret Noise", "Breath Noise", "Seashore", "Bird Tweet", "Telephone Ring", "Helicopter", "Applause", "Gunshot",
];
