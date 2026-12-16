/**
 * A SoundFont 2 reader: presets, instruments and samples, and the zones a key and velocity sound
 * (generators summed preset over instrument as the spec says). Modulators are not read: the
 * default ones are approximated by the player (velocity, volume, expression, pan, pitch bend).
 */

export interface Sf2Sample {
  name: string;
  /** offsets into the bank's sample data (frames) */
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  rate: number;
  root: number;
  /** pitch correction (cents) */
  correction: number;
}

type Gens = Map<number, number>;

interface Zone {
  gens: Gens;
  /** instrument index (preset zone) or sample index (instrument zone) */
  target: number;
}

interface Instrument {
  name: string;
  global: Gens;
  zones: Zone[];
}

interface Preset {
  name: string;
  program: number;
  bank: number;
  global: Gens;
  zones: Zone[];
}

/** One sample to play for a note, with its generators resolved. */
export interface Region {
  sample: number;
  /** sample-data offsets after the address generators (frames) */
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  /** 0: none, 1: loop, 3: loop until release then play on */
  loopMode: number;
  root: number;
  /** total tuning in cents (coarse, fine, sample correction) */
  tune: number;
  /** cents per key (100 normally) */
  scaleTuning: number;
  /** centibels of attenuation */
  attenuation: number;
  /** -500..500 */
  pan: number;
  /** volume envelope in seconds; sustain in centibels below peak */
  delay: number;
  attack: number;
  hold: number;
  decay: number;
  sustain: number;
  release: number;
  /** low-pass cutoff (Hz) and resonance (cB) */
  filterHz: number;
  filterQ: number;
  /** the modulation envelope (s; sustain as a fraction 0..1 of its peak) and how far it moves the cutoff (cents) */
  modDelay: number;
  modAttack: number;
  modHold: number;
  modDecay: number;
  modSustain: number;
  modRelease: number;
  modToFilter: number;
  exclusiveClass: number;
}

const G = {
  startOffset: 0, endOffset: 1, loopStartOffset: 2, loopEndOffset: 3, startCoarse: 4, filterFc: 8, filterQ: 9, modEnvToFilterFc: 11, endCoarse: 12,
  delayMod: 25, attackMod: 26, holdMod: 27, decayMod: 28, sustainMod: 29, releaseMod: 30, keynumToModHold: 31, keynumToModDecay: 32,
  pan: 17, delayVol: 33, attackVol: 34, holdVol: 35, decayVol: 36, sustainVol: 37, releaseVol: 38, keynumToHold: 39, keynumToDecay: 40,
  instrument: 41, keyRange: 43, velRange: 44, loopStartCoarse: 45, keynum: 46, velocity: 47, attenuation: 48, loopEndCoarse: 50,
  coarseTune: 51, fineTune: 52, sampleId: 53, sampleModes: 54, scaleTuning: 56, exclusiveClass: 57, rootKey: 58,
} as const;

/** generators that are not added preset-over-instrument (ranges, links, addresses, sample settings) */
const NOT_ADDITIVE = new Set<number>([0, 1, 2, 3, 4, 12, 41, 43, 44, 45, 46, 47, 50, 53, 54, 57, 58]);

const DEFAULTS: Record<number, number> = {
  [G.filterFc]: 13500, [G.delayMod]: -12000, [G.attackMod]: -12000, [G.holdMod]: -12000, [G.decayMod]: -12000, [G.releaseMod]: -12000, [G.delayVol]: -12000, [G.attackVol]: -12000, [G.holdVol]: -12000, [G.decayVol]: -12000, [G.releaseVol]: -12000,
  [G.scaleTuning]: 100, [G.keynum]: -1, [G.velocity]: -1, [G.rootKey]: -1,
};

export class SoundFont {
  readonly samples: Sf2Sample[] = [];
  private readonly presets: Preset[] = [];
  private readonly instruments: Instrument[] = [];
  /** the sample data as 16-bit PCM */
  readonly data: Int16Array;

