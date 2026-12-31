// Prints the text from standard input as a QR code made of half-height blocks.
import { readFileSync } from 'node:fs';
import qrcode from './qrcode.mjs';

const code = qrcode(0, 'M');
code.addData(readFileSync(0, 'utf8').trim());
code.make();
const edge = 4;
const size = code.getModuleCount();
const light = (row, column) =>
  row < 0 || column < 0 || row >= size || column >= size || !code.isDark(row, column);
for (let row = -edge; row < size + edge; row += 2) {
  let line = '';
  for (let column = -edge; column < size + edge; column++)
    line += [' ', '▄', '▀', '█'][light(row, column) * 2 + light(row + 1, column)];
  console.log(line);
}
