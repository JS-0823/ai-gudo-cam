# AI 구도캠 📷

아이폰 Safari에서 **홈 화면에 추가**해서 쓰는 나만의 AI 구도 카메라(PWA)입니다.

- **1단계**: 후면 카메라 · 삼분할 격자 · 수평계 · 촬영/사진 앱에 저장
- **2단계**: `AI 분석` 버튼 → 지금 화면을 AI(Claude)에게 보내 구도·색감 조언을 한국어로 표시.
  Anthropic API 키는 **Cloudflare Worker의 Secret에만** 저장돼요 (폰·GitHub에는 없음).

```
index.html, style.css     화면 (어두운 초록빛 검정 + 민트 그린)
js/app.js                 1단계: 카메라, 격자, 수평계, 촬영·저장
js/ai.js                  2단계: AI 분석 버튼, 설정, 결과 표시
sw.js, manifest.json      홈 화면 앱(PWA), 오프라인 캐시
worker/                   2단계: Cloudflare Worker (API 키 보관, Claude 호출)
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
4. 확인 목록
   - [ ] 후면 카메라 화면이 나온다
   - [ ] 흰 삼분할 격자가 보이고, `격자 켜짐/꺼짐` 버튼으로 숨길 수 있다
   - [ ] 폰을 좌우로 기울이면 가운데 선이 따라 돌고 각도가 바뀐다. **0~1°에서 민트색**으로 바뀐다
   - [ ] 폰을 바닥과 평행하게 들면 수평계가 사라진다 (탑뷰)
   - [ ] 셔터 → 미리보기 → **사진 앱에 저장** → 공유 시트에서 **이미지 저장** → 사진 앱에 들어 있다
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
   - Project name: **`ai-gudo-cam-api`** (wrangler.jsonc 의 name 과 같아야 해요)
   - Build command: 비워두기
   - Deploy command: `npx wrangler deploy`
   - Advanced settings → **Root directory / Path: `worker`**
   - 브랜치: `claude/ai-camera-composition-app-h5b9vc` (main에 합쳤다면 `main`)
     — 처음 화면에 없으면 만든 뒤 **Settings → Build → Branch control**에서 바꾸기
4. **Deploy** → 빌드가 끝나면 주소: `https://ai-gudo-cam-api.sinjisub99.workers.dev`

### ② 비밀값(Secret) 넣기

Worker → **Settings → Variables and Secrets → Add** → Type **Secret**

| 이름 | 값 |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API 키 (https://platform.claude.com → API Keys) |
| `APP_TOKEN` | 내가 정하는 **앱 비밀번호** (길고 아무도 모르는 문자열, 예: 단어 4개 이상) |

> `APP_TOKEN` 덕분에 Worker 주소를 누가 알아도 비밀번호 없이는 내 API 키를 쓸 수 없어요.
> 또 Worker는 `https://js-0823.github.io` 에서 온 요청만 받아요 (`wrangler.jsonc` → `ALLOWED_ORIGINS`).

### 2단계 아이폰 테스트

1. Safari로 **https://ai-gudo-cam-api.sinjisub99.workers.dev/health** 열기
   → `{"ok":true,"apiKey":true,"appToken":true}` 이면 서버 준비 완료
2. 홈 화면의 **AI 구도캠** 실행 → 오른쪽 위 **⚙︎** → **앱 비밀번호**에 `APP_TOKEN` 입력
   → **연결 확인** → "연결 성공! 비밀번호도 맞아요 ✅" → **저장**
3. 확인 목록
   - [ ] 아무 장면을 비추고 오른쪽 아래 **AI 분석** → 로딩 표시 후 점수 · 총평 · 구도 · 색감·빛 · 해볼 일 3가지가 한국어로 나온다
   - [ ] 조언대로 폰을 움직이고 다시 **AI 분석** → 점수가 바뀐다
   - [ ] 비밀번호를 틀리게 바꾸면 "앱 비밀번호가 틀렸어요"가 나온다 (확인 후 다시 고쳐두기)
   - [ ] 비행기 모드에서 누르면 연결 오류 메시지가 나온다

문제가 생기면:
- `apiKey:false` / `appToken:false` → ②의 Secret 이름 철자 확인
- "서버의 Anthropic API 키가 올바르지 않아요" → API 키 다시 복사해서 Secret 수정
- 그 외 오류 → Worker → **Logs**(Observability)에서 원인 확인

**요금**: 분석 1번에 이미지 1장 + 짧은 답변 분량의 Anthropic API 사용료가 나와요. Cloudflare Workers는 무료 플랜으로 충분해요.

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