  /**
   * `buf`: a .sf2 file. With `samples`, `buf` may hold only the preset tables (the pdta list) and
   * the sample data comes from `samples` instead (see splitSoundFont).
   */
  constructor(buf: ArrayBuffer, samples?: Int16Array) {
    const v = new DataView(buf);
    const id = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (id(0) !== "RIFF" || id(8) !== "sfbk") throw new Error("not a SoundFont 2 file");
    let smpl: [number, number] | null = null;
    const pdta: Record<string, [number, number]> = {};
    const walk = (from: number, to: number, list: string) => {
      for (let o = from; o + 8 <= to; ) {
        const cid = id(o);
        const len = v.getUint32(o + 4, true);
        if (cid === "LIST") walk(o + 12, o + 8 + len, id(o + 8));
        else if (cid === "smpl" && list === "sdta") smpl = [o + 8, len];
        else if (list === "pdta") pdta[cid] = [o + 8, len];
        o += 8 + len + (len & 1);
      }
    };
    walk(12, buf.byteLength, "");
    if (samples) this.data = samples;
    else {
      if (!smpl) throw new Error("SoundFont has no sample data");
      const [so, sl] = smpl as [number, number];
      this.data = so % 2 === 0 ? new Int16Array(buf, so, sl >> 1) : new Int16Array(buf.slice(so, so + sl));
    }
    const name = (o: number, n: number) => {
      let s = "";
      for (let i = 0; i < n; i++) {
        const c = v.getUint8(o + i);
        if (!c) break;
        s += String.fromCharCode(c);
      }
      return s;
    };
    const recs = (key: string, size: number) => {
      const r = pdta[key];
      if (!r) throw new Error(`SoundFont is missing its ${key} chunk`);
      return { at: r[0], n: Math.floor(r[1] / size) };
    };
    const shdr = recs("shdr", 46);
    for (let i = 0; i < shdr.n - 1; i++) {
      const o = shdr.at + i * 46;
      this.samples.push({
        name: name(o, 20),
        start: v.getUint32(o + 20, true), end: v.getUint32(o + 24, true),
        loopStart: v.getUint32(o + 28, true), loopEnd: v.getUint32(o + 32, true),
        rate: v.getUint32(o + 36, true) || 44100, root: v.getUint8(o + 40), correction: v.getInt8(o + 41),
      });
    }
    const gensOf = (key: string) => {
      const g = recs(key, 4);
      const out: [number, number, number][] = []; // oper, signed amount, raw u16
      for (let i = 0; i < g.n; i++) {
        const o = g.at + i * 4;
        out.push([v.getUint16(o, true), v.getInt16(o + 2, true), v.getUint16(o + 2, true)]);
      }
      return out;
    };
    const bagsOf = (key: string) => {
      const b = recs(key, 4);
      const out: number[] = [];
      for (let i = 0; i < b.n; i++) out.push(v.getUint16(b.at + i * 4, true));
      return out;
    };
    const zonesOf = (bags: number[], gens: [number, number, number][], from: number, to: number, link: number) => {
      let global: Gens = new Map();
      const zones: Zone[] = [];
      for (let b = from; b < to; b++) {
        const g: Gens = new Map();
        let target = -1;
        for (let k = bags[b]; k < bags[b + 1]; k++) {
          const [op, amt, raw] = gens[k];
          if (op === link) target = raw;
          else if (op === G.keyRange || op === G.velRange) g.set(op, raw);
          else g.set(op, amt);
        }
        if (target < 0) {
          if (b === from) global = g;
        } else zones.push({ gens: g, target });
      }
      return { global, zones };
    };
    const ibag = bagsOf("ibag"), igen = gensOf("igen");
    const inst = recs("inst", 22);
    for (let i = 0; i < inst.n - 1; i++) {
      const o = inst.at + i * 22;
      const z = zonesOf(ibag, igen, v.getUint16(o + 20, true), v.getUint16(o + 42, true), G.sampleId);
      this.instruments.push({ name: name(o, 20), ...z });
    }
    const pbag = bagsOf("pbag"), pgen = gensOf("pgen");
    const phdr = recs("phdr", 38);
    for (let i = 0; i < phdr.n - 1; i++) {
      const o = phdr.at + i * 38;
      const z = zonesOf(pbag, pgen, v.getUint16(o + 24, true), v.getUint16(o + 38 + 24, true), G.instrument);
      this.presets.push({ name: name(o, 20), program: v.getUint16(o + 20, true), bank: v.getUint16(o + 22, true), ...z });
    }
  }

