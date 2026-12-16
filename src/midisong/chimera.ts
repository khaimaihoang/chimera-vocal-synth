/**
 * The CHIMERA engine for the MIDI song page, with no bundler magic: one wasm instance serves both
 * the JSON interface (G2P, planning; crates/chimera-wasm/src/api.rs) and an offline voice
 * (engine_new / engine_schedule / engine_render), the same calls the AudioWorklet makes.
 */
import { writeGestures } from "../wasm/wire.ts";
import type { BodyMix, Gesture, Lang, Plan, SungNote, Syllable, VoiceSource } from "../wasm/types.ts";

type Fn = (...a: number[]) => number;
type Exports = { memory: WebAssembly.Memory } & Record<string, Fn>;

const enc = new TextEncoder();
const dec = new TextDecoder();

export class Chimera {
  private constructor(private readonly x: Exports) {}

  static async load(bytes: BufferSource): Promise<Chimera> {
    const mod = await WebAssembly.compile(bytes);
    const inst = await WebAssembly.instantiate(mod, {});
    return new Chimera(inst.exports as unknown as Exports);
  }

  call<T>(fn: string, args: Record<string, unknown> = {}): T {
    const e = this.x;
    const bytes = enc.encode(JSON.stringify({ fn, ...args }));
    const p = e.chimera_alloc(bytes.length);
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
    const status = e.chimera_call(p, bytes.length);
    e.chimera_free(p, bytes.length);
    const v = JSON.parse(dec.decode(new Uint8Array(e.memory.buffer, e.chimera_result_ptr(), e.chimera_result_len())));
    if (status !== 0) throw new Error(`engine ${fn}: ${v.error}`);
    return v as T;
  }

  /** The CMU dictionary text ("word\tPHONES" lines) for English lyrics. */
  loadDictionary(text: string): void {
    this.call("g2pLoad", { text });
  }
  loadMandarin(text: string): void {
    this.call("zhLoad", { text });
  }
  syllables(text: string, lang: Lang): Syllable[] {
    return this.call("lyricsToSyllables", { text, lang });
  }
  planSong(notes: SungNote[], options: { body: BodyMix; bpm: number; t0: number; vibrato: number }): Plan {
    return this.call("planSong", { notes, options });
  }
  defaultSource(): VoiceSource {
    return this.call<{ defaultSource: VoiceSource }>("catalog").defaultSource;
  }

  /** A fresh voice on this instance (free it with `free()`). */
  voice(sampleRate: number): Voice {
    return new Voice(this.x, sampleRate);
  }
}

const SOURCE_KEYS = ["f0", "glide", "pressure", "breathiness", "tension", "fry", "roughness", "vibratoDepth", "vibratoRate", "drift", "voiced", "brightness"];
const MAX_SCHEDULE = 4000;

export class Voice {
  private h: number;
  constructor(private readonly x: Exports, readonly fs: number) {
    this.h = x.engine_new(fs);
  }
  get clock(): number {
    return this.x.engine_clock(this.h);
  }
  setBody(b: BodyMix): void {
    this.x.engine_set_body(this.h, b.female, b.child);
  }
  /** Source values by name (crates/chimera-wasm engine_set_source order); others unchanged. */
  setSource(values: Partial<Record<string, number | boolean>>): void {
    const v = new Float64Array(this.x.memory.buffer, this.x.engine_values(this.h), 32).fill(NaN);
    for (const [k, val] of Object.entries(values)) {
      const i = SOURCE_KEYS.indexOf(k);
      if (i >= 0 && val !== undefined) v[i] = typeof val === "boolean" ? (val ? 1 : 0) : val;
    }
    this.x.engine_set_source(this.h);
  }
  /** Gestures whose times are on the voice clock (absolute). */
  schedule(gestures: readonly Gesture[]): void {
    for (let i = 0; i < gestures.length; i += MAX_SCHEDULE) {
      const part = gestures.slice(i, i + MAX_SCHEDULE);
      const n = writeGestures(this.x.memory.buffer, this.x.engine_records(this.h), part, MAX_SCHEDULE);
      // engine_schedule adds clock + lead to every time: lead = -clock keeps them absolute
      this.x.engine_schedule(this.h, n, -this.clock, 0);
    }
  }
  /** Render into `out` from `from` to `to` (frames). */
  renderInto(out: Float32Array, from: number, to: number): void {
    for (let i = from; i < to; i += 128) {
      const m = Math.min(128, to - i);
      out.set(new Float32Array(this.x.memory.buffer, this.x.engine_render(this.h, m), m), i);
    }
  }
  free(): void {
    if (this.h) this.x.engine_free(this.h);
    this.h = 0;
  }
}
