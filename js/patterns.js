// 구도 카탈로그: 14가지 구도 + 끄기. 오버레이는 0~100 정규화 좌표 SVG (화면 비율에 맞게 늘어남)
const L = (x1, y1, x2, y2, cls = '') => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}"/>`;
const C = (cx, cy, r, cls = '') => `<ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${r * 0.75}" class="${cls}"/>`;
const P = (d, cls = '') => `<path d="${d}" class="${cls}"/>`;
const dot = (x, y) => `<ellipse cx="${x}" cy="${y}" rx="1.3" ry="1" class="pt"/>`;

const T1 = 100 / 3, T2 = 200 / 3, G1 = 38.2, G2 = 61.8;

function spiral() {
  // 황금 직사각형을 정사각형으로 잘라가며 1/4 원호를 이어 붙인 나선 (가로 161.8 x 세로 100 기준 → 세로 화면용으로 전치)
  let x = 0, y = 0, w = 161.8, h = 100;
  const pts = [];
  const arc = (cx, cy, r, a0, a1) => { for (let i = 0; i <= 12; i++) { const a = a0 + (a1 - a0) * i / 12; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  const H = Math.PI / 2;
  for (let i = 0; i < 8; i++) {
    switch (i % 4) {
      case 0: { const s = h; arc(x + s, y + s, s, 2 * H, 3 * H); x += s; w -= s; break; }     // 왼쪽 정사각형
      case 1: { const s = w; arc(x, y + s, s, 3 * H, 4 * H); y += s; h -= s; break; }         // 위
      case 2: { const s = h; arc(x + w - s, y, s, 0, H); w -= s; break; }                     // 오른쪽
      case 3: { const s = w; arc(x + s, y + h - s, s, H, 2 * H); h -= s; break; }             // 아래
    }
  }
  // 전치(가로↔세로) 후 0~100 으로
  return 'M' + pts.map(([px, py]) => `${(py).toFixed(2)},${(px / 1.618).toFixed(2)}`).join(' L');
}
const SPIRAL = spiral();

export const PATTERNS = [
  { id: 'thirds', name: '삼분할', best: '인물 · 풍경 · 거의 모든 장면',
    desc: '화면을 가로세로 3등분해 선이나 교차점에 주인공을 둬요. 가운데보다 자연스럽고 안정적이에요.',
    tip: '눈, 수평선, 주인공을 선 위에 올려보세요.',
    svg: () => L(T1, 0, T1, 100) + L(T2, 0, T2, 100) + L(0, T1, 100, T1) + L(0, T2, 100, T2) + dot(T1, T1) + dot(T2, T1) + dot(T1, T2) + dot(T2, T2) },
  { id: 'center', name: '중앙', best: '정면 인물 · 음식 · 단일 사물',
    desc: '주인공을 정중앙에 둬서 시선을 한곳에 모아요. 강렬하고 단순한 느낌이에요.',
    tip: '주변을 단순하게 정리할수록 효과가 커요.',
    svg: () => C(50, 50, 14) + L(50, 44, 50, 56) + L(44, 50, 56, 50) },
  { id: 'symmetry', name: '대칭', best: '건물 · 반영(물, 유리) · 복도',
    desc: '가운데 선을 기준으로 좌우가 거울처럼 같도록 맞춰요. 정돈되고 웅장해 보여요.',
    tip: '수평계를 0°로 맞추고 정확히 정면에서 찍으세요.',
    svg: () => L(50, 0, 50, 100) + P('M38,46 L32,50 L38,54 M62,46 L68,50 L62,54', 'thin') },
  { id: 'cross', name: '십자', best: '도로 · 다리 · 기둥이 있는 장면',
    desc: '화면 가운데를 지나는 수직·수평선에 주요 선을 맞춰요. 단단하고 균형 잡힌 구도예요.',
    tip: '수평선이나 길을 가운데 십자선에 맞춰보세요.',
    svg: () => L(50, 0, 50, 100) + L(0, 50, 100, 50) },
  { id: 'diagonal', name: '대각선', best: '길 · 계단 · 해안선 · 움직임',
    desc: '주요 선이 화면을 비스듬히 가로지르게 해요. 역동적이고 깊이감이 생겨요.',
    tip: '폰을 살짝 돌려 선을 모서리에서 모서리로 이어보세요.',
    svg: () => L(0, 0, 100, 100) + L(100, 0, 0, 100) + L(0, 0, 61, 39, 'thin') + L(100, 100, 39, 61, 'thin') },
  { id: 'triangle', name: '삼각형', best: '단체 사진 · 산 · 정물',
    desc: '세 개의 점이나 형태가 삼각형을 이루게 배치해요. 안정감과 집중이 동시에 생겨요.',
    tip: '세 사람이면 가운데를 조금 높게(뒤로) 세워보세요.',
    svg: () => P('M50,14 L88,86 L12,86 Z') },
  { id: 'golden', name: '황금비', best: '인물 · 사물 · 여유 있는 구도',
    desc: '1 : 1.618 비율 선에 주인공을 둬요. 삼분할보다 살짝 가운데 쪽이라 더 부드러워요.',
    tip: '삼분할이 너무 치우쳐 보일 때 써보세요.',
    svg: () => L(G1, 0, G1, 100) + L(G2, 0, G2, 100) + L(0, G1, 100, G1) + L(0, G2, 100, G2) + dot(G1, G1) + dot(G2, G1) + dot(G1, G2) + dot(G2, G2) },
  { id: 'spiral', name: '황금나선', best: '풍경 · 꽃 · 소용돌이 형태',
    desc: '나선을 따라 시선이 흐르다 중심(주인공)에서 멈추게 해요. 자연스럽고 우아해요.',
    tip: '나선이 감기는 끝에 주인공을 두세요.',
    svg: () => P(SPIRAL) },
  { id: 'radial', name: '방사형', best: '꽃 · 불꽃 · 천장 · 터널',
    desc: '중심에서 선이 사방으로 퍼져 나가요. 시선이 가운데로 강하게 빨려 들어가요.',
    tip: '퍼지는 중심을 화면 가운데에 맞추세요.',
    svg: () => [0, 45, 90, 135, 180, 225, 270, 315].map(a => { const r = a * Math.PI / 180; return L(50, 50, 50 + 70 * Math.cos(r), 50 + 70 * Math.sin(r), 'thin'); }).join('') + C(50, 50, 9) },
  { id: 'vanishing', name: '소실점', best: '길 · 철길 · 복도 · 가로수길',
    desc: '평행한 선들이 멀리 한 점으로 모이게 찍어요. 깊이감이 가장 강한 구도예요.',
    tip: '모이는 점을 위쪽 삼분할선 근처에 두세요.',
    svg: () => [[0, 100], [100, 100], [0, 55], [100, 55], [25, 100], [75, 100]].map(([x, y]) => L(x, y, 50, 38, 'thin')).join('') + C(50, 38, 2.2) },
  { id: 'frame', name: '프레임', best: '창문 · 문 · 나뭇가지 · 터널 너머',
    desc: '앞에 있는 문, 창, 가지로 주인공을 한 번 더 감싸요. 시선이 안쪽으로 모이고 이야기가 생겨요.',
    tip: '앞쪽 틀은 어둡게, 주인공은 밝게 두면 좋아요.',
    svg: () => `<rect x="16" y="14" width="68" height="62" class="frame"/>` + C(50, 45, 5) },
  { id: 'lshape', name: 'L자', best: '풍경 · 건물 · 가로 수평선',
    desc: '한쪽 세로 요소와 아래 가로 요소가 L자를 이뤄 나머지 공간을 열어줘요.',
    tip: '나무·건물을 옆 선에, 땅을 아래 선에 맞춰보세요.',
    svg: () => P(`M${T1 - 12},6 L${T1 - 12},${T2 + 12} L94,${T2 + 12}`, 'thick') },
  { id: 'curve', name: 'S자 곡선', best: '강 · 구불구불한 길 · 인체 라인',
    desc: '부드러운 S자 선이 화면을 지나가게 해요. 리듬감과 우아함이 생겨요.',
    tip: '곡선이 아래 모서리에서 시작해 위로 사라지게 해보세요.',
    svg: () => P('M30,100 C90,80 10,55 55,38 S70,10 52,0') },
  { id: 'negative', name: '여백', best: '미니멀 · 하늘 · 바다 · 벽',
    desc: '주인공을 작게, 빈 공간을 넓게 둬요. 차분하고 감성적인 분위기가 나요.',
    tip: '주인공은 교차점 하나에 작게, 나머지는 비워두세요.',
    svg: () => L(T1, 0, T1, 100, 'faint') + L(T2, 0, T2, 100, 'faint') + L(0, T1, 100, T1, 'faint') + L(0, T2, 100, T2, 'faint') + C(T2, T2, 4.5) },
  { id: 'off', name: '격자 끄기', best: '', desc: '가이드 선 없이 촬영해요.', tip: '', svg: () => '' },
];

export const PATTERN_IDS = PATTERNS.filter(p => p.id !== 'off').map(p => p.id);
export const byId = id => PATTERNS.find(p => p.id === id) || PATTERNS[0];

/** 작은 미리보기 SVG (카탈로그 카드용) */
export const miniSvg = p => `<svg viewBox="0 0 100 100" preserveAspectRatio="none" class="mini">${p.svg()}</svg>`;

/** 이번 주 챌린지 구도 (주차마다 바뀜) */
export function weeklyChallenge(now = new Date()) {
  const monday = new Date(now); monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const week = Math.floor(monday.getTime() / (7 * 864e5));
  const p = byId(PATTERN_IDS[week % PATTERN_IDS.length]);
  return { pattern: p, start: monday.getTime(), end: monday.getTime() + 7 * 864e5, goal: 3, minScore: 70 };
}
