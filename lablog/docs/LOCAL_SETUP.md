# LabLog AI — 내 컴퓨터에서 새로 시작하기

이 문서 하나만 보고 처음부터 다시 시작할 수 있도록 정리했습니다.
코드 받기 → 내 컴퓨터에서 실행 → **labloger.web.app** 배포 → 휴대폰에서 사용 순서입니다.

> **절대 원칙:** Firebase 프로젝트 `wwpcr-e6fdf` 에는 다른 사이트(wwpcr.web.app 등)가 있습니다.
> 이 저장소는 **`labloger` 사이트에만** 배포하도록 설정되어 있고, 대상이 다르면 배포 스크립트가 스스로 멈춥니다.
> `firebase.json` 의 `"site": "labloger"` 는 바꾸지 마세요.

---

## 0. 지금 상태 한눈에 보기

| 항목 | 상태 |
|---|---|
| 코드 위치 | GitHub `CHOICHI-HWAN/LabLoger`, 브랜치 `claude/lablog-ai-smart-notebook-x8yz3b` (아직 `main` 에 합치지 않음) |
| 웹 앱 | 완성 — 휴대폰 브라우저용, 서버 없이 동작(기기 전용 모드) |
| 연구실 서버(Rust) | 완성 — 여러 기기 동기화가 필요할 때 사용(선택) |
| labloger.web.app | **아직 배포 안 됨** ← 이 문서 3장에서 진행 |
| GitHub 자동 배포 | 키 없이도 테스트만 돌고 배포는 건너뜀(실패 표시 안 남). 원하면 7장 |

**기기 전용 모드란?** Firebase Hosting 은 정적 파일만 올릴 수 있어서, labloger.web.app 에서는 모든 기능이
휴대폰 안에서 동작합니다. 기록·AI 초안·서명·Markdown 출력·감사 로그가 모두 그 휴대폰 브라우저에만 저장되고
외부로 전송되지 않습니다(보안 헤더로 외부 연결 차단). 그래서 **정기 백업이 필수**입니다(4장).

---

## 1. 준비물 (한 번만 설치)

| 프로그램 | 용도 | 설치 확인 |
|---|---|---|
| **Git** | 코드 받기 | `git --version` |
| **Node.js 20 이상** | 테스트·배포 도구 실행 | `node --version` |
| Rust (선택) | 연구실 서버 모드를 쓸 때만 | `cargo --version` |

Mac 에서 없으면:

```bash
xcode-select --install          # Git
brew install node                # Node.js (Homebrew 가 없으면 https://nodejs.org 에서 LTS 설치)
curl https://sh.rustup.rs -sSf | sh   # Rust — 서버 모드가 필요할 때만
```

Windows 는 https://git-scm.com , https://nodejs.org (LTS) 에서 설치하세요. 아래 명령은 **Git Bash** 에서 그대로 실행됩니다.

---

## 2. 코드 받기

```bash
git clone https://github.com/CHOICHI-HWAN/LabLoger.git
cd LabLoger
git checkout claude/lablog-ai-smart-notebook-x8yz3b
```

> 나중에 GitHub 에서 이 브랜치를 `main` 에 합치면(Pull Request → Merge) `git checkout main` 만 하면 됩니다.

이미 받아 둔 적이 있으면 최신으로:

```bash
cd LabLoger
git pull
```

### 내 컴퓨터에서 먼저 열어 보기 (배포 전 확인)

```bash
npx --yes firebase-tools@13 emulators:start --only hosting --project wwpcr-e6fdf
```

브라우저에서 **http://127.0.0.1:5002/?mode=device** 를 엽니다(실제 사이트와 같은 기기 전용 모드).
끝낼 때는 터미널에서 `Ctrl + C`.

> 포트를 5000 이 아닌 5002 로 둔 이유: Mac 은 AirPlay 수신 기능이 5000번 포트를 사용합니다.

---

## 3. labloger.web.app 에 배포하기

### 3-1. Firebase 로그인 (처음 한 번)

```bash
npm install -g firebase-tools
firebase login
```

브라우저가 열리면 **Firebase 프로젝트 소유 Google 계정**으로 로그인 → 허용.
(`npm install -g` 에서 권한 오류가 나면 Mac 은 `sudo npm install -g firebase-tools`)

확인:

```bash
firebase projects:list        # 목록에 wwpcr-e6fdf 가 보이면 OK
```

### 3-2. labloger 사이트 만들기 (처음 한 번)

```bash
firebase hosting:sites:list --project wwpcr-e6fdf
```

목록에 `labloger` 가 **없을 때만**:

```bash
firebase hosting:sites:create labloger --project wwpcr-e6fdf
```

(콘솔로 하려면: Firebase 콘솔 → 프로젝트 `wwpcr-e6fdf` → Hosting → "다른 사이트 추가" → `labloger`)

### 3-3. (권장) 미리보기로 먼저 확인

실제 사이트는 그대로 두고, 7일간 유효한 임시 주소에만 올립니다.

