# AI 구도캠 📷

아이폰 Safari에서 **홈 화면에 추가**해서 쓰는 나만의 AI 구도 카메라(PWA)입니다.
찍은 뒤 고치는 앱이 아니라, **찍기 전에** 더 좋은 구도를 알려주는 카메라예요.

| 기능 | 설명 |
|---|---|
| 🧭 구도 카탈로그 | 14가지 구도(삼분할·중앙·대칭·십자·대각선·삼각형·황금비·황금나선·방사형·소실점·프레임·L자·S자 곡선·여백) 가이드 선 + 설명·추천 장면 |
| 🤖 AI 구도 | 오른쪽 아래 **AI 구도** 버튼 → 한 번 분석해서 **구도선 · 주인공 배치 · 줌 · 노출 · 보정 · 한 줄 조언**을 화면에 표시 |
| 🎯 위치 안내 | 주인공에 **흰 점**, 가야 할 자리에 **노란 원**, 화면 가운데 큰 화살표 + "조금 왼쪽". 폰을 움직이면 점이 실시간으로 따라가요 |
| 🧍 인물 추적 | 인물 모드에서는 MediaPipe Pose(Apache-2.0, 필요할 때 CDN 에서 로드)로 얼굴·몸통을 추적하고 목·손목·무릎이 사진 끝에 걸리면 붉은 점선 경고. 못 불러오면 기존 조각 추적으로 자동 전환 |
| 🔭 렌즈·줌 | **0.5× 초광각 / 1× / 망원** 버튼 (기기에 있는 렌즈만), 두 손가락 확대 (카메라 줌 미지원이면 디지털 확대). 노란 확대 틀은 목표 배율 ±0.1× 에서 자동으로 사라짐 |
| 🎛 촬영 모드 | 셔터 위 칩: **자동 · 인물 · 카페·음식 · 풍경·여행 · 야경** — 모드별 금기 규칙(관절 절단, 탑뷰/45°, 수평선 1/3, 간판 클리핑 등)으로 판단 |
| 📏 실측 기반 | 폰이 밝기·하이라이트/섀도 클리핑·색온도·다이내믹 레인지·기울기를 먼저 재서 보내고, AI 는 그 숫자로 EV·보정값 계산 (서버가 한 번 더 검증) |
| 🧮 세부 채점 | 수평·여백·배치·빛·깔끔함 각 20점 + 방해 요소 경고 (상세 창에서만) |
| ✅ 정렬 완료 | 흰 점이 원 안 (+ 수평계가 켜져 있으면 ±1.5°) → 초록 원 펄스, 화면 테두리 초록 번쩍, "지금 찍으세요!" |
| ☀️ 노출 | 화면 오른쪽 위 **EV 칩** (누르면 지원되는 카메라에 바로 적용) |
| 🎞 필름 색감 | 미리보기에서 원탭 프리셋 6종(Portra 400·Gold 200·Ektar 100·Classic Chrome·Classic Neg·Pro 400H, 값 출처 peva3/EmulsionPresets MIT) + 깨끗한 원본 + AI 추천, 강도 슬라이더, 원본↔보정 좌우 비교, 세부 조정 6개. WebGL 로 폰 안에서 계산, 원본은 따로 보관 |
| 💾 내 레시피 | 포트폴리오에서 사진 없이도 바로 만들기·고치기·삭제(미리보기 포함), 필름 + 강도 + 세부 조정 6개를 이름 붙여 저장 → 보정 화면 칩으로 원탭 적용, × 로 삭제, 길게 눌러 이름 바꾸기·삭제 (이 폰의 IndexedDB 에 영구 저장, AI 호출 없음) |
| 📈 성장 기록 | 찍은 직후 "목표 구도 일치율 %" 와 직전 사진 대비 점수 변화(+14점) |
| 📏 수평계 | 기울기 표시, 0~1°에서 노란색 |
| ⭐ AI 사진 평가 | 찍은 사진의 점수·사용된 구도·좋은 점·개선점 |
| 🔴 라이브 코치 | LIVE 를 켜면 장면이 바뀌거나 안내를 해낼 때마다 AI 가 다시 보고 "다음 행동 +점수" 를 한 줄로 안내, 빼야 할 방해물은 빨간 박스, 점수는 실시간 (최대 40회·3분, 1회 약 1원) |
| 🗂️ 포트폴리오 | 사진 앱처럼 그리드 → 전체화면 뷰어(좌우로 넘기기, 편집·레시피·저장·삭제) → 보정(완료/취소). "선택"으로 여러 장 레시피 일괄 적용·삭제. 원본은 IndexedDB 에 보존 |
| 🏆 주간 챌린지 | 매주 바뀌는 구도로 70점 이상 3장 찍기 |