  /** The preset for a bank and program, falling back to bank 0 (or the drum kit 0 on bank 128). */
  preset(bank: number, program: number): Preset | undefined {
    return (
      this.presets.find((p) => p.bank === bank && p.program === program) ??
      (bank === 128 ? this.presets.find((p) => p.bank === 128 && p.program === 0) : this.presets.find((p) => p.bank === 0 && p.program === program)) ??
      this.presets.find((p) => p.bank === (bank === 128 ? 128 : 0))
    );
  }

  presetName(bank: number, program: number): string {
    return this.preset(bank, program)?.name ?? "";
  }

  /** What a key at a velocity sounds on this preset. */
  regions(preset: Preset, key: number, vel: number): Region[] {
    const out: Region[] = [];
    const inRange = (g: Gens, k: number, v: number) => {
      const kr = g.get(G.keyRange), vr = g.get(G.velRange);
      if (kr !== undefined && (k < (kr & 255) || k > kr >> 8)) return false;
      if (vr !== undefined && (v < (vr & 255) || v > vr >> 8)) return false;
      return true;
    };
    for (const pz of preset.zones) {
      if (!inRange(pz.gens, key, vel) || !inRange(preset.global, key, vel)) continue;
      const ins = this.instruments[pz.target];
      if (!ins) continue;
      for (const iz of ins.zones) {
        if (!inRange(iz.gens, key, vel) || !inRange(ins.global, key, vel)) continue;
        const s = this.samples[iz.target];
        if (!s) continue;
        const ig = (op: number) => iz.gens.get(op) ?? ins.global.get(op) ?? DEFAULTS[op] ?? 0;
        const pg = (op: number) => (NOT_ADDITIVE.has(op) ? 0 : (pz.gens.get(op) ?? preset.global.get(op) ?? 0));
        const g = (op: number) => ig(op) + pg(op);
        const tc = (x: number) => 2 ** (x / 1200);
        const rootGen = ig(G.rootKey);
        const k = ig(G.keynum) >= 0 ? ig(G.keynum) : key;
        out.push({
          sample: iz.target,
          start: s.start + ig(G.startOffset) + 32768 * ig(G.startCoarse),
          end: s.end + ig(G.endOffset) + 32768 * ig(G.endCoarse),
          loopStart: s.loopStart + ig(G.loopStartOffset) + 32768 * ig(G.loopStartCoarse),
          loopEnd: s.loopEnd + ig(G.loopEndOffset) + 32768 * ig(G.loopEndCoarse),
          loopMode: ig(G.sampleModes) & 3,
          root: rootGen >= 0 ? rootGen : s.root,
          tune: g(G.coarseTune) * 100 + g(G.fineTune) + s.correction,
          scaleTuning: g(G.scaleTuning),
          attenuation: Math.max(0, g(G.attenuation)),
          pan: Math.max(-500, Math.min(500, g(G.pan))),
          delay: tc(g(G.delayVol)),
          attack: tc(g(G.attackVol)),
          hold: tc(g(G.holdVol) + (60 - k) * g(G.keynumToHold)),
          decay: tc(g(G.decayVol) + (60 - k) * g(G.keynumToDecay)),
          sustain: Math.max(0, Math.min(1440, g(G.sustainVol))),
          release: tc(g(G.releaseVol)),
          filterHz: 8.176 * tc(Math.max(1500, Math.min(13500, g(G.filterFc)))),
          filterQ: g(G.filterQ),
          modDelay: tc(g(G.delayMod)),
          modAttack: tc(g(G.attackMod)),
          modHold: tc(g(G.holdMod) + (60 - k) * g(G.keynumToModHold)),
          modDecay: tc(g(G.decayMod) + (60 - k) * g(G.keynumToModDecay)),
          modSustain: 1 - Math.max(0, Math.min(1000, g(G.sustainMod))) / 1000,
          modRelease: tc(g(G.releaseMod)),
          modToFilter: g(G.modEnvToFilterFc),
          exclusiveClass: ig(G.exclusiveClass),
        });
      }
    }
    return out;
  }
}

