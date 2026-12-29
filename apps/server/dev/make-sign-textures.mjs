// Draws the sign in front of building plans and its progress bar: 128 pictures below each other, of which one is shown.
// Usage, in apps/server: npx tsx dev/make-sign-textures.mjs
import fs from 'node:fs';
import { encodePng } from '../src/lib/pixels.ts';

const DIR = new URL('../plans/pack/resource/textures/bsm_plans/', import.meta.url);
function draw(file, width, height, paint) {
  const rgba = Buffer.alloc(width * height * 4);
  const fill = (x, y, w, h, [r, g, b]) => {
    for (let i = y; i < y + h; i++) for (let j = x; j < x + w; j++) rgba.set([r, g, b, 255], (i * width + j) * 4);
  };
  paint(fill);
  fs.writeFileSync(new URL(file, DIR), encodePng({ width, height, rgba }));
}

draw('sign.png', 32, 16, (fill) => {
  fill(0, 0, 16, 13, [106, 78, 45]);
  fill(1, 1, 14, 11, [38, 84, 158]);
  // A house, as on a blueprint.
  const white = [226, 236, 250];
  for (let i = 0; i < 5; i++) for (const x of [7 - i, 8 + i]) fill(x, 2 + i, 1, 1, white);
  fill(4, 7, 1, 4, white);
  fill(11, 7, 1, 4, white);
  fill(4, 10, 8, 1, white);
  fill(7, 8, 2, 2, white);
  for (let x = 16; x < 32; x++) fill(x, 0, 1, 16, x % 3 ? [122, 90, 52] : [106, 78, 45]);
});

const GLYPHS = {
  0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1],
  5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 1, 1], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], '%': [5, 1, 2, 4, 5],
};
draw('bar.png', 64, 16 * 128, (fill) => {
  for (let n = 0; n <= 100; n++) {
    const top = n * 16;
    const text = `${n}%`;
    const left = Math.floor((64 - text.length * 4 + 1) / 2);
    fill(left - 2, top, text.length * 4 + 3, 8, [24, 24, 24]);
    [...text].forEach((char, i) => {
      GLYPHS[char].forEach((row, y) => {
        for (let x = 0; x < 3; x++) if (row & (4 >> x)) fill(left + i * 4 + x, top + 2 + y, 1, 1, [255, 255, 255]);
      });
    });
    fill(0, top + 8, 64, 8, [24, 24, 24]);
    fill(1, top + 9, 62, 6, [84, 84, 84]);
    fill(1, top + 9, Math.round((62 * n) / 100), 6, [74, 190, 68]);
  }
});
