/**
 * Builds the MIDI song page (midi.html) into one folder that any static host can serve:
 *
 *   bun run wasm && bun tools/build-midi-page.ts [out dir, default dist-midi] [--sf2 path/to/GeneralUser-GS.sf2]
 *
 * It holds index.html, app.js, chimera.wasm and the CMU dictionary. The backing band needs a
 * General MIDI SoundFont beside them (not in git: about 31 MB; get it from
 * https://www.schristiancollins.com, or pass --sf2 to split one into GeneralUser-GS-samples.wav and GeneralUser-GS-presets.json). Without it the page still sings,
 * and a viewer can load their own .sf2. In `bun run dev`, open /midi.html (the SoundFont then goes in
 * public/soundfonts/).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { splitSoundFont } from "../src/midisong/sf2.ts";

const args = process.argv.slice(2);
const sfAt = args.indexOf("--sf2");
const sf2 = sfAt >= 0 ? args[sfAt + 1] : null;
const out = args.find((a, i) => !a.startsWith("--") && (sfAt < 0 || i !== sfAt + 1)) ?? "dist-midi";
const root = join(import.meta.dir, "..");

if (!existsSync(join(root, "src/wasm/chimera.wasm"))) {
  console.error("src/wasm/chimera.wasm is missing: run `bun run wasm` first");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const r = await Bun.build({ entrypoints: [join(root, "src/midisong/app.ts")], target: "browser", minify: true, format: "esm" });
if (!r.success) {
  for (const l of r.logs) console.error(l);
  process.exit(1);
}
writeFileSync(join(out, "app.js"), await r.outputs[0].text());
const html = readFileSync(join(root, "midi.html"), "utf8").replace('src="./src/midisong/app.ts"', 'src="./app.js"');
writeFileSync(join(out, "index.html"), html);
copyFileSync(join(root, "src/wasm/chimera.wasm"), join(out, "chimera.wasm"));
// plain text: some static hosts (claude.ai pages among them) serve no .gz files
writeFileSync(join(out, "cmudict.txt"), gunzipSync(readFileSync(join(root, "public/data/cmudict.txt.gz"))));
copyFileSync(join(root, "public/data/CMUDICT-LICENSE.txt"), join(out, "CMUDICT-LICENSE.txt"));
if (sf2) {
  // served as two common file types: the samples as a WAV, the preset tables as JSON
  const { wav, tables } = splitSoundFont(new Uint8Array(readFileSync(sf2)));
  writeFileSync(join(out, "GeneralUser-GS-samples.wav"), wav);
  writeFileSync(join(out, "GeneralUser-GS-presets.json"), JSON.stringify({ tables: Buffer.from(tables).toString("base64") }));
}
console.log(`${out}: index.html, app.js (${(r.outputs[0].size / 1024).toFixed(0)} KB), chimera.wasm, cmudict.txt${sf2 ? ", GeneralUser-GS samples + presets" : ""}`);
