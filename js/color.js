// 작은 캔버스로 축소한 프레임에서 색감/노출을 분석
export const SAMPLE_W = 64, SAMPLE_H = 64;

/**
 * @param {Uint8ClampedArray} d  SAMPLE_W x SAMPLE_H RGBA
 * @returns 분석 결과
 */
export function analyzeColor(d, w = SAMPLE_W, h = SAMPLE_H) {
  const n = w * h;
  let sumL = 0, sumL2 = 0, sumR = 0, sumG = 0, sumB = 0, sumS = 0, hi = 0, lo = 0;
  const rowLuma = new Float32Array(h);
  const bins = new Map(); // 대표색 추출용 양자화

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sumL += l; sumL2 += l * l; rowSum += l;
      sumR += r; sumG += g; sumB += b;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      sumS += mx === 0 ? 0 : (mx - mn) / mx;
      if (l > 245) hi++; if (l < 12) lo++;
      const key = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5);
      const bin = bins.get(key);
      if (bin) { bin.n++; bin.r += r; bin.g += g; bin.b += b; }
      else bins.set(key, { n: 1, r, g, b });
    }
    rowLuma[y] = rowSum / w;
  }

  const luma = sumL / n;
  const contrast = Math.sqrt(Math.max(0, sumL2 / n - luma * luma));
  const mR = sumR / n, mG = sumG / n, mB = sumB / n;
  const temp = (mR - mB) / 255; // + 따뜻함, - 차가움
  const tint = (mG - (mR + mB) / 2) / 255; // + 녹색끼, - 마젠타끼

  // 대표색 5개 (서로 너무 비슷한 색은 건너뜀)
  const sorted = [...bins.values()].sort((a, b) => b.n - a.n);
  const palette = [];
  for (const bin of sorted) {
    const c = [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n].map(Math.round);
    if (palette.every(p => Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]) > 60)) palette.push(c);
    if (palette.length >= 5) break;
  }

  return {
    luma, contrast, temp, tint, sat: sumS / n,
    clipHigh: hi / n, clipLow: lo / n,
    rowLuma, palette,
    topBlue: blueness(d, w, 0, Math.floor(h * 0.3)),
  };
}

function blueness(d, w, y0, y1) {
  let s = 0, c = 0;
  for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4; s += (d[i + 2] - d[i]) / 255; c++;
  }
  return c ? s / c : 0;
}

/** 특정 영역(정규화 좌표)의 평균 밝기 */
export function regionLuma(d, box, w = SAMPLE_W, h = SAMPLE_H) {
  const x0 = Math.max(0, Math.floor(box.x * w)), x1 = Math.min(w, Math.ceil((box.x + box.w) * w));
  const y0 = Math.max(0, Math.floor(box.y * h)), y1 = Math.min(h, Math.ceil((box.y + box.h) * h));
  let s = 0, c = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * w + x) * 4; s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; c++;
  }
  return c ? s / c : 0;
}

/** 수평선(하늘/땅 경계) 위치 추정. 없으면 null */
export function findHorizon(rowLuma) {
  const h = rowLuma.length, k = 4;
  let best = 0, bestY = -1;
  for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.85); y++) {
    let a = 0, b = 0;
    for (let i = 1; i <= k; i++) { a += rowLuma[y - i]; b += rowLuma[y + i - 1]; }
    const diff = (a - b) / k; // 위가 더 밝아야 (하늘)
    if (diff > best) { best = diff; bestY = y; }
  }
  return best > 22 ? bestY / h : null;
}

/** 사람이 읽는 색감 조언 */
export function colorTips(c, scene, backlit) {
  const tips = [];
  if (c.luma < 60) tips.push(scene === 'night' ? '어두운 장면이에요. 폰을 단단히 고정하세요' : '많이 어두워요. 밝은 쪽을 향하거나 조명을 켜세요');
  else if (c.luma < 95) tips.push('살짝 어두워요 → 밝기를 올렸어요');
  else if (c.clipHigh > 0.12) tips.push('하이라이트가 날아가요. 밝은 하늘/조명을 조금 빼보세요');
  else if (c.luma > 180) tips.push('너무 밝아요 → 밝기를 낮췄어요');
  if (backlit) tips.push('역광이에요! 피사체가 빛을 바라보게 위치를 바꿔보세요');
  if (c.temp < -0.06 && scene !== 'landscape' && scene !== 'night') tips.push('푸른 톤 → 따뜻하게 보정 추천');
  else if (c.temp > 0.15) tips.push('노란 조명 톤 → 살짝 차갑게 보정 추천');
  if (c.tint > 0.06) tips.push('형광등 녹색끼가 있어요');
  if (c.sat < 0.15) tips.push('색이 밋밋해요 → 채도를 올렸어요');
  if (c.contrast < 35 && c.luma > 60) tips.push('대비가 낮아요(흐릿함) → 선명하게');
  if (!tips.length) tips.push(scene === 'food' ? '좋은 색감! 따뜻한 톤이 음식을 맛있어 보이게 해요' : '노출·색감 좋아요 👍');
  return tips.slice(0, 2).join(' · ');
}
