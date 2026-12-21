// AI 구도캠 분석 서버 (Cloudflare Worker)
//  - mode "coach" : 촬영 전 미리보기 화면 → 구도선 · 피사체 배치(지금→목표) · 줌 영역 · 한 줄 조언
//  - mode "review": 찍은 사진 → 점수, 감지된 구도, 좋은 점 / 개선점
// Anthropic API 키(ANTHROPIC_API_KEY)는 Worker Secret 에만 있고, 앱(브라우저)에는 절대 내려가지 않아요.
import Anthropic from '@anthropic-ai/sdk';

const MAX_IMAGE_CHARS = 5_000_000; // base64 약 3.7MB (앱은 보통 0.2~0.5MB 를 보냄)

// 앱의 구도 카탈로그(js/patterns.js)와 같은 목록
const PATTERNS = {
  thirds: '삼분할', center: '중앙', symmetry: '대칭', cross: '십자', diagonal: '대각선', triangle: '삼각형',
  golden: '황금비', spiral: '황금나선', radial: '방사형', vanishing: '소실점', frame: '프레임(액자)',
  lshape: 'L자', curve: 'S자 곡선', negative: '여백(미니멀)',
};
const PATTERN_ENUM = Object.keys(PATTERNS);
const PATTERN_LIST = Object.entries(PATTERNS).map(([id, name]) => `${id}=${name}`).join(', ');

// 촬영 화면 자동 가이드: 구도선 · 피사체 배치 · 줌 · 한 줄 조언을 한 번에 (짧게 받아서 빠르게)
const BREAKDOWN_KEYS = ['level', 'headroom', 'placement', 'lighting', 'distraction'];
const BREAKDOWN_DESC = {
  level: '수평·수직이 반듯한가', headroom: '머리 위·가장자리 여백이 알맞은가 (인물이 아니면 주제 주변 여유)',
  placement: '주인공이 구도의 힘점에 있는가', lighting: '노출·빛 방향·색이 좋은가', distraction: '방해 요소가 없을수록 높게',
};
const ITEM = d => ({ type: 'object', additionalProperties: false, required: ['s', 'why'], description: d,
  properties: { s: { type: 'integer', description: '0-20' }, why: { type: 'string' } } });
