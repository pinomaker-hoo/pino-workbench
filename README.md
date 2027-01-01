<div align="center">
  <img src="assets/brand/pino-mark.png" width="96" height="96" alt="Pino Workbench logo" />
  <h1>Pino Workbench</h1>
  <p><strong>API를 호출하고, 시나리오를 연결하고, 테스트를 한눈에.</strong></p>
  <p>Orca 안에서 사용하는 로컬 API 테스터와 테스트 코드 탐색기.</p>
  <p>
    <a href="https://github.com/pinomaker-hoo/pino-workbench/actions/workflows/check.yml"><img src="https://github.com/pinomaker-hoo/pino-workbench/actions/workflows/check.yml/badge.svg" alt="Plugin checks" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-275FE1" alt="MIT license" /></a>
    <img src="https://img.shields.io/badge/Orca-1.4.274%2B-275FE1" alt="Requires Orca 1.4.274 or later" />
  </p>
  <p><a href="#빠른-시작">빠른 시작</a> · <a href="docs/USAGE.md">사용 가이드</a> · <a href="docs/DESIGN_SYSTEM.md">디자인 시스템</a> · <a href="docs/QA.md">검증 기록</a></p>
</div>

---

**내 프로젝트에서 바로 실행하고, 필요한 설정만 Git으로 공유하세요.**
별도의 Pino 계정이나 서버 없이 HTTP 요청과 테스트 프로세스가 내 컴퓨터에서 실행됩니다.
실제 API를 호출할 때는 지정한 서버와 통신합니다.

| API Workbench                                | Test Explorer                    |
| -------------------------------------------- | -------------------------------- |
| 단일 요청과 순차 시나리오 실행               | Jest · Vitest · Go 테스트 탐색   |
| 환경변수와 로컬 비밀값                       | 파일 · 케이스 · 전체 실행        |
| 응답에서 토큰·ID 추출                        | 실패 케이스 재실행 · 중지        |
| 상태 코드·JSON·헤더 검증                     | 예상값/실제값 · 로그 · 실행 시간 |
| 시나리오 + 실행 결과 내보내기(JSON·Markdown) | 커버리지 결과 시각화             |

<table>
  <tr>
    <td width="50%"><img src="docs/images/api.png" alt="API 시나리오 편집과 요청별 검증 결과" /></td>
    <td width="50%"><img src="docs/images/tests.png" alt="테스트 트리와 실패한 테스트의 예상값·실제값 비교" /></td>
  </tr>
  <tr><td align="center">API · 요청에서 시나리오까지</td><td align="center">Tests · 실패 원인까지 한 화면에서</td></tr>
</table>

<sub>화면은 로컬 테스트 fixture로 검증한 UI입니다. 실제 회사 데이터나 인증정보를 사용하지 않습니다.</sub>

## 빠른 시작

**필요한 도구:** Orca **1.4.274+**, Node.js **18.19+**, Git.
Jest/Vitest 실행 시 프로젝트 의존성과 PATH의 `node`, Go 테스트 실행 시 PATH의 `go`가 필요합니다.

```sh
git clone https://github.com/pinomaker-hoo/pino-workbench.git
cd pino-workbench
npm run package
orca plugin validate ./dist/pino-workbench --json
orca plugin dev load ./dist/pino-workbench --json
```

패키징은 Node 내장 기능만 사용하므로 **사용을 위한 `npm install`은 필요 없습니다.**
`dist/pino-workbench`에는 실행에 필요한 파일만 들어갑니다.

처음 로드할 때 Orca가 권한 목록과 승인 지문을 표시합니다. 내용을 확인한 뒤,
**Orca가 출력한 `--approve` 명령**으로 승인하세요. 지문은 설치 대상마다 다르므로 복사해 공유하지 않습니다.

```sh
orca plugin open local.pino-workbench --panel workbench --json
```

이제 오른쪽 **Pino Workbench** 패널에서 **현재 프로젝트**를 누르거나 폴더 경로를 입력하면 됩니다.

> 개발 폴더 전체가 아닌 `dist/pino-workbench`를 로드하세요. `node_modules`의 심볼릭 링크는 설치 검사에서 거부될 수 있습니다.

업데이트할 때는 `git pull` → `npm run package` → `orca plugin dev reload ./dist/pino-workbench --json` 순서로 진행합니다.

