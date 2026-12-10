// Unmodified dist/qrcode.mjs from qrcode-generator@2.0.4 on npm.
// SHA-256 ea91d7118a5395289170da848b7c6758b996163bfbccf312591ab65a4911b7c0
// https://github.com/kazuhikoarase/qrcode-generator
/*!
 * qrcode-generator 2.0.4, MIT License
 * Copyright (c) 2009 Kazuhiko Arase
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import qrcode from './vendor/qrcode.mjs';

// The generated URL is already escaped ASCII. Never decode the fragment,
// contact an image service, or output a second copy into HTML or storage.
export function drawInvite(canvas, url) {
  canvas.width = 0;
  if (typeof url !== 'string' || url.length > 1024 || !/^[!-~]+$/.test(url) ||
      !url.startsWith(location.origin + location.pathname + '#') || url.endsWith('#')) {
    throw Error('QR invitation unavailable');
  }
  const code = qrcode(0, 'M');
  code.addData(url, 'Byte');
  code.make();
  const size = code.getModuleCount();
  const margin = 4;
  const scale = 6;
  canvas.width = canvas.height = (size + 2 * margin) * scale;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw Error('QR invitation unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (code.isDark(row, col)) ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale);
    }
  }
}