```bash
./scripts/deploy-labloger.sh preview
```

출력에 나오는 `https://labloger--preview-xxxx.web.app` 주소를 휴대폰으로 열어 확인하세요.

### 3-4. 실제 배포

```bash
./scripts/deploy-labloger.sh
```

이 스크립트가 하는 일:
1. `firebase.json` 대상이 `labloger` 인지 확인 — 아니면 **즉시 중단**
2. 테스트 실행
3. `labloger.web.app` 에만 배포

`✅ 완료: https://labloger.web.app` 가 나오면 끝입니다.

> **스크립트 없이 직접 하려면** (Windows PowerShell 등):
> ```bash
> node --test tests/web-draft.test.mjs
> firebase deploy --only hosting --project wwpcr-e6fdf
> ```
> 실행 전에 `firebase.json` 에 `"site": "labloger"` 가 있는지 꼭 확인하세요.
> (PowerShell 에서 테스트 시간대 경고가 나오면 `$env:TZ="Asia/Seoul"` 을 먼저 입력)

### 3-5. 배포 확인

- https://labloger.web.app 이 열리는지
- https://wwpcr.web.app 이 **그대로**인지 (바뀌면 안 됩니다)

---

## 4. 휴대폰에서 사용하기

1. 휴대폰 브라우저(iPhone 은 Safari, Android 는 Chrome)로 **https://labloger.web.app** 접속
2. 공유 버튼 → **홈 화면에 추가** → 앱처럼 실행됨(오프라인에서도 열림)
3. 처음 실행 시 연구자 이름 입력 → **＋ 새 실험** → 아래 큰 버튼으로 사진·음성·메모·측정값 기록
4. 실험이 끝나면 **📝 실험일지 정리** → **✨ AI 초안 생성** → 질문에 답하기 → **✅ 검토 완료·확정** → **⬇ Markdown**

### ⚠ 백업 (꼭 하세요)

기록은 **그 휴대폰 브라우저 안에만** 있습니다. 브라우저 데이터 삭제, 앱 삭제, 기기 변경 시 사라집니다.

- **백업:** ⚙ 설정 → **💾 전체 백업 내려받기** (사진·음성 포함 JSON 파일) → 파일을 NAS·PC 등에 보관
- **복원:** 새 기기에서 ⚙ 설정 → **📂 백업 파일에서 복원**
- 권장: 실험일지를 확정할 때마다, 또는 최소 주 1회

> 실제 기관 연구자료는 개인 NAS 가 아닌 **승인된 저장 환경**에 보관하세요.
> 여러 기기에서 같은 기록을 공유해야 하면 5장의 서버 모드를 사용합니다.

---

## 5. (선택) 연구실 서버 모드 — 여러 기기 동기화

Mac Studio 등 한 대를 서버로 두고 여러 휴대폰의 기록을 모읍니다.

```bash
cd server
cargo run --release                         # → http://127.0.0.1:8080 (이 컴퓨터에서만)
LABLOG_ADDR=0.0.0.0:8080 cargo run --release   # 연구실 내부망에서 접속 허용
```

| 환경변수 | 기본값 | 설명 |
|---|---|---|
| `LABLOG_ADDR` | `127.0.0.1:8080` | 접속 주소 |
| `LABLOG_DATA_DIR` | `./lablog-data` | DB·원본 파일 위치(백업 대상) |
| `LABLOG_TZ_OFFSET` | `+09:00` | 실험일지 시간대 |

- 휴대폰에서 녹음·오프라인 기능을 쓰려면 **HTTPS** 가 필요합니다(Synology 역방향 프록시 등).
- 아직 **로그인 기능이 없으므로 인터넷에 공개하지 마세요.** 연구실 내부망 전용입니다.

---

## 6. 코드를 고친 뒤 다시 배포할 때

```bash
git pull                          # 최신 코드
./scripts/deploy-labloger.sh      # 테스트 → labloger 에만 배포
```

휴대폰 앱은 다음에 열 때 자동으로 새 버전을 받습니다(안 바뀌면 앱을 완전히 닫았다 다시 열기).
기록 데이터는 업데이트해도 유지됩니다.

---

## 7. (선택) GitHub 자동 배포 켜기

로컬에서 배포한다면 필요 없습니다. 켜면 push 할 때마다 자동 배포됩니다.

