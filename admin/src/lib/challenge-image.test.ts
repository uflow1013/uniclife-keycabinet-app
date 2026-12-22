import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { createChallengeImage } from './challenge-image';

function checkPng(url: string, columns: number, rows: number, cellSize: number) {
  expect(url).toMatch(/^data:image\/png;base64,/);
  const image = Buffer.from(url.split(',')[1], 'base64');
  expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = columns * cellSize;
  expect(image.readUInt32BE(16)).toBe(width);
  expect(image.readUInt32BE(20)).toBe(rows * cellSize);

  const chunks: string[] = [];
  const visible = new Set<number>();
  for (let offset = 8; offset < image.length;) {
    const size = image.readUInt32BE(offset);
    const type = image.toString('ascii', offset + 4, offset + 8);
    chunks.push(type);
    if (type === 'IDAT') {
      const bytes = inflateSync(image.subarray(offset + 8, offset + 8 + size));
      const stride = 1 + width * 4;
      expect(bytes.length).toBe(stride * rows * cellSize);
      for (let y = 0; y < rows * cellSize; y++) {
        for (let x = 0; x < width; x++) {
          if (bytes[y * stride + x * 4 + 4] === 255) {
            visible.add(Math.floor(y / cellSize) * columns + Math.floor(x / cellSize));
          }
        }
      }
    }
    offset += 12 + size;
  }
  expect(chunks).toEqual(['IHDR', 'IDAT', 'IEND']);
  expect(visible.size).toBe(columns * rows);
}

describe('login picture challenge', () => {
  it('renders each tile as pixels without ancillary metadata', () => {
    const { board, prompt } = createChallengeImage();
    checkPng(board, 3, 3, 96);
    checkPng(prompt, 4, 1, 64);
  });

  it('selects four distinct positions on the nine-tile board', () => {
    for (let sample = 0; sample < 8; sample++) {
      const { answer } = createChallengeImage();
      expect(answer).toHaveLength(4);
      expect(new Set(answer).size).toBe(4);
      expect(answer.every(index => Number.isInteger(index) && index >= 0 && index < 9)).toBe(true);
    }
  });
});