/**
 * A .sf2 file cut in two, for hosts that serve only common file types: its sample data as a mono
 * 16-bit WAV (the samples back to back, exactly as in the file) and its preset tables as a small
 * RIFF of the pdta list alone. `new SoundFont(tables, wavSamples(wav))` reads them back.
 */
export function splitSoundFont(sf2: Uint8Array): { wav: Uint8Array; tables: Uint8Array } {
  const v = new DataView(sf2.buffer, sf2.byteOffset, sf2.byteLength);
  const id = (o: number) => String.fromCharCode(sf2[o], sf2[o + 1], sf2[o + 2], sf2[o + 3]);
  let smpl: Uint8Array | null = null;
  let pdta: Uint8Array | null = null;
  const walk = (from: number, to: number, list: string) => {
    for (let o = from; o + 8 <= to; ) {
      const cid = id(o);
      const len = v.getUint32(o + 4, true);
      if (cid === "LIST") {
        if (id(o + 8) === "pdta") pdta = sf2.subarray(o, o + 8 + len);
        else walk(o + 12, o + 8 + len, id(o + 8));
      } else if (cid === "smpl" && list === "sdta") smpl = sf2.subarray(o + 8, o + 8 + len);
      o += 8 + len + (len & 1);
    }
  };
  walk(12, sf2.length, "");
  if (!smpl || !pdta) throw new Error("not a SoundFont 2 file with samples and presets");
  const s = smpl as Uint8Array;
  const p = pdta as Uint8Array;
  const wav = new Uint8Array(44 + s.length);
  const w = new DataView(wav.buffer);
  const str = (o: number, t: string) => [...t].forEach((c, i) => (wav[o + i] = c.charCodeAt(0)));
  str(0, "RIFF");
  w.setUint32(4, 36 + s.length, true);
  str(8, "WAVE");
  str(12, "fmt ");
  w.setUint32(16, 16, true);
  w.setUint16(20, 1, true);
  w.setUint16(22, 1, true);
  w.setUint32(24, 44100, true);
  w.setUint32(28, 88200, true);
  w.setUint16(32, 2, true);
  w.setUint16(34, 16, true);
  str(36, "data");
  w.setUint32(40, s.length, true);
  wav.set(s, 44);
  const tables = new Uint8Array(12 + p.length);
  tables.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0);
  new DataView(tables.buffer).setUint32(4, 4 + p.length, true);
  tables.set([..."sfbk"].map((c) => c.charCodeAt(0)), 8);
  tables.set(p, 12);
  return { wav, tables };
}

/** The 16-bit samples of a PCM WAV file's data chunk. */
export function wavSamples(buf: ArrayBuffer): Int16Array {
  const v = new DataView(buf);
  const id = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (id(0) !== "RIFF" || id(8) !== "WAVE") throw new Error("not a WAV file");
  for (let o = 12; o + 8 <= buf.byteLength; ) {
    const len = v.getUint32(o + 4, true);
    if (id(o) === "data") return o % 2 === 0 ? new Int16Array(buf, o + 8, len >> 1) : new Int16Array(buf.slice(o + 8, o + 8 + len));
    o += 8 + len + (len & 1);
  }
  throw new Error("WAV file has no data");
}