API 키는 **Cloudflare Worker의 Secret에만** 저장돼요 (폰·GitHub에는 없음).

```
index.html, style.css     화면 (순수 블랙 + 앰버 포인트 하나)
js/app.js                 카메라, 수평계, 카탈로그, 촬영
js/library.js             포트폴리오: 그리드 · 전체화면 뷰어 · 보정 화면 · 선택/일괄 적용 · 챌린지
js/ui.js                  공통 확인 팝업
js/patterns.js            14가지 구도 정의와 가이드 선
js/ai.js                  AI 구도 가이드(배치·줌·노출·보정·조언), 사진 평가, 설정  · js/edit.js  AI 보정
js/store.js               포트폴리오 저장 (IndexedDB, 이 폰 안에만)
sw.js, manifest.json      홈 화면 앱(PWA), 오프라인 캐시
worker/                   Cloudflare Worker (API 키 보관, Claude 호출)
```

---

## 1단계 — 배포 (GitHub Pages)

1. GitHub 저장소 → **Settings → Pages**
2. **Build and deployment → Source: Deploy from a branch**
3. Branch: `claude/ai-camera-composition-app-h5b9vc` (또는 main에 합친 뒤 `main`), 폴더 `/ (root)` → **Save**
4. 1~2분 뒤 주소: **https://js-0823.github.io/ai-gudo-cam/**

### 1단계 아이폰 테스트

1. 아이폰 **Safari**로 위 주소 열기 → **카메라 시작**
   - "동작 및 방향 접근" 허용 → 수평계용
   - "카메라 접근" 허용
2. 홈 화면에 추가: 공유 버튼(□↑) → **홈 화면에 추가** → 추가
3. 홈 화면의 **AI 구도캠** 아이콘으로 실행 (주소창 없이 전체 화면이면 성공)
4. 확인 목록 (AI 없이 되는 기능)
   - [ ] 후면 카메라 화면이 나온다
   - [ ] 왼쪽 위 **구도 ▾** → 카탈로그에서 14가지 구도를 골라 화면 가이드 선이 바뀐다 (`격자 끄기`도 있음)
   - [ ] 폰을 좌우로 기울이면 가운데 선이 따라 돌고, **0~1°에서 노란색**
   - [ ] 폰을 바닥과 평행하게 들면 수평계가 사라진다 (탑뷰)
   - [ ] 셔터 → 사진 화면 → **사진 앱에 저장** → 공유 시트 **이미지 저장** → 사진 앱에 들어 있다
   - [ ] 왼쪽 아래 버튼 → 포트폴리오에 사진이 있고, 이번 주 챌린지가 보인다
   - [ ] 다른 앱에 갔다 돌아와도 카메라가 다시 나온다

문제가 생기면:
- 수평계가 안 나옴: 설정 → Safari → 고급 → 웹 사이트 데이터에서 `js-0823.github.io` 삭제 → 다시 열어 "동작" 권한 허용
- 카메라 권한이 매번 물어봄: 홈 화면 웹앱은 iOS가 가끔 다시 물어봐요(정상). 설정 → Safari → 카메라 → **허용**으로 바꾸면 줄어요
- 새 버전이 안 보임: 앱을 완전히 종료(위로 쓸어 올림) 후 다시 실행

---

## 2단계 — AI 분석 서버 (Cloudflare Worker)

`worker/` 폴더가 Worker 코드예요. Cloudflare가 GitHub에서 직접 빌드·배포해요.

### ① Worker 만들기 (GitHub 연결, 처음 한 번)

