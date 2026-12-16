// Diagnostic preview of decoded Lightbaker atlases (not a final composite): for each rig,
// stack sun SDF (red channel, 0.5 = edge), AO (green channel), and tone-mapped indirect GI
// into one WebP. Usage: bun preview-atlas.ts <work-dir> <out-dir>
// Requires LIGHTBAKER_SRC (default /tmp/opencode/bakers-src/lightbaker) and ImageMagick.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

const [workDir, outDir] = process.argv.slice(2);
if (!workDir || !outDir) throw new Error('usage: preview-atlas.ts <work-dir> <out-dir>');
const lbSrc = process.env.LIGHTBAKER_SRC ?? '/tmp/opencode/bakers-src/lightbaker';
const { readBake, readKtx2, decodeBC5, rgb9e5 } = (await import(pathToFileURL(join(lbSrc, 'js/src/index.ts')).href)) as any;
const tmp = join(workDir, 'diagnostics');
mkdirSync(tmp, { recursive: true });
mkdirSync(outDir, { recursive: true });

const srgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function ppm(path: string, w: number, h: number, rgb: Uint8Array) {
  writeFileSync(path, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), rgb]));
}

for (const rig of ['day', 'night'] as const) {
  const bytes = readFileSync(join(workDir, 'baked', `desk-${rig}.lbake`));
  const bake = await readBake(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  if (!bake) throw new Error(`not a bake: ${rig}`);
  const direct = readKtx2(bake.direct, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const indirect = readKtx2(bake.indirect, (b: Uint8Array) => zstdDecompressSync(b) as Uint8Array);
  const { width: w, height: h } = direct;
  const { indirectWidth: iw, indirectHeight: ih } = bake.header.atlas;
  const bc = decodeBC5(direct.data, w, h);
  const validity: Uint8Array = bake.validity;
  const sdf = new Uint8Array(w * h * 3), ao = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    if (!validity[i]) continue;
    sdf[i * 3] = sdf[i * 3 + 1] = sdf[i * 3 + 2] = bc[i * 2]!;
    ao[i * 3] = ao[i * 3 + 1] = ao[i * 3 + 2] = bc[i * 2 + 1]!;
  }
  const words = new DataView(indirect.data.buffer, indirect.data.byteOffset, indirect.data.length);
  const gi = new Uint8Array(iw * ih * 3);
  const exposure = rig === 'day' ? 0.8 : 0.5;
  for (let i = 0; i < iw * ih; i++) {
    const c = rgb9e5(words.getUint32(i * 4, true));
    for (let k = 0; k < 3; k++) gi[i * 3 + k] = Math.round(255 * srgb(1 - Math.exp(-exposure * c[k]!)));
  }
  const pSdf = join(tmp, `${rig}-sdf.ppm`), pAo = join(tmp, `${rig}-ao.ppm`), pGi = join(tmp, `${rig}-gi.ppm`);
  ppm(pSdf, w, h, sdf);
  ppm(pAo, w, h, ao);
  ppm(pGi, iw, ih, gi);
  const outPng = join(tmp, `${rig}.png`);
  execFileSync('magick', [pSdf, '-resize', '1024x', pAo, '-resize', '1024x', pGi, '-resize', '1024x', '-append', '-quality', '90', outPng]);
  const outWebp = join(outDir, `atlas-${rig}-diagnostic.webp`);
  execFileSync('magick', [outPng, '-quality', '88', outWebp]);
  console.log(`${rig}: ${outWebp} (${readFileSync(outWebp).byteLength} B; rows: SDF red, AO green, GI 1-exp(-${exposure}*L))`);
}
rmSync(tmp, { recursive: true, force: true });
