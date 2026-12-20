# AI 구도캠 📷

아이폰 Safari에서 **홈 화면에 추가**해서 쓰는 나만의 AI 구도 카메라(PWA)입니다.
찍은 뒤 고치는 앱이 아니라, **찍기 전에** 더 좋은 구도를 알려주는 카메라예요.

| 기능 | 설명 |
|---|---|
| 🧭 구도 카탈로그 | 14가지 구도(삼분할·중앙·대칭·십자·대각선·삼각형·황금비·황금나선·방사형·소실점·프레임·L자·S자 곡선·여백) 가이드 선 + 설명·추천 장면 |
| 🤖 자동 AI 가이드 | 버튼 없이, 카메라를 켜고 폰을 잠깐 멈추면 AI가 장면을 읽고 4가지를 바로 안내: **구도선 · 주인공 배치 · 줌 · 한 줄 조언** |
| 🎯 위치 안내 | 주인공에 **흰 점**, 가야 할 자리에 **민트 원**. 폰을 움직이면 점이 실시간으로 따라가고, 원에 들어가면 **✓ 여기서 찍으세요!** |
| 🔭 렌즈·줌 | **0.5× 초광각 / 1× / 망원** 버튼 (기기에 있는 렌즈만), 지원하면 두 손가락으로 확대·축소 |
| 💸 요금 아끼기 | 장면이 바뀌고 폰이 멈췄을 때만 분석. 같은 장면, 주인공을 따라가는 중에는 다시 보내지 않음. 오른쪽 아래 **AI** 버튼으로 켜고 끄기 |
| 📏 수평계 | 기울기 표시, 0~1°에서 민트색 |
| ⭐ AI 사진 평가 | 찍은 사진의 점수·사용된 구도·좋은 점·개선점 |
| 🗂️ 포트폴리오 | 찍은 사진과 점수를 앱 안에 보관, 평균/최고 점수 |
| 🏆 주간 챌린지 | 매주 바뀌는 구도로 70점 이상 3장 찍기 |

API 키는 **Cloudflare Worker의 Secret에만** 저장돼요 (폰·GitHub에는 없음).

```
index.html, style.css     화면 (어두운 초록빛 검정 + 민트 그린)
js/app.js                 카메라, 수평계, 카탈로그, 촬영, 포트폴리오, 챌린지
js/patterns.js            14가지 구도 정의와 가이드 선
js/ai.js                  자동 AI 가이드(장면 변화 감지·배치·줌·조언), 사진 평가, 설정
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
   - [ ] 폰을 좌우로 기울이면 가운데 선이 따라 돌고, **0~1°에서 민트색**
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
   - [ ] 카메라가 켜지고 폰을 잠깐 멈추면 아래 조언 띠에 한 줄 안내와 점수가 뜨고, 구도 버튼에 `AI 추천` 표시
   - [ ] 주인공에 흰 점, 목표에 민트 원이 보이고, 폰을 움직이면 점이 따라가다 원에 들어가면 ✓ 가 뜬다
   - [ ] 안내 배너를 누르면 추천 구도 이유, 구도·색감 조언, 할 일 3가지가 나온다
   - [ ] 오른쪽 아래 **AI** 버튼으로 가이드를 끄면 더 이상 분석하지 않는다 (요금 0)
   - [ ] 사진을 찍고 **AI 평가** → 점수·구도·좋은 점·개선점 → 포트폴리오에 점수 표시
   - [ ] 챌린지 구도로 찍어 70점 이상이면 챌린지 진행도가 올라간다
   - [ ] 비밀번호를 틀리게 바꾸면 "앱 비밀번호가 틀렸어요" (확인 후 다시 고쳐두기)

문제가 생기면:
- `apiKey:false` / `appToken:false` → ②의 Secret 이름 철자 확인
- "서버의 Anthropic API 키가 올바르지 않아요" → API 키 다시 복사해서 Secret 수정
- 그 외 오류 → Worker → **Logs**(Observability)에서 원인 확인

**요금**: AI 모델은 **Claude Haiku 5.5** 라서 자동 가이드 1번에 약 0.5원이에요. 장면이 바뀔 때만 분석해서 10분 촬영에 보통 수십 번, 몇십 원 정도예요. Anthropic 콘솔에서 월 사용 한도를 정해두면 더 안심이에요.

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