const MOVES = ['ok', 'left', 'right', 'up', 'down', 'closer', 'back', 'lower', 'higher'];
const PT = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: { type: 'integer' }, y: { type: 'integer' } } };
const COACH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['scene', 'pattern', 'pattern_reason', 'appeal', 'breakdown', 'distraction_note', 'hide', 'steps', 'has_subject', 'subject', 'target', 'zoom', 'move', 'headline', 'tip', 'exposure', 'edit'],
  properties: {
    scene: { type: 'string', description: '장면 이름, 10자 이내 (예: 해변 풍경, 카페 인물)' },
    pattern: { type: 'string', enum: PATTERN_ENUM, description: '이 장면에 가장 어울리는 구도' },
    pattern_reason: { type: 'string', description: '그 구도를 고른 이유, 40자 이내' },
    appeal: ITEM('주제 매력 0-20: 사진작가가 굳이 찍을 만한 주인공·이야기·분위기가 있는가 (엄격하게). why 는 18자 이내'),
    breakdown: {
      type: 'object', additionalProperties: false, required: BREAKDOWN_KEYS,
      description: '기술 채점 (CADB 기준, 각 항목 0-20점). why 는 근거 18자 이내',
      properties: Object.fromEntries(BREAKDOWN_KEYS.map(k => [k, ITEM(BREAKDOWN_DESC[k])])),
    },
    distraction_note: { type: 'string', description: '프레임 안 방해 요소(쓰레기통·기둥·머리 위 전선·잘린 사람 등) 한 줄 경고, 24자 이내. 없으면 빈 문자열' },
    hide: {
      type: 'array', maxItems: 2,
      description: '점수를 깎는 방해 요소(쓰레기통·전선·잘린 사람·옷 더미 등)의 위치. 화면에서 빼야 할 것만, 없으면 빈 배열. 이미지 픽셀 박스',
      items: { type: 'object', additionalProperties: false, required: ['label', 'x', 'y', 'w', 'h'],
        properties: { label: { type: 'string', description: '8자 이내 (예: 쓰레기통)' }, x: { type: 'integer' }, y: { type: 'integer' }, w: { type: 'integer' }, h: { type: 'integer' } } },
    },
    steps: {
      type: 'array', maxItems: 3,
      description: '지금 점수를 올리는 행동을 효과 큰 순서로 1-3개. 실제로 할 수 있는 몸·폰 동작만',
      items: { type: 'object', additionalProperties: false, required: ['kind', 'say', 'gain'],
        properties: {
          kind: { type: 'string', enum: ['place', 'zoom', 'step', 'angle', 'hide', 'level', 'light', 'wait', 'shoot'],
            description: 'place=주인공을 노란 원으로, zoom=확대/넓게, step=몸을 옮기기(왼쪽으로 한 걸음 등), angle=낮게/높게/각도, hide=방해물 빼기·치우기, level=수평, light=빛 방향, wait=사람 지나가길 기다리기, shoot=이미 좋음' },
          say: { type: 'string', description: '바로 따라 할 짧은 행동, 18자 이내 (예: 왼쪽으로 한 걸음, 1.5배 확대해 전선 빼기)' },
          gain: { type: 'integer', description: '이 행동으로 오를 총점 추정 (0-30, 정직하게)' },
        } },
    },
    has_subject: { type: 'boolean', description: '자리를 옮겨야 할 뚜렷한 주인공(사람, 사물, 건물, 해 등)이 있으면 true' },
    subject: {
      type: 'object', additionalProperties: false, required: ['label', 'x', 'y'],
      description: '주인공의 지금 중심 (이미지 픽셀, 왼쪽 위 0,0). 없으면 화면 중앙',
      properties: { label: { type: 'string', description: '6자 이내 (예: 사람, 등대)' }, x: { type: 'integer' }, y: { type: 'integer' } },
    },
    target: { ...PT, description: '추천 구도에서 주인공 중심이 가야 할 자리 (지금 화면 기준 픽셀). 삼분할이면 교차점 등. 이미 좋으면 subject 와 같게' },
    zoom: {
      type: 'object', additionalProperties: false, required: ['action', 'x', 'y', 'w', 'h'],
      description: '줌 가이드. in=지금 화면 안의 x,y,w,h 영역(이미지와 같은 가로세로 비율)만 담기도록 확대, out=더 넓게(초광각·뒤로), keep=그대로. in 이 아니면 x,y,w,h 는 0',
      properties: { action: { type: 'string', enum: ['in', 'out', 'keep'] }, x: { type: 'integer' }, y: { type: 'integer' }, w: { type: 'integer' }, h: { type: 'integer' } },
    },
    move: { type: 'string', enum: MOVES, description: '주인공 배치 말고 몸으로 할 움직임. ok=없음, closer/back=다가가기/물러나기, lower/higher=낮게/높게, left/right/up/down=주인공이 없을 때 폰 방향' },
    headline: { type: 'string', description: '지금 가장 중요한 행동 한 줄, 16자 이내, 아주 쉬운 말 (예: 무릎을 굽혀 낮게, 지금 찍으세요)' },
    tip: { type: 'string', description: '빛·색감에 대한 전문가 조언 한 문장, 36자 이내' },
    exposure: {
      type: 'object', additionalProperties: false, required: ['ev', 'say'],
      description: '찍기 전 노출 가이드',
      properties: {
        ev: { type: 'number', description: '노출 보정 추천값 EV, -2.0~2.0, 0.3 단위 (밝은 하늘·역광이면 음수, 어두운 실내면 양수, 적정이면 0)' },
        say: { type: 'string', description: '노출 이유 한 문장, 30자 이내 (예: 하늘이 하얗게 날아가요)' },
      },
    },
    edit: {
      type: 'object', additionalProperties: false,
      required: ['exposure', 'highlights', 'shadows', 'contrast', 'saturation', 'warmth', 'style'],
      description: '찍은 뒤 아이폰 사진 앱 편집에서 쓸 보정값 (각 -100~100 정수, 0=그대로)',
      properties: {
        exposure: { type: 'integer' }, highlights: { type: 'integer' }, shadows: { type: 'integer' },
        contrast: { type: 'integer' }, saturation: { type: 'integer', description: '사진 앱의 채도' }, warmth: { type: 'integer', description: '따뜻함 (+노랑 / -파랑)' },
        style: { type: 'string', description: '보정 방향 한 줄, 24자 이내 (예: 맑고 시원한 바다 느낌)' },
      },
    },
  },
};

