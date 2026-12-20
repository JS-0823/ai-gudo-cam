// (선택) Claude 정밀 분석 — 사용자가 설정에 넣은 API 키로 브라우저에서 직접 호출
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.23.0/+esm';
let sdk = null;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'score', 'composition', 'color', 'tips', 'filter'],
  properties: {
    scene: { type: 'string', description: '장면 종류 한 줄 (예: 카페 창가 인물)' },
    score: { type: 'integer', description: '현재 구도/색감 종합 점수 0-100' },
    composition: { type: 'string', description: '구도 평가와 개선 방법 (2-3문장)' },
    color: { type: 'string', description: '색감/노출/빛 평가와 개선 방법 (2-3문장)' },
    tips: { type: 'array', items: { type: 'string' }, description: '지금 바로 할 수 있는 구체적 행동 3개' },
    filter: {
      type: 'object',
      additionalProperties: false,
      required: ['brightness', 'contrast', 'saturation', 'warmth'],
      properties: {
        brightness: { type: 'number', description: '0.8~1.3, 1=원본' },
        contrast: { type: 'number', description: '0.8~1.3, 1=원본' },
        saturation: { type: 'number', description: '0~1.5, 1=원본' },
        warmth: { type: 'number', description: '-0.6(차갑게)~0.6(따뜻하게), 0=원본' },
      },
    },
  },
};

const PROMPT = `당신은 전문 사진작가이자 모바일 촬영 코치입니다. 사용자가 스마트폰 카메라 미리보기 화면을 보여줍니다.
아직 촬영 전이므로, 지금 프레임에서 사용자가 폰을 어떻게 움직이고 어떤 각도·거리에서 찍으면 더 좋은 사진이 되는지 알려주세요.
- composition: 3분할/황금비/대각선/리딩라인/여백/수평 등의 관점에서 평가하고, "폰을 왼쪽으로 조금", "한 걸음 뒤로", "더 낮은 각도에서"처럼 구체적인 행동으로 설명하세요.
- color: 노출, 빛 방향(역광/순광), 화이트밸런스, 채도를 평가하세요.
- filter: 이 장면에 어울리는 보정값을 제시하세요.
모든 텍스트는 친근한 한국어 존댓말로, 짧고 실용적으로 작성하세요.`;

/** 현재 화면(캔버스)을 Claude에게 보내 분석 */
export async function analyzeWithClaude(apiKey, canvas) {
  if (!sdk) sdk = await import(SDK_URL);
  const Anthropic = sdk.default;
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const data = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];

  let res;
  try {
    res = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
          { type: 'text', text: PROMPT },
        ],
      }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('API 키가 올바르지 않아요. 설정에서 다시 확인해주세요.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('이 API 키로는 해당 모델을 쓸 수 없어요.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('요청이 너무 많아요. 잠시 후 다시 시도해주세요.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('네트워크 연결을 확인해주세요.');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude 오류 (${e.status ?? '?'}): ${e.message}`);
    throw e;
  }

  if (res.stop_reason === 'refusal') throw new Error('이 이미지는 분석할 수 없어요.');
  if (res.stop_reason === 'max_tokens') throw new Error('응답이 잘렸어요. 다시 시도해주세요.');
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  return JSON.parse(text);
}
