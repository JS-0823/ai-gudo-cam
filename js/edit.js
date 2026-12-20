// AI 보정 — AI 가 준 보정값(-100~100)을 사진에 적용 (아이폰 사진 앱 편집과 비슷한 느낌으로, 폰 안에서 계산)
export async function applyEdit(blob, e) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0); bmp.close?.();
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;

  // 밝기 곡선은 256칸 표로 미리 계산 (노출 · 하이라이트 · 그림자 · 대비)
  const ex = Math.pow(2, e.exposure / 100);            // ±1 스톱
  const hi = e.highlights / 100 * 0.35, sh = e.shadows / 100 * 0.35, ct = 1 + e.contrast / 100 * 0.5;
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i / 255 * ex;
    v = Math.min(1, v);
    v += sh * Math.pow(1 - v, 3) * v * 4;               // 어두운 부분만 올리고/내리기
    v += hi * Math.pow(v, 3) * (1 - v) * 4;             // 밝은 부분만 올리고/내리기
    v = (v - 0.5) * ct + 0.5;
    lut[i] = Math.min(1, Math.max(0, v)) * 255;
  }
  const sat = 1 + e.saturation / 100, w = e.warmth / 100 * 18;
  for (let i = 0; i < d.length; i += 4) {
    let r = lut[d[i]], g = lut[d[i + 1]], b = lut[d[i + 2]];
    const y = r * 0.299 + g * 0.587 + b * 0.114;
    r = y + (r - y) * sat + w; g = y + (g - y) * sat + w * 0.25; b = y + (b - y) * sat - w;
    d[i] = r; d[i + 1] = g; d[i + 2] = b;                // Uint8ClampedArray 가 0~255 로 잘라줘요
  }
  ctx.putImageData(img, 0, 0);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
}