1. https://dash.cloudflare.com → **Workers & Pages** → **Create application**
2. **Import a repository** (또는 *Continue with GitHub*) → GitHub 로그인/권한 허용 → `ai-gudo-cam` 선택
3. 설정
   - Project name: **`ai-gudo-cam`** (wrangler.jsonc 의 name 과 같아야 해요)
   - Build command: 비워두기
   - Deploy command: `npx wrangler deploy`
   - Advanced settings → **Root directory / Path: `worker`**
   - 브랜치: `claude/ai-camera-composition-app-h5b9vc` (main에 합쳤다면 `main`)
     — 처음 화면에 없으면 만든 뒤 **Settings → Build → Branch control**에서 바꾸기
4. **Deploy** → 빌드가 끝나면 주소: `https://ai-gudo-cam.sinjisub99.workers.dev`

### ② 비밀값(Secret) 넣기

Worker → **Settings → Variables and Secrets → Add** → Type **Secret**

| 이름 | 값 |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API 키 (https://platform.claude.com → API Keys) |
| `APP_TOKEN` | 내가 정하는 **앱 비밀번호** (길고 아무도 모르는 문자열, 예: 단어 4개 이상) |

> `APP_TOKEN` 덕분에 Worker 주소를 누가 알아도 비밀번호 없이는 내 API 키를 쓸 수 없어요.
> 또 Worker는 `https://js-0823.github.io` 에서 온 요청만 받아요 (`wrangler.jsonc` → `ALLOWED_ORIGINS`).

### 2단계 아이폰 테스트

1. Safari로 **https://ai-gudo-cam.sinjisub99.workers.dev/health** 열기
   → `{"ok":true,"apiKey":true,"appToken":true}` 이면 서버 준비 완료
2. 홈 화면의 **AI 구도캠** 실행 → 오른쪽 위 **⚙︎** → **앱 비밀번호**에 `APP_TOKEN` 입력
   → **연결 확인** → "연결 성공! 비밀번호도 맞아요 ✅" → **저장**
3. 확인 목록
   - [ ] **AI 구도**를 누르면 아래 조언 띠에 한 줄 안내와 점수, 오른쪽 위에 노출(EV) 칩이 뜨고, 구도 버튼에 `AI 추천` 표시
   - [ ] 주인공에 흰 점, 목표에 노란 원이 보이고, 폰을 움직이면 점이 따라가다 원에 들어가면 ✓ 가 뜬다
   - [ ] 안내 배너를 누르면 추천 구도 이유, 구도·색감 조언, 할 일 3가지가 나온다
   - [ ] 촬영 후 미리보기에서 **AI 보정** → 사진이 보정되고, **원본으로**로 되돌릴 수 있다
   - [ ] 사진을 찍고 **AI 평가** → 점수·구도·좋은 점·개선점 → 포트폴리오에 점수 표시
   - [ ] 챌린지 구도로 찍어 70점 이상이면 챌린지 진행도가 올라간다
   - [ ] 비밀번호를 틀리게 바꾸면 "앱 비밀번호가 틀렸어요" (확인 후 다시 고쳐두기)

문제가 생기면:
- `apiKey:false` / `appToken:false` → ②의 Secret 이름 철자 확인
- "서버의 Anthropic API 키가 올바르지 않아요" → API 키 다시 복사해서 Secret 수정
- 그 외 오류 → Worker → **Logs**(Observability)에서 원인 확인

**요금**: AI 모델은 **Claude Haiku 5.5** 라서 AI 구도 1번에 약 0.5원, 사진 평가 1번에 1~2원이에요. 누를 때만 요금이 나가요.

**크레딧 알림**: ⚙︎ 설정의 "Anthropic 남은 크레딧"에 콘솔 잔액을 넣어두면, 앱이 호출마다 실제 사용량으로 요금을 빼서
**약 $0.50 이하가 되면 알림 + ⚙︎ 에 빨간 점**을 보여줘요. 충전한 뒤에는 새 잔액을 다시 입력하세요.
(추정치라서 같은 API 키를 다른 곳에서도 쓰면 실제 잔액과 달라져요. 크레딧이 완전히 떨어지면 그 오류도 알려줘요.) Cloudflare Workers는 무료 플랜으로 충분해요.

---

## 로컬 개발 (선택)

```bash
# 앱
python3 -m http.server 8000            # http://localhost:8000

# Worker
cd worker && npm install
printf 'ANTHROPIC_API_KEY=...\nAPP_TOKEN=test\n' > .dev.vars   # git 에 올라가지 않음
npx wrangler dev                       # http://localhost:8787 → 앱 설정에서 이 주소로 바꿔 테스트
```
