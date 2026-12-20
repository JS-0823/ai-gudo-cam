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
const MOVES = ['ok', 'left', 'right', 'up', 'down', 'closer', 'back', 'lower', 'higher'];
const PT = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: { type: 'integer' }, y: { type: 'integer' } } };
const COACH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['scene', 'pattern', 'pattern_reason', 'score', 'has_subject', 'subject', 'target', 'zoom', 'move', 'headline', 'tip', 'exposure', 'edit'],
  properties: {
    scene: { type: 'string', description: '장면 이름, 10자 이내 (예: 해변 풍경, 카페 인물)' },
    pattern: { type: 'string', enum: PATTERN_ENUM, description: '이 장면에 가장 어울리는 구도' },
    pattern_reason: { type: 'string', description: '그 구도를 고른 이유, 40자 이내' },
    score: { type: 'integer', description: '지금 화면 그대로 찍었을 때의 점수 0-100' },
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

const coachPrompt = (w, h) => `${COMMON}
이미지는 사용자가 아이폰 카메라로 지금 보고 있는 미리보기 화면(${w}x${h} 픽셀)이며, 아직 촬영 전입니다.
당신은 촬영 현장 옆에 서 있는 사진작가처럼 네 가지를 동시에 안내합니다.
1) 구도: 장면에 가장 어울리는 구도 하나.
2) 피사체 배치: 주인공이 있으면 subject(지금 중심)와 target(그 구도에서 가야 할 중심)을 정확한 픽셀로. 앱이 주인공을 실시간으로 따라가며 target 까지 안내해요.
3) 줌: 불필요한 배경이 많으면 in 과 담아야 할 영역, 주인공이나 풍경이 잘리면 out, 아니면 keep.
4) 조언: headline 은 지금 가장 효과 큰 행동 하나, tip 은 빛·색감 조언 하나.
5) 노출: 찍기 전에 맞출 EV 값. 6) 보정: 찍은 뒤 사진 앱 편집값(과하지 않게, 보통 ±40 이내).
폰 방향 주의: 폰을 왼쪽으로 돌리면 화면 속 주인공은 오른쪽으로 움직여요. 모든 글은 짧고 쉬운 존댓말로.`;

const reviewPrompt = (w, h) => `${COMMON}
이미지는 사용자가 아이폰으로 방금 찍은 사진(${w}x${h})입니다. 포트폴리오에 넣기 전에 평가해 주세요.
점수는 냉정하게 매기되(보통 사진은 50-70점), 좋은 점을 먼저 인정하고 다음 촬영에 바로 쓸 수 있는 개선점을 주세요.`;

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
            { type: 'text', text: mode === 'review' ? reviewPrompt(w, h) : coachPrompt(w, h) },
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
    if (mode === 'coach') normalizePoints(result, w, h);
    return json({ result, usage: { cost_usd: costUsd(res.usage) } });
  },
};

// 이번 호출 요금(달러) — Claude Haiku 5.5: 입력 $0.10 / 출력 $0.50 (100만 토큰당, 프롬프트 10만 토큰 이하 기준)
// 생각(thinking) 토큰은 output_tokens 에 포함돼요. 앱이 이 값을 모아 남은 크레딧을 추정해요.
function costUsd(u = {}) {
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
  return Number(((input * 0.10 + (u.output_tokens || 0) * 0.50) / 1e6).toFixed(6));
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