const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['score', 'pattern', 'summary', 'good', 'improve'],
  properties: {
    score: { type: 'integer', description: '사진 점수 0-100 (구도, 빛, 색감, 주제의 명확함 종합)' },
    pattern: { type: 'string', enum: PATTERN_ENUM, description: '이 사진에 가장 가깝게 쓰인 구도' },
    summary: { type: 'string', description: '한 줄 총평' },
    good: { type: 'array', items: { type: 'string' }, description: '잘된 점 2-3개' },
    improve: { type: 'array', items: { type: 'string' }, description: '다음에 이렇게 찍으면 더 좋아질 점 2-3개 (구체적 행동으로)' },
  },
};

const COMMON = `당신은 스마트폰 사진 촬영을 코치하는 전문 사진작가입니다. 친근한 한국어 존댓말로, 짧고 실용적으로 쓰세요.
구도는 다음 목록에서만 고르세요: ${PATTERN_LIST}.`;

// 촬영 모드별 금기·우선 규칙 (앱의 모드 칩)
const MODE_RULES = {
  auto: '장면을 보고 인물·음식·풍경·야경 중 알맞은 규칙을 스스로 적용하세요.',
  portrait: `[인물 모드]
- 관절(목·손목·무릎·발목)에서 프레임이 잘리면 안 됩니다. 잘리면 headroom/placement 를 깎고 headline 으로 바로잡으세요.
- 시선·몸이 향하는 쪽에 여백을 두세요 (시선 반대쪽이 더 비면 감점).
- 눈높이를 위쪽 1/3선에 두는 것이 기본입니다. target 은 얼굴(눈) 중심 기준.
- 머리 뒤에서 기둥·나무·전선이 솟아 보이면 distraction_note 로 경고하세요.`,
  food: `[카페·음식 모드]
- 접시가 평평하고 위에서 볼 게 많으면 탑뷰(90°), 높이·층·음료가 있으면 45°를 권하세요. headline 에 각도를 쓰세요.
- 주인공 접시는 중앙 또는 소품과 삼각 구도로.
- 폰·손의 그림자가 음식을 가리면 distraction_note 로 경고하고 tip 에서 창 쪽 빛을 권하세요.`,
  landscape: `[풍경·여행 모드]
- 수평선은 위나 아래 1/3선에 (하늘이 좋으면 아래, 땅·물이 좋으면 위). 가운데 수평선은 감점.
- 전경·중경·원경이 겹치게 해서 깊이를 만드세요. 전경이 없으면 낮게 앉기를 권하세요.
- 멀리 있는 산·건물을 크게 쌓아 보이려면 "한 발 뒤로 가서 2배 줌" 같은 렌즈 압축 팁을 tip 에 주세요.`,
  night: `[야경 모드]
- 간판·가로등 하이라이트가 하얗게 날아가지 않는 것이 최우선입니다. 하이라이트 클리핑이 있으면 EV 를 반드시 음수로.
- 어두운 부분은 보정 그림자로 올리고, 노이즈를 생각해 과하게 밝히지 마세요.
- 흔들림을 막도록 폰을 벽·난간에 기대라고 권하세요.`,
};
const SCENE_MODES = Object.keys(MODE_RULES);

// 폰이 미리 잰 픽셀 실측값 → 프롬프트 문장
function metricsText(m) {
  if (!m) return '실측값 없음 (화면을 보고 판단하세요).';
  const pose = m.roll == null ? '기울기 센서 없음' : `좌우 기울기(roll) ${m.roll}°, 앞뒤 기울기(pitch) ${m.pitch}°`;
  return `평균 밝기 ${m.avgLuma}/255, 하이라이트 클리핑(>245) ${m.highlightClipPct}%, 섀도 클리핑(<12) ${m.shadowClipPct}%,
색온도 지표(R-B 평균) ${m.estimatedWarmth} (양수=따뜻, 음수=차가움), 다이내믹 레인지(밝기 1~99% 폭) ${m.dynamicRange}/255, ${pose}.`;
}