1. 배포 키 만들기 — 로그인된 터미널(또는 [Cloud Shell](https://console.cloud.google.com/home/dashboard?project=wwpcr-e6fdf&cloudshell=true))에서:
   ```bash
   gcloud config set project wwpcr-e6fdf
   gcloud iam service-accounts create github-labloger-deploy --display-name="GitHub deploy (labloger)"
   SA=github-labloger-deploy@wwpcr-e6fdf.iam.gserviceaccount.com
   gcloud projects add-iam-policy-binding wwpcr-e6fdf --member="serviceAccount:$SA" --role="roles/firebasehosting.admin" --condition=None
   gcloud projects add-iam-policy-binding wwpcr-e6fdf --member="serviceAccount:$SA" --role="roles/serviceusage.apiKeysViewer" --condition=None
   gcloud iam service-accounts keys create key.json --iam-account=$SA
   ```
2. GitHub 저장소 → Settings → Secrets and variables → Actions → New repository secret
   이름 `FIREBASE_SERVICE_ACCOUNT`, 값에 `key.json` 내용 전체
3. `key.json` 삭제 (`rm key.json`) — 이 키는 프로젝트의 **모든** 사이트에 배포할 수 있으므로 GitHub Secret 외에는 보관 금지
4. 워크플로에도 `labloger` 외 사이트로는 배포하지 않는 안전장치가 들어 있습니다.

---

## 8. 문제 해결

| 증상 | 해결 |
|---|---|
| `firebase: command not found` | `npm install -g firebase-tools` 후 터미널 새로 열기. 또는 스크립트가 자동으로 `npx` 사용 |
| `Failed to authenticate` | `firebase login` (이미 했다면 `firebase login --reauth`) |
| `Site ... not found` / `404` | 3-2 의 사이트 만들기 진행 |
| `Permission denied` (403) | 로그인한 Google 계정이 `wwpcr-e6fdf` 의 소유자/편집자인지 확인 |
| `✋ ... 'labloger' 가 아닙니다` | `firebase.json` 의 `"site"` 를 `"labloger"` 로 되돌리기 (`git checkout firebase.json`) |
| `./scripts/deploy-labloger.sh: Permission denied` | `chmod +x scripts/deploy-labloger.sh` 또는 `bash scripts/deploy-labloger.sh` |
| 로컬 미리보기 5002 포트 사용 중 | `firebase.json` 의 `emulators.hosting.port` 를 다른 번호로 |
| 배포했는데 휴대폰에 옛 화면 | 앱을 완전히 종료 후 재실행, 또는 브라우저에서 새로고침 |
| 테스트가 시간 관련으로 실패 | `TZ=Asia/Seoul` 을 붙여 실행(스크립트는 자동 적용) |

---

## 9. 저장소 구조

```
web/                    휴대폰 웹 앱 (Firebase 에 올라가는 폴더는 이것뿐)
  app.js                화면·기록 흐름
  localdb.js            기기 저장소(IndexedDB), 동기화 대기열, 감사 로그
  localapi.js           기기 전용 모드: 초안·리비전·서명·Markdown·백업
  draft.js              AI 초안 생성기(규칙 기반, 서버와 같은 결과)
  sw.js                 오프라인 캐시
server/                 연구실 서버(Rust·Axum·SQLite) — 선택
tests/web-draft.test.mjs  웹 초안 생성기 테스트
scripts/deploy-labloger.sh  안전한 로컬 배포 스크립트
firebase.json, .firebaserc  배포 설정 (site: labloger, project: wwpcr-e6fdf)
docs/PLAN.md            전체 기획안
```

---

## 10. 새 Claude 세션을 시작할 때 붙여넣을 요약

```
LabLog AI(스마트 실험일지) 저장소 CHOICHI-HWAN/LabLoger, 브랜치 claude/lablog-ai-smart-notebook-x8yz3b 입니다.
docs/PLAN.md(기획안)와 docs/LOCAL_SETUP.md(현재 상태·실행·배포)를 먼저 읽어 주세요.

- 1단계 MVP 완료: web/ 은 오프라인 우선 PWA, server/ 는 Rust·Axum·SQLite 서버.
- labloger.web.app(Firebase 프로젝트 wwpcr-e6fdf, 사이트 labloger)에는 기기 전용 모드로 배포.
  같은 프로젝트의 다른 사이트(wwpcr.web.app 등)는 절대 건드리면 안 됨. 배포는 scripts/deploy-labloger.sh 로만.
- AI 초안은 규칙 기반이며 web/draft.js 와 server/src/draft.rs 가 같은 결과를 내야 함(두 테스트 모두 유지).
- 원칙: 원본 보존(수정 대신 철회), 모든 AI 문장에 근거 기록 연결, 모르는 건 질문, 외부 전송 금지.

다음에 할 일: (여기에 적기 — 예: 2단계 OCR/음성인식, 실험 타이머, SOP 연동 등)
```

---

## 11. 다음 단계 (기획안 로드맵 기준)

- **2단계 AI 기록 자동화:** Mac Studio 에서 Whisper.cpp(음성)·PaddleOCR(장비 화면·시약 라벨)·로컬 LLM 연동, PDF/DOCX 출력
- **3단계 지능형 연구노트:** SOP 문서 등록·단계 안내, 자연어 검색, 실험 비교, 시약·장비 DB, 실험 타이머, 바코드
- **4단계 기관용:** 로그인·권한, 검토자 서명, 저장 암호화, 백업 자동화, LIMS·Genome Portal 연동

전자서명·감사 로그는 위변조 **검출**용 장치이며, 공식 전자연구노트로서의 법적·기관별 요건 충족을 보장하지 않습니다.
