# 미리보기 주소 분리 (preview origin)

README에서 옮겨 온 설정 설명이다. 내용은 `platform/lib/preview-origin.ts` 기준 (2026-12-11 확인).

## 왜 필요한가

생성된 앱은 모델이 쓴 JavaScript라서 믿을 수 없다. 플랫폼과 같은 주소(origin)에서 열면 주인의 로그인 쿠키를 읽고 주인 이름으로 플랫폼 API를 부를 수 있다. 그래서 미리보기는 다른 주소에서만 연다.

## 동작

- `PREVIEW_ORIGIN`이 있으면 미리보기는 그 주소의 `/preview/<slug>/<token>/…`에서만 열린다.
- `<token>`은 HMAC 서명 링크(slug + 2시간 만료)다. 플랫폼이 프로젝트 주인에게만 만들어 준다 (`GET /api/projects/<slug>/preview-url`). 작업 화면은 만료 직전에 새로 받고, 그때 미리보기가 한 번 새로 고쳐진다.
- 미리보기 주소는 미리보기 말고는 모든 경로를 거절한다. 플랫폼 주소는 `/preview/*`를 거절한다.
- 대시보드의 "보낼 링크 만들기"도 같은 2시간짜리 링크를 쓴다.

## 환경 변수 (`platform/.env.local`, 서버 전용)

| 이름 | 용도 |
|---|---|
| `PREVIEW_ORIGIN` | 미리보기 주소. 권장: 프로젝트마다 다른 주소가 되도록 첫 호스트 이름 자리에 `{slug}`, 예 `https://{slug}.example-preview.com` (와일드카드 DNS와 `*.example-preview.com` 인증서, 같은 Next.js 서버로 연결). 고정 주소(`https://example-preview.com`)는 모든 미리보기가 브라우저 저장소를 함께 써서, 한 미리보기의 스크립트가 다른 미리보기의 localStorage(생성 앱이 로그인 세션을 두는 곳)를 읽을 수 있다. 개발에서는 허용, 운영에서는 `ALLOW_SHARED_PREVIEW_ORIGIN=1`이 없으면 503. 어느 쪽이든 플랫폼과 **다른 사이트**(등록 도메인이 달라야 함)여야 한다. 플랫폼의 하위 도메인이면 SameSite=Lax 쿠키가 따라붙기 때문이다. 마지막 두 이름표가 같으면 거절한다. |
| `PLATFORM_ORIGIN` | 플랫폼의 공개 주소 (예 `https://app.example.com`). `PREVIEW_ORIGIN`과 함께 필수. 이 주소만 미리보기를 iframe으로 띄울 수 있다 (CSP `frame-ancestors`). |
| `PREVIEW_TOKEN_SECRET` | 32바이트 이상의 무작위 값, hex 또는 base64 (`openssl rand -hex 32`). |
| `ALLOW_SAME_ORIGIN_PREVIEW` | `1`이면 운영에서도 `PREVIEW_ORIGIN` 없이 같은 주소 미리보기를 허용. 쓰지 말 것. |
| `ALLOW_SHARED_PREVIEW_ORIGIN` | `1`이면 운영에서 고정 미리보기 주소를 허용. |

- 값이 하나라도 잘못되면 미리보기는 503을 돌려주고 이유를 로그에 남긴다.
- `PREVIEW_ORIGIN`이 없으면: 개발에서는 경고를 남기고 플랫폼 주소에서 연다. 운영(`NODE_ENV=production`)에서는 `ALLOW_SAME_ORIGIN_PREVIEW=1`이 없으면 503.

## 리버스 프록시

미리보기 주소와 플랫폼 주소는 `Host` 헤더로 구분한다. 프록시는 원래 Host를 그대로 넘겨야 한다 (nginx: `proxy_set_header Host $host;`. nginx 기본값 `$proxy_host`면 모든 미리보기 요청이 404).

## 로컬 개발

플랫폼은 `http://localhost:3000`으로 열고:

- `PLATFORM_ORIGIN=http://localhost:3000`
- `PREVIEW_ORIGIN=http://{slug}.localhost:3000` (브라우저가 `*.localhost`를 내 컴퓨터로 보냄) 또는 고정 `http://127.0.0.1:3000`
- `PREVIEW_TOKEN_SECRET` 하나

## 점검

`node platform/scripts/probe-preview-token.mjs [<생성 프로젝트>/dist]` — 오프라인. 설정 해석, 호스트와 slug 묶기, 토큰 발급·검증, 기본 경로 바꾸기, 헤더.
