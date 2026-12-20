// AI 구도캠 분석 서버 (Cloudflare Worker)
// 앱이 보낸 카메라 화면을 Claude에게 보내 구도·색감 조언을 받아 돌려줘요.
// Anthropic API 키(ANTHROPIC_API_KEY)는 Worker Secret 에만 있고, 앱(브라우저)에는 절대 내려가지 않아요.
import Anthropic from '@anthropic-ai/sdk';

const MAX_IMAGE_CHARS = 5_000_000; // base64 약 3.7MB (앱은 보통 0.2~0.5MB 를 보냄)

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'score', 'summary', 'composition', 'color', 'tips'],
  properties: {
    scene: { type: 'string', description: '장면을 짧게 (예: 해변 풍경, 카페 창가 인물)' },
    score: { type: 'integer', description: '지금 화면 그대로 찍었을 때의 점수 0-100' },
    summary: { type: 'string', description: '한 줄 총평' },
    composition: { type: 'string', description: '구도 평가와 개선 방법, 2-3문장' },
    color: { type: 'string', description: '색감·노출·빛 평가와 개선 방법, 2-3문장' },
    tips: { type: 'array', items: { type: 'string' }, description: '지금 바로 할 수 있는 구체적 행동 3개' },
  },
};

const PROMPT = `당신은 스마트폰 사진 촬영을 코치하는 전문 사진작가입니다.
이미지는 사용자가 아이폰 카메라로 지금 보고 있는 미리보기 화면이며, 아직 촬영 전입니다.
이 장면을 더 좋은 사진으로 찍으려면 지금 무엇을 바꾸면 되는지 알려주세요.

- composition: 삼분할, 수평·수직, 주제의 위치와 크기, 여백, 리딩 라인, 배경 정리 관점에서 평가하고
  "폰을 왼쪽으로 조금", "한 걸음 다가가서", "무릎을 굽혀 낮은 각도로"처럼 몸과 폰을 어떻게 움직일지로 설명하세요.
- color: 노출(밝기), 빛의 방향(역광·순광·측광), 색온도, 채도, 대비를 평가하고, 아이폰에서 할 수 있는 방법
  (화면을 길게 눌러 초점·노출 고정 후 밝기 조절, 위치 이동, 촬영 후 편집 등)으로 제안하세요.
- tips: 가장 효과가 큰 순서로 3개.
친근한 한국어 존댓말로, 짧고 실용적으로 쓰세요.`;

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

    let image;
    try {
      ({ image } = await request.json());
    } catch {
      return json({ error: '요청 형식이 잘못됐어요.' }, 400);
    }
    if (typeof image !== 'string' || image.length < 100 || image.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=]+$/.test(image)) {
      return json({ error: '이미지가 없거나 너무 커요.' }, 400);
    }

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    let res;
    try {
      res = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        // 안전 분류기가 거절하면 서버에서 다른 모델로 자동 재시도
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        // 촬영 중 기다리는 시간이 짧도록 effort 는 low
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: PROMPT },
          ],
        }],
      });
    } catch (e) {
      console.error('Anthropic error', e?.status, e?.message);
      if (e instanceof Anthropic.AuthenticationError) return json({ error: '서버의 Anthropic API 키가 올바르지 않아요.' }, 502);
      if (e instanceof Anthropic.PermissionDeniedError) return json({ error: 'API 키에 모델 사용 권한이 없어요.' }, 502);
      if (e instanceof Anthropic.RateLimitError) return json({ error: '요청이 많아요. 잠시 후 다시 시도해 주세요.' }, 429);
      if (e instanceof Anthropic.BadRequestError) return json({ error: `요청 오류: ${e.message}` }, 400);
      if (e instanceof Anthropic.APIConnectionError) return json({ error: 'AI 서버에 연결하지 못했어요.' }, 502);
      if (e instanceof Anthropic.APIError) return json({ error: `AI 서버 오류 (${e.status ?? '?'})` }, 502);
      return json({ error: '알 수 없는 오류가 났어요.' }, 500);
    }

    if (res.stop_reason === 'refusal') return json({ error: '이 화면은 분석할 수 없어요.' }, 422);
    if (res.stop_reason === 'max_tokens') return json({ error: '답변이 잘렸어요. 다시 시도해 주세요.' }, 502);
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
    try {
      return json({ result: JSON.parse(text) });
    } catch {
      return json({ error: 'AI 답변을 읽지 못했어요. 다시 시도해 주세요.' }, 502);
    }
  },
};

// 비밀번호 비교 (길이·내용으로 시간 차이가 덜 나게)
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