## 하나의 흐름으로 테스트하기

```text
로그인  →  토큰 추출  →  주문 생성  →  주문 조회  →  응답 검증
                  {{token}}          {{orderId}}
```

1. **환경변수**에서 `baseUrl`을 설정합니다. 토큰·비밀번호는 **로컬 비밀값**에 저장합니다.
2. **API**에서 시나리오와 요청을 만들고 URL에 `{{baseUrl}}/orders`처럼 변수를 사용합니다.
3. 응답 추출에 `{"orderId":"$.data.id"}`를 설정하면 다음 요청에서 `{{orderId}}`를 사용할 수 있습니다.
4. **Tests**에서는 러너를 선택하고 테스트를 탐색한 뒤 전체 또는 원하는 케이스만 실행합니다.

검증 문법, 테스트 탐색 방식, 커버리지 설정은 [사용 가이드](docs/USAGE.md)에 정리했습니다.

## 로컬 저장과 공유

| 데이터                      | 저장 위치                                        | Git 공유 |
| --------------------------- | ------------------------------------------------ | -------- |
| 요청·시나리오·일반 환경변수 | 프로젝트의 `.pino/collection.json`               | 가능     |
| 토큰·비밀번호               | Orca의 OS 키 저장소로 보호되는 비밀 저장소       | 제외     |
| 실행 결과                   | 워커 메모리(API 20회, 테스트 5회), 직접 내보내기 | 제외     |

설정 저장·테스트 탐색만으로 요청이나 테스트를 실행하지 않습니다.
**실행 버튼을 누르면** 실제 API 요청 또는 프로젝트의 테스트 코드가 실행됩니다.
플러그인은 이를 위해 `trusted-worker`, 자체 저장소·비밀 저장소, workspace 읽기/쓰기 권한을 사용합니다.

## 디자인 시스템

새 Pino 마크, 라이트/다크 색상 토큰, 타이포그래피, 간격, 폼·버튼·상태·결과 컴포넌트를 제공합니다.
카탈로그와 실제 앱이 같은 스타일 파일을 사용합니다.

- [로고 PNG](assets/brand/pino-mark.png) · [브랜드 사용 규칙](assets/brand/README.md)
- [디자인 시스템 규격](docs/DESIGN_SYSTEM.md)
- **인터랙티브 카탈로그:** 내려받은 `ui/design-system.html`을 브라우저에서 열기

## 개발

```sh
npm ci
npm run check
npm test
npx playwright install chromium
npm run test:ui
```

이미 로드·승인한 Orca에서 실제 워커 통합을 확인하려면 `npm run test:orca`를 실행합니다.
임시 프로젝트·localhost 서버·가짜 비밀값을 사용하고 테스트가 끝나면 정리합니다.

```text
src/core/      API 실행 · 변수 · 파일 저장 · 프로세스 제어
src/tests/     테스트 탐색 · Jest/Vitest/Go 러너
src/worker.mjs Orca 연결 · 비밀값 · 실행 작업 관리
ui/design/    공통 토큰 · 컴포넌트 · 카탈로그
scripts/      패키징 · 검증 · UI/Orca 통합 테스트
```

## 지원 범위

macOS Orca **1.4.281**에서 실제 패널·HTTP 시나리오·암호화 비밀값·Jest 실행을 검증했습니다.
Windows/macOS CI는 실제 러너와 브라우저 UI를 검사합니다. Windows Orca GUI 실동작은 별도 확인 대상입니다.

현재 버전은 HTTP 요청, 텍스트/JSON 본문, 자체 시나리오 JSON을 지원합니다.
Postman 포맷 가져오기, multipart 파일 업로드, WebSocket/gRPC, OAuth 로그인 UI는 포함하지 않습니다.
컬렉션은 512 KiB, 응답은 1 MB, 테스트 결과 목록은 최대 500개이며 더 큰 작업은 나눠 실행하세요.
전체 제한과 검증 근거는 [사용 가이드](docs/USAGE.md#범위와-제한)와 [QA 기록](docs/QA.md)에 있습니다.

---

[MIT License](LICENSE) · [문제 신고](https://github.com/pinomaker-hoo/pino-workbench/issues)

Pino Workbench는 독립적인 오픈소스 플러그인이며 Orca 공식 제품이 아닙니다.
