// بيجيب الأصول الثنائية (خطوط/أيقونات) وقت بناء Docker لو مش موجودة.
// السبب: رفع المشروع عبر GitHub connector بيقبل ملفات UTF-8 بس،
// فالخطوط والأيقونات مش بتترفع، والبناء على الاستضافة بيجيبها من هنا.
// محليًا الملفات موجودة أصلًا فالسكريبت ما بيعملش حاجة.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36";

async function fontUrl(family) {
  const css = await (
    await fetch(
      `https://fonts.googleapis.com/css2?family=${family}&display=swap`,
      { headers: { "user-agent": UA } },
    )
  ).text();
  // آخر بلوك هو subset العربي عادةً؛ ناخد أول url بعد تعليق arabic لو موجود.
  const arabic = css.split("/* arabic */")[1];
  const match = (arabic ?? css).match(/url\((https:[^)]+\.woff2)\)/);
  if (!match) throw new Error(`مش لاقي رابط خط ${family}`);
  return match[1];
}

async function download(url, path) {
  if (existsSync(path)) return;
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`فشل تحميل ${url}: ${res.status}`);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  console.log("fetched", path);
}

// PNG بسيط بلون واحد مع حرف؟ من غير مكتبات: مربع بلون الهوية يكفي للأيقونة.
function png(size, [r, g, b]) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync("src/app/fonts", { recursive: true });
mkdirSync("public/icons", { recursive: true });

for (const weight of [400, 500, 600, 700]) {
  await download(
    await fontUrl(`IBM+Plex+Sans+Arabic:wght@${weight}`),
    `src/app/fonts/plex-${weight}.woff2`,
  );
}
await download(
  await fontUrl("Noto+Naskh+Arabic:wght@400..700"),
  "src/app/fonts/naskh-variable.woff2",
);

const brand = [0x1f, 0x6f, 0x5c];
for (const [name, size] of [
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["icon-maskable-512.png", 512],
  ["apple-touch-icon.png", 180],
]) {
  const path = `public/icons/${name}`;
  if (!existsSync(path)) {
    writeFileSync(path, png(size, brand));
    console.log("generated", path);
  }
}
console.log("assets ready");