// 라이브 코치: 직전 안내를 알려줘서 "다음 단계" 만 이어서 말하게
function prevText(p) {
  if (!p) return '';
  return `\n[직전 분석] ${p.ago}초 전 점수 ${p.score}점, 안내했던 행동: ${p.steps.join(' / ') || '없음'}.
사용자가 그 안내를 따라 화면을 바꿨을 수 있어요. 이미 해결된 행동은 빼고, 남은 것·새로 생긴 것만 steps 로 주세요. 좋아졌으면 headline 에서 짧게 칭찬해도 돼요.`;
}

const coachPrompt = (w, h, sceneMode, m, prev) => `${COMMON}
이미지는 사용자가 아이폰 카메라로 지금 보고 있는 미리보기 화면(${w}x${h} 픽셀)이며, 아직 촬영 전입니다.
당신은 촬영 현장 옆에 서 있는 사진작가처럼 네 가지를 동시에 안내합니다.
1) 구도: 장면에 가장 어울리는 구도 하나.
2) 피사체 배치: 주인공이 있으면 subject(지금 중심)와 target(그 구도에서 가야 할 중심)을 정확한 픽셀로. 앱이 주인공을 실시간으로 따라가며 target 까지 안내해요.
3) 줌: 불필요한 배경이 많으면 in 과 담아야 할 영역, 주인공이나 풍경이 잘리면 out, 아니면 keep.
4) 조언: headline 은 지금 가장 효과 큰 행동 하나, tip 은 빛·색감 조언 하나.
5) 노출: 찍기 전에 맞출 EV 값. 6) 보정: 찍은 뒤 사진 앱 편집값(과하지 않게, 보통 ±40 이내).
7) 점수 올리기: steps 에 점수를 가장 많이 올릴 행동 순서대로(예: "오른쪽으로 한 걸음 가서 기둥 빼기", "1.5배 확대해 쓰레기통 안 보이게", "무릎 굽혀 낮게"). gain 은 그 행동으로 오를 총점.
   방해 요소는 hide 박스로 표시하고, 줌 in 영역을 정할 땐 그 박스가 틀 밖으로 나가게 잡으세요. 확대로 못 빼면 몸을 옮기는 step 으로.
   이미 충분히 좋으면 steps 는 [{kind:"shoot", say:"지금 찍으세요", gain:0}].
폰 방향 주의: 폰을 왼쪽으로 돌리면 화면 속 주인공은 오른쪽으로 움직여요. 모든 글은 짧고 쉬운 존댓말로.

${MODE_RULES[sceneMode]}

[폰이 직접 잰 실측값]
${metricsText(m)}
노출 EV(-2~+2)와 보정값 6개는 눈대중이 아니라 반드시 이 실측값을 근거로 계산하세요.
- 하이라이트 클리핑이 1%를 넘으면 EV 는 음수, 보정 하이라이트도 음수.
- 섀도 클리핑이 크면 보정 그림자를 양수로.
- 평균 밝기 110~140 이 적정. 너무 낮으면 EV 양수(단, 하이라이트 클리핑이 있으면 0 이하).
- R-B 지표가 +25 이상이면 따뜻함을 줄이고, -15 이하면 따뜻함을 올리세요.
- 세부 채점 level 은 roll 값을 근거로 (0° 근처 20점).

[채점 기준 — 냉정하게. 후하게 주면 사용자가 실력을 착각해요]
- appeal(주제 매력): 바닥의 옷·짐·생활 잡동사니, 어수선한 방, 뚜렷한 주인공 없는 실내 구석은 0-6점.
  평범하지만 깔끔한 일상 사물 7-11점, 분명한 주인공과 분위기 12-16점, 인상적인 빛·표정·순간 17-20점.
- distraction: 바닥에 놓인 물건, 옷 더미, 비닐·박스, 전선, 쓰레기, 열린 서랍처럼 생활감이 보이면 크게 감점 (어수선하면 0-8점).
- headroom·lighting 도 그냥 무난하면 10-13점, 정말 좋을 때만 16점 이상.
- 총점은 앱이 계산해요: 기술 5항목 합 × (0.4 + 0.6 × appeal/20). 그러니 주제가 별로면 기술이 좋아도 총점이 낮아요.${prevText(prev)}`;

