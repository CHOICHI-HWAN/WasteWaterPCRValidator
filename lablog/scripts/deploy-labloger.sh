#!/usr/bin/env bash
# labloger.web.app 에만 웹 앱을 배포한다. (같은 프로젝트의 wwpcr.web.app 등 다른 사이트는 건드리지 않음)
#
#   ./scripts/deploy-labloger.sh            실제 사이트(labloger.web.app)에 배포
#   ./scripts/deploy-labloger.sh preview    7일짜리 미리보기 주소에만 배포(실제 사이트는 그대로)
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=wwpcr-e6fdf
SITE=labloger
FIREBASE="npx --yes firebase-tools@13"
command -v firebase >/dev/null 2>&1 && FIREBASE=firebase

# 1) 안전장치: firebase.json 이 labloger 사이트 하나만 가리키는지 확인
site=$(node -e "const h=require('./firebase.json').hosting; console.log(Array.isArray(h) ? 'MULTIPLE' : (h.site || 'MISSING'))")
if [ "$site" != "$SITE" ]; then
  echo "✋ firebase.json 의 hosting.site 가 '$SITE' 가 아닙니다 (현재: $site). 다른 사이트를 덮어쓸 수 있어 중단합니다." >&2
  exit 1
fi
echo "✔ 배포 대상: $SITE.web.app (프로젝트 $PROJECT)"

# 2) 테스트
echo "▶ 테스트 실행"
TZ=Asia/Seoul node --test tests/web-draft.test.mjs

# 3) 배포
if [ "${1:-}" = "preview" ]; then
  $FIREBASE hosting:channel:deploy preview --expires 7d --project "$PROJECT"
else
  $FIREBASE deploy --only hosting --project "$PROJECT" --non-interactive
  echo "✅ 완료: https://$SITE.web.app"
fi
