import { randomInt } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

// Each silhouette uses a square with coordinates from -1 to 1.
type Shape = (x: number, y: number) => boolean;
const shapes: Shape[] = [
  (x, y) => x * x + y * y < 0.92 && x * x + y * y > 0.23, // ring
  (x, y) => Math.abs(x) + Math.abs(y) < 1.06, // diamond
  (x, y) => y < 0.78 && Math.abs(x) < (y + 1.02) * 0.57, // triangle
  (x, y) => Math.min(Math.abs(x), Math.abs(y)) < 0.32 && Math.max(Math.abs(x), Math.abs(y)) < 0.92, // plus
  (x, y) => x * x + y * y < 1 && (x - 0.43) ** 2 + (y + 0.32) ** 2 > 0.68, // moon
  (x, y) => (Math.abs(x) - 0.44) ** 2 + (y + 0.32) ** 2 < 0.28 ||
    (y > -0.1 && Math.abs(x) < 0.91 - y), // heart
  (x, y) => (Math.abs(x) - 0.43) ** 2 + (Math.abs(y) - 0.43) ** 2 < 0.25 ||
    x * x + y * y < 0.19, // clover
  (x, y) => Math.abs(y) < 0.86 && Math.abs(x) < Math.abs(y) + 0.09, // hourglass
  (x, y) => Math.abs(x) < 0.94 && Math.abs(y) < (x > 0 ? 0.94 - x : 0.32), // arrow
  (x, y) => (Math.abs(x) - 0.52) ** 2 + (y - 0.17) ** 2 < 0.23 ||
    x * x + (y + 0.14) ** 2 < 0.32 || (Math.abs(x) < 0.52 && y > 0 && y < 0.65), // cloud
];

const colors = [[36, 100, 220], [5, 145, 118], [205, 77, 37], [133, 73, 206]];

function shuffle<T>(values: T[]): T[] {
  const pool = [...values];
  return values.map(() => pool.splice(randomInt(pool.length), 1)[0]);
}

// Encode only PNG header, pixels and end marker. No answer or shape metadata.
function chunk(type: string, bytes: Buffer) {
  const part = Buffer.alloc(12 + bytes.length);
  part.writeUInt32BE(bytes.length);
  part.write(type, 4, 'ascii');
  bytes.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return part;
}

type Tile = { shape: Shape; color: number[] };

function render(tiles: Tile[], columns: number, size: number) {
  const width = columns * size;
  const height = (tiles.length / columns) * size;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6; // RGBA
  const stride = 1 + width * 4; // zero filter byte at the start of each scanline
  const pixels = Buffer.alloc(height * stride);
  tiles.forEach(({ shape, color }, index) => {
    // Vary the scale, angle, shade and placement independently in each image.
    const angle = randomInt(-15, 16) * Math.PI / 180;
    const radius = size * randomInt(29, 35) / 100;
    const cos = Math.cos(angle) / radius;
    const sin = Math.sin(angle) / radius;
    const cx = size * randomInt(46, 55) / 100;
    const cy = size * randomInt(46, 55) / 100;
    const shade = randomInt(88, 109) / 100;
    const [r, g, b] = color.map(value => Math.round(value * shade));
    const start = Math.floor(index / columns) * size * stride + (index % columns) * size * 4 + 1;
    for (let row = 0; row < size; row++) {
      const dy = row + 0.25 - cy;
      for (let col = 0; col < size; col++) {
        const dx = col + 0.25 - cx;
        const x = dx * cos + dy * sin;
        const y = dy * cos - dx * sin;
        // Four subpixel samples smooth the small shapes on high-density screens.
        const coverage = Number(shape(x, y)) + Number(shape(x + cos / 2, y - sin / 2)) +
          Number(shape(x + sin / 2, y + cos / 2)) + Number(shape(x + (cos + sin) / 2, y + (cos - sin) / 2));
        if (!coverage) continue;
        const offset = start + row * stride + col * 4;
        pixels[offset] = r;
        pixels[offset + 1] = g;
        pixels[offset + 2] = b;
        pixels[offset + 3] = Math.round(255 * coverage / 4);
      }
    }
  });
  const image = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + image.toString('base64');
}

export function createChallengeImage(): { prompt: string; board: string; answer: number[] } {
  const palette = shuffle([...colors, ...colors, colors[randomInt(colors.length)]]);
  const tiles = shuffle(shapes).slice(0, 9).map((shape, index) => ({ shape, color: palette[index] }));
  const answer = shuffle(tiles.map((_, index) => index)).slice(0, 4);
  return {
    prompt: render(answer.map(index => tiles[index]), 4, 64),
    board: render(tiles, 3, 96),
    answer,
  };
}