const reviewPrompt = (w, h, sceneMode) => `${COMMON}
${MODE_RULES[sceneMode]}
이미지는 사용자가 아이폰으로 방금 찍은 사진(${w}x${h})입니다. 포트폴리오에 넣기 전에 평가해 주세요.
점수는 냉정하게 매기되(보통 사진은 50-70점), 찍을 만한 주제가 없거나(바닥의 옷·짐, 어수선한 방 등) 생활 잡동사니가 많이 보이면 기술이 좋아도 40점 이하로 주세요.
좋은 점을 먼저 인정하고 다음 촬영에 바로 쓸 수 있는 개선점을 주세요.`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const originOk = allowed.includes(origin);
    const cors = originOk ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-App-Token',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    } : { Vary: 'Origin' };
    const json = (data, status = 200) => Response.json(data, { status, headers: cors });

    if (request.method === 'OPTIONS') return new Response(null, { status: originOk ? 204 : 403, headers: cors });

    // 설정 확인용 (아이폰 Safari 에서 /health 를 열어 보면 돼요). 비밀값 자체는 절대 보여주지 않음.
    if (url.pathname === '/health') {
      return json({ ok: true, apiKey: Boolean(env.ANTHROPIC_API_KEY), appToken: Boolean(env.APP_TOKEN) });
    }

    if (url.pathname !== '/analyze' || request.method !== 'POST') return json({ error: '없는 주소예요.' }, 404);
    if (!originOk) return json({ error: '허용되지 않은 사이트에서 온 요청이에요.' }, 403);
    if (!env.ANTHROPIC_API_KEY || !env.APP_TOKEN) return json({ error: '서버 설정이 아직 안 됐어요 (Secrets 확인).' }, 500);
    if (!safeEqual(request.headers.get('X-App-Token') || '', env.APP_TOKEN)) {
      return json({ error: '앱 비밀번호가 틀렸어요.', code: 'bad_token' }, 401);
    }

    let body;
    try { body = await request.json(); } catch { return json({ error: '요청 형식이 잘못됐어요.' }, 400); }
    const { image } = body;
    const mode = body.mode === 'review' ? 'review' : 'coach';
    const sceneMode = SCENE_MODES.includes(body.scene_mode) ? body.scene_mode : 'auto';
    const metrics = cleanMetrics(body.metrics);
    const prev = cleanPrev(body.prev);
    const w = Math.round(Number(body.width)), h = Math.round(Number(body.height));
    if (typeof image !== 'string' || image.length < 100 || image.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=]+$/.test(image)) {
      return json({ error: '이미지가 없거나 너무 커요.' }, 400);
    }
    if (!(w >= 64 && w <= 2576 && h >= 64 && h <= 2576)) return json({ error: '이미지 크기 정보가 잘못됐어요.' }, 400);

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    let res;
    try {
      // Claude Haiku 5.5: 빠르고 저렴 (1회 약 1원). 이 모델은 거절 시 자동 대체 모델(fallbacks)이 없어서 아래에서 refusal 을 직접 처리.
      res = await client.messages.create({
        model: 'claude-haiku-5-5',
        max_tokens: mode === 'review' ? 8000 : 2000,
        output_config: {
          // 촬영 화면 코치는 빨리(low), 찍은 사진 평가는 조금 더 꼼꼼히(medium)
          effort: mode === 'review' ? 'medium' : 'low',
          format: { type: 'json_schema', schema: mode === 'review' ? REVIEW_SCHEMA : COACH_SCHEMA },
        },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: mode === 'review' ? reviewPrompt(w, h, sceneMode) : coachPrompt(w, h, sceneMode, metrics, prev) },
          ],
        }],
      });
    } catch (e) {
      console.error('Anthropic error', e?.status, e?.message);
      if (e instanceof Anthropic.AuthenticationError) return json({ error: '서버의 Anthropic API 키가 올바르지 않아요.' }, 502);
      if (e instanceof Anthropic.PermissionDeniedError) return json({ error: 'API 키에 모델 사용 권한이 없어요.' }, 502);
      if (e instanceof Anthropic.RateLimitError) return json({ error: '요청이 많아요. 잠시 후 다시 시도해 주세요.' }, 429);
      if (e instanceof Anthropic.BadRequestError) {
        if (/credit balance/i.test(e.message || '')) return json({ error: 'Anthropic 크레딧이 다 떨어졌어요. platform.claude.com 에서 충전해 주세요.', code: 'no_credit' }, 402);
        return json({ error: `요청 오류: ${e.message}` }, 400);
      }
      if (e instanceof Anthropic.APIConnectionError) return json({ error: 'AI 서버에 연결하지 못했어요.' }, 502);
      if (e instanceof Anthropic.APIError) return json({ error: `AI 서버 오류 (${e.status ?? '?'})` }, 502);
      return json({ error: '알 수 없는 오류가 났어요.' }, 500);
    }

    if (res.stop_reason === 'refusal') return json({ error: '이 화면은 분석할 수 없어요.' }, 422);
    if (res.stop_reason === 'max_tokens') return json({ error: '답변이 잘렸어요. 다시 시도해 주세요.' }, 502);
    let result;
    try {
      result = JSON.parse(res.content.filter(b => b.type === 'text').map(b => b.text).join(''));
    } catch {
      return json({ error: 'AI 답변을 읽지 못했어요. 다시 시도해 주세요.' }, 502);
    }
    if (mode === 'coach') { normalizePoints(result, w, h); applyMetrics(result, metrics); }
    return json({ result, usage: { cost_usd: costUsd(res.usage) } });
  },
};

