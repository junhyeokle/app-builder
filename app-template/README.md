# app-template/ — 생성 앱의 뼈대

모든 생성 앱이 여기서 시작한다. Expo (SDK 57) + React Native + Expo Router. 전체 설명은 [../README.md](../README.md).

## 무엇이 들어 있나

| 위치 | 내용 |
|---|---|
| `package.json`, `node_modules/` | 모든 생성 앱이 같이 쓰는 설치 목록. 생성 프로젝트는 이 `node_modules`를 링크로 쓴다 (`generator/lib/scaffold.js`). 앱마다 패키지를 따로 깔 수 없다 |
| `src/ui/`, `assets/ui/` | 플랫폼이 소유한 UI 키트 (부품 55개, 분위기 14개). [src/ui/README.md](src/ui/README.md) |
| `platform-stubs/`, `metro.config.js` | 웹 미리보기에서 깨지는 폰 패키지의 대체물 |
| `platform-entry.js` | 최상위 오류 경계 (열어 보기 검사가 이것을 봄) |
| `src/lib/platform/`, `src/lib/device*.ts` | 플랫폼 도우미, 기기 연결 클라이언트 |
| `src/app/`, `src/contexts/`, `src/components/` | 예전 템플릿 파이프라인용 화면. 새 프리폼 앱은 `src/`를 복사하지 않는다 |
| `app.json`, `eas.json` | 앱 설정과 EAS 빌드 설정. 앱별 `needs`(마이크, 회전 등)는 생성기가 써 넣는다 |

생성기는 플랫폼 파일(UI 키트, 대체물, 도우미)을 모든 프로젝트에 다시 복사하고, 모델이 그 자리에 쓴 것은 버린다.

## 설정

`.env` ([.env.example](.env.example)): 앱 DB(B)의 공개 URL과 anon 키, 이 뼈대 자체를 돌릴 때의 slug. 생성 앱의 `.env`는 생성기가 따로 쓴다.

## 쓰는 법

```sh
npm ci                      # 생성기를 쓰기 전에 한 번
npx tsc --noEmit            # 타입 검사
```

UI 키트 명령은 [src/ui/README.md](src/ui/README.md). Expo와 EAS 사용 규칙은 [AGENTS.md](AGENTS.md).
