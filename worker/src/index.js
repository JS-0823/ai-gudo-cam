// AI 구도캠 분석 서버 (Cloudflare Worker)
//  - mode "coach" : 촬영 전 미리보기 화면 → 움직일 방향 하나(큰 화살표), 쉬운 한 줄 안내, 추천 구도, 색감 한 줄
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

// 촬영 화면 코치: 빨리 오도록 짧은 답만 받아요 (앱이 move 를 큰 화살표로 보여줌)
const MOVES = ['ok', 'left', 'right', 'up', 'down', 'closer', 'back', 'lower', 'higher'];
const COACH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['move', 'say', 'pattern', 'score', 'why', 'color', 'has_subject', 'subject', 'target'],
  properties: {
    has_subject: { type: 'boolean', description: '위치를 옮겨야 할 뚜렷한 주인공(사람, 사물, 건물, 해 등)이 있으면 true' },
    subject: {
      type: 'object', additionalProperties: false, required: ['label', 'x', 'y'],
      description: '주인공의 지금 중심 위치 (이미지 픽셀, 왼쪽 위 0,0). 없으면 화면 중앙',
      properties: { label: { type: 'string', description: '6자 이내 (예: 사람, 등대)' }, x: { type: 'integer' }, y: { type: 'integer' } },
    },
    target: {
      type: 'object', additionalProperties: false, required: ['x', 'y'],
      description: '추천 구도에 맞추려면 주인공 중심이 화면에서 있어야 할 위치 (이미지 픽셀). 삼분할이면 교차점 등. 이미 좋으면 subject 와 같게',
      properties: { x: { type: 'integer' }, y: { type: 'integer' } },
    },
    move: { type: 'string', enum: MOVES, description: '지금 가장 먼저 할 움직임 하나. ok=이대로 찍으면 됨, left/right/up/down=폰(화면)을 그 방향으로 돌리거나 옮기기, closer=다가가기, back=물러나기, lower=낮게 앉아서, higher=높이 들고' },
    say: { type: 'string', description: '그 움직임을 아주 쉬운 말로, 15자 이내 (예: 폰을 왼쪽으로 조금, 한 걸음 다가가요, 지금 찍으세요!)' },
    pattern: { type: 'string', enum: PATTERN_ENUM, description: '이 장면에 가장 어울리는 구도' },
    score: { type: 'integer', description: '지금 화면 그대로 찍었을 때의 점수 0-100' },
    why: { type: 'string', description: '왜 그렇게 움직이면 좋은지 한 문장, 40자 이내' },
    color: { type: 'string', description: '색감·밝기 조언 한 문장, 40자 이내 (괜찮으면 "색감 좋아요")' },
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
이미지는 사용자가 아이폰 카메라로 지금 보고 있는 미리보기 화면(${w}x${h})이며, 아직 촬영 전입니다.
사진을 잘 모르는 사람도 바로 따라 할 수 있게, 가장 효과가 큰 움직임 딱 하나만 골라 주세요.
주인공이 있으면 subject(지금 중심)와 target(구도상 가야 할 중심)을 정확한 픽셀로 주세요. 앱이 주인공을 따라가며 목표 지점까지 안내해요.
폰 방향 주의: 폰을 왼쪽으로 돌리면 화면 속 주인공은 오른쪽으로 움직여요.
이미 충분히 좋으면 move 를 ok 로 하세요. 모든 글은 짧게.`;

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
  const s = r.subject || {}, t = r.target || {};
  r.subject = { label: String(s.label || '').slice(0, 12), x: c(s.x / w), y: c(s.y / h) };
  r.target = { x: c(t.x / w), y: c(t.y / h) };
  r.has_subject = Boolean(r.has_subject);
}

// 비밀번호 비교 (길이·내용으로 시간 차이가 덜 나게)
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