// 이번 호출 요금(달러) — Claude Haiku 5.5: 입력 $0.10 / 출력 $0.50 (100만 토큰당, 프롬프트 10만 토큰 이하 기준)
// 생각(thinking) 토큰은 output_tokens 에 포함돼요. 앱이 이 값을 모아 남은 크레딧을 추정해요.
function costUsd(u = {}) {
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
  return Number(((input * 0.10 + (u.output_tokens || 0) * 0.50) / 1e6).toFixed(6));
}

// 라이브 코치의 직전 분석 요약 (짧은 글자만)
function cleanPrev(p) {
  if (!p || typeof p !== 'object') return null;
  const score = Math.round(Math.min(100, Math.max(0, Number(p.score) || 0)));
  const ago = Math.round(Math.min(600, Math.max(0, Number(p.ago) || 0)));
  const steps = (Array.isArray(p.steps) ? p.steps : []).slice(0, 3).map(t => String(t).replace(/[\r\n`]/g, ' ').slice(0, 30));
  return { score, ago, steps };
}

// 앱이 보낸 실측값 검증 (숫자만, 범위 밖은 자르기)
function cleanMetrics(m) {
  if (!m || typeof m !== 'object') return null;
  const n = (v, lo, hi, d = 1) => (Number.isFinite(Number(v)) ? Math.round(Math.min(hi, Math.max(lo, Number(v))) * 10 ** d) / 10 ** d : null);
  const out = {
    avgLuma: n(m.avgLuma, 0, 255, 0), highlightClipPct: n(m.highlightClipPct, 0, 100), shadowClipPct: n(m.shadowClipPct, 0, 100),
    estimatedWarmth: n(m.estimatedWarmth, -255, 255, 0), dynamicRange: n(m.dynamicRange, 0, 255, 0),
    pitch: n(m.pitch, -180, 180), roll: n(m.roll, -180, 180),
  };
  return out.avgLuma === null ? null : out;
}

const scoreOf = (tech, appeal) => Math.round(tech * (0.4 + 0.6 * appeal / 20));
// 세부 채점 합 = 총점, 실측값으로 AI 답을 한 번 더 바로잡기 (전문가 규칙)
function applyMetrics(r, m) {
  const b = r.breakdown || {};
  for (const k of BREAKDOWN_KEYS) {
    const it = b[k] || {};
    b[k] = { s: Math.round(Math.min(20, Math.max(0, Number(it.s) || 0))), why: String(it.why || '').slice(0, 40) };
  }
  if (m && m.roll != null) {                       // 수평은 센서가 더 정확
    const s = Math.round(Math.max(0, 20 - Math.abs(m.roll) * 3));
    b.level = { s, why: Math.abs(m.roll) <= 1.5 ? '수평이 반듯해요' : `${Math.abs(m.roll).toFixed(1)}° 기울었어요` };
  }
  r.breakdown = b;
  const ap = r.appeal || {};
  r.appeal = { s: Math.round(Math.min(20, Math.max(0, Number(ap.s) || 0))), why: String(ap.why || '').slice(0, 40) };
  // 총점 = 기술 합 × 주제 가중치 (주제가 별로면 기술이 좋아도 낮게: appeal 0 → ×0.4, 20 → ×1)
  r.tech = BREAKDOWN_KEYS.reduce((a, k) => a + b[k].s, 0);
  r.score = scoreOf(r.tech, r.appeal.s);
  r.distraction_note = String(r.distraction_note || '').slice(0, 60);
  // 하이라이트가 3% 넘게 날아갔는데 EV 를 안 내렸으면 → 클리핑 양에 맞춰 강제로 내리기 (야경 간판·하늘 보호)
  if (m && m.highlightClipPct > 3 && r.exposure.ev > -0.3) r.exposure.ev = -Math.min(1.5, 0.3 + m.highlightClipPct / 10);
  if (m && m.highlightClipPct > 1 && r.edit.highlights > 0) r.edit.highlights = -Math.abs(r.edit.highlights);
  r.exposure.ev = Math.round(Math.min(2, Math.max(-2, r.exposure.ev)) * 10) / 10;
  // 안내대로 다 하면 오를 수 있는 점수 (정직하게 100 을 넘지 않게)
  r.potential = Math.min(100, r.score + (r.steps || []).reduce((a, st) => a + st.gain, 0));
}

// 픽셀 좌표 → 0~1 비율 (앱 화면 크기와 무관하게)
function normalizePoints(r, w, h) {
  const c = v => Math.min(1, Math.max(0, Number(v) || 0));
  const s = r.subject || {}, t = r.target || {}, z = r.zoom || {};
  r.subject = { label: String(s.label || '').slice(0, 12), x: c(s.x / w), y: c(s.y / h) };
  r.target = { x: c(t.x / w), y: c(t.y / h) };
  r.has_subject = Boolean(r.has_subject);
  const ev = Math.round(Math.min(2, Math.max(-2, Number(r.exposure?.ev) || 0)) * 10) / 10;
  r.exposure = { ev, say: String(r.exposure?.say || '') };
  const e = r.edit || {}, k = v => Math.round(Math.min(100, Math.max(-100, Number(v) || 0)));
  r.edit = { exposure: k(e.exposure), highlights: k(e.highlights), shadows: k(e.shadows), contrast: k(e.contrast),
    saturation: k(e.saturation), warmth: k(e.warmth), style: String(e.style || '') };
  r.hide = (Array.isArray(r.hide) ? r.hide : []).slice(0, 2).map(b => {
    const x = c(b.x / w), y = c(b.y / h);
    return { label: String(b.label || '').slice(0, 12), x, y, w: Math.min(1 - x, c(b.w / w)), h: Math.min(1 - y, c(b.h / h)) };
  }).filter(b => b.w > 0.02 && b.h > 0.02);
  const KINDS = ['place', 'zoom', 'step', 'angle', 'hide', 'level', 'light', 'wait', 'shoot'];
  r.steps = (Array.isArray(r.steps) ? r.steps : []).slice(0, 3).map(st => ({
    kind: KINDS.includes(st.kind) ? st.kind : 'step', say: String(st.say || '').slice(0, 30),
    gain: Math.round(Math.min(30, Math.max(0, Number(st.gain) || 0))),
  })).filter(st => st.say);
  const zx = c(z.x / w), zy = c(z.y / h);
  const zw = Math.min(1 - zx, c(z.w / w)), zh = Math.min(1 - zy, c(z.h / h));
  // 화면의 85% 이상을 담으면 사실상 확대할 필요 없음
  const zin = z.action === 'in' && zw > 0.1 && zh > 0.1 && Math.max(zw, zh) < 0.85;
  r.zoom = { action: zin ? 'in' : z.action === 'out' ? 'out' : 'keep', x: zx, y: zy, w: zw, h: zh, factor: zin ? Number((1 / Math.max(zw, zh)).toFixed(1)) : 1 };
}

// 비밀번호 비교 (길이·내용으로 시간 차이가 덜 나게)
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
