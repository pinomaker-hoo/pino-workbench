# Pino Workbench

**Orca용 로컬 API 시나리오 테스터 + 테스트 코드 탐색기.**

Go/Fyne·Flutter 독립 앱을 폐기하고 Orca 플러그인으로 다시 구현했습니다.
별도 Pino 서버·계정·클라우드는 없습니다. HTTP 요청과 테스트 프로세스는 사용자 컴퓨터에서 실행합니다.
UI는 Orca의 격리된 HTML 패널, 실행 엔진은 Node 워커이며 런타임 npm 의존성이 없습니다.

## 기능

- **API**: GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS, URL·헤더·텍스트/JSON 본문, 단일 요청 실행.
- **시나리오**: 요청 추가·삭제·순서 변경, 순차 실행, 응답 JSON 값 추출, 다음 요청에 변수 전달, 실패 시 중단/계속, 취소.
- **검증**: HTTP 상태·JSON 필드·응답 헤더에 `equals`, `exists`, `contains`. 검증이 없으면 2xx를 성공으로 처리합니다.
- **환경**: local/dev/staging 등 사용자 정의 환경, `{{baseUrl}}` 치환, 환경별 로컬 비밀값. 비밀값 > 공유 변수 순서로 적용합니다.
- **Tests**: Jest·Vitest·Go 테스트 파일/케이스 후보 탐색, 소스 보기, 파일·케이스·전체 실행, 실패 케이스 재실행, 실행 중지.
- **결과**: 통과/실패/건너뜀, 실행 시간 막대, 실패의 예상값·실제값과 스택, 소스 줄 표시, 커버리지 막대.
- **공유**: `.pino/collection.json`을 Git에 커밋하거나 JSON으로 가져오기/내보내기. 비밀값과 실행 결과는 이 파일에 저장하지 않습니다.

## 설치

**Orca 1.4.274 이상**이 필요합니다. 사용한 API가 포함된 공개 릴리스 기준으로 최소 버전을 보수적으로 고정했습니다.
2026-11-29 개발 컴퓨터의 Orca 1.4.281에서 배포 패키지 검증·권한 목록 검사를 통과했습니다.
실제 실행 승인은 자동 승인 심사에서 거절되어 사용자 승인 후 진행해야 합니다.

1. 이 저장소를 받은 뒤 `npm run package`로 `dist/pino-workbench`를 만듭니다. 패키징에는 Node만 필요하며 의존성 설치나 컴파일은 필요 없습니다. 개발 폴더의 `node_modules`는 Orca 설치 대상에 포함하지 않습니다.
2. Orca에서 로컬 프로젝트를 연 상태로 플러그인 개발 폴더를 로드합니다.

   ```sh
   orca plugin validate /absolute/path/to/pino-workbenth/dist/pino-workbench --json
   orca plugin dev load /absolute/path/to/pino-workbenth/dist/pino-workbench --json
   ```

3. Orca가 보여주는 권한 검토 화면에서 로컬 코드 실행과 저장소 접근을 승인합니다. 승인 절차는 Orca 버전의 안내를 따르세요.
4. 오른쪽 패널에서 **Pino Workbench**를 열고 **현재 프로젝트** 또는 폴더 경로 입력으로 테스트할 저장소를 연결합니다.

Orca 플러그인은 `trusted-worker` 권한으로 HTTP 요청·프로젝트 파일 읽기/쓰기·로컬 테스트 프로세스 실행을 수행합니다. 프로젝트 연결/탐색/저장만으로 테스트를 실행하지 않습니다. **실행 버튼을 누르면 해당 프로젝트의 테스트 코드와 설정이 실행됩니다.**

Git URL 설치 및 디렉터리 배포는 [공식 가이드](https://github.com/stablyai/orca/blob/v1.4.274/docs/reference/plugin-authoring.md)를 따릅니다. 로컬 커밋과 별개로 GitHub 배포·버전 태그 발행은 수행하지 않았습니다.

## API 사용 예

1. 시나리오를 추가하고 `POST {{baseUrl}}/login`을 작성합니다.
2. 헤더에 `{"Content-Type":"application/json"}`, 본문에 필요한 JSON을 입력합니다. 문자열 변수는 텍스트로 치환되므로 JSON 이스케이프가 필요한 값은 직접 유효한 JSON으로 작성하세요.
3. **응답 추출**에 `{"token":"$.accessToken"}`을 입력합니다.
4. 다음 요청의 헤더에 `{"Authorization":"Bearer {{token}}"}`을 입력합니다.
5. **검증**에 아래 JSON을 입력하고 시나리오를 실행합니다.

   ```json
   [
     { "type": "status", "op": "equals", "value": 200 },
     { "type": "json", "path": "$.data.id", "op": "exists" },
     {
       "type": "header",
       "path": "content-type",
       "op": "contains",
       "value": "application/json"
     }
   ]
   ```

지원 경로: `$.data.id`, `items[0].id`, `$`. 전체 JSONPath 언어는 아닙니다.
추출은 문자열·숫자·불리언만 지원하며 검증을 통과한 단계의 값만 다음 단계로 전달됩니다.
단일 요청 실행 시 다른 요청에서 추출했던 값은 재사용하지 않습니다. 환경에 필요한 값을 설정하거나 전체 시나리오를 실행하세요.

환경 화면의 **공유 변수**는 평문 공유 설정입니다. 토큰·비밀번호는 **로컬 비밀값**에 넣으세요.
로컬 비밀값은 프로젝트의 실제 경로 + 환경별로 구분되며 Orca `secrets` API의 OS 키 저장소 보호를 사용합니다. 보호가 불가능하면 저장을 거부합니다. 평문 대체 저장은 없습니다.
저장된 비밀값, Authorization/Cookie 계열 헤더와 추출한 값은 응답·결과에서 마스킹합니다. 임의의 서버 응답에 포함된 미등록 비밀값까지 자동 판별하지는 않습니다.

## 테스트 코드 UI

- 테스트할 프로젝트에 Jest 또는 Vitest와 해당 프로젝트 의존성이 설치되어 있어야 합니다. 플러그인이 자동 설치하지 않습니다.
- JS 테스트 실행에는 PATH의 `node`가 필요합니다. Node 22 LTS를 권장하며 `PINO_NODE_BINARY`로 실행 파일을 지정할 수 있습니다.
- Go 테스트에는 PATH의 `go`가 필요하며 `go.mod`가 있는 모듈 루트를 연결합니다.
- 탐색은 `.test.*`, `.spec.*`, `__tests__`의 JS/TS 및 `*_test.go`를 읽습니다. 정적인 `it/test` 이름과 Go 최상위 테스트는 **후보**입니다. 설정의 사용자 정의 glob, 매개변수·동적 테스트·중첩 이름은 러너 실행 결과가 정확한 기준입니다.
- Jest/Vitest 후보를 선택하면 이름으로 필터링하므로 같은 이름의 케이스가 함께 실행될 수 있습니다. 실행 결과에서 선택하면 전체 이름을 정확히 매칭합니다.
- Go 파일 선택은 해당 파일에서 찾은 최상위 테스트로 패키지를 필터링합니다. 서브테스트는 실제 실행 후 표시합니다.
- Jest/Vitest는 실행 종료 후 JSON 보고서로 갱신하고, Go는 JSON 이벤트로 케이스별 진행을 갱신합니다. JS 러너 실행 중에는 전체 실행 상태·경과 시간을 표시합니다.
- 커버리지는 실행 시 체크한 경우에만 수집합니다. Vitest는 프로젝트에 맞는 coverage provider가 필요합니다. Go는 패키지별 statement coverage입니다.
- 컴파일·초기화 오류와 보고서 누락은 성공으로 처리하지 않습니다. 초기화 오류의 재실행은 전체/파일 실행을 사용하세요.
- 코드 열기는 연결 폴더가 Orca의 로컬 workspace로 등록된 경우 가능합니다. 패널에서는 줄 번호와 주변 코드를 보여주며 Orca 에디터는 해당 파일을 엽니다.

## 범위와 제한

- Windows/macOS를 대상으로 한 Node 기반 구현입니다. macOS에서 실제 테스트 러너와 Chromium UI를 검증했고 Windows CI를 구성했습니다. Windows 및 최신 Orca 안에서의 실동작은 별도 확인이 필요합니다.
- HTTP만 지원합니다. multipart 파일 업로드, WebSocket/gRPC, Postman Collection 포맷 호환, pre-request 스크립트, 브라우저 OAuth UI는 포함하지 않습니다.
- HTTP redirect는 따라가지 않습니다. TLS 검증을 끄지 않습니다. 응답 최대 1 MB, 요청 제한 시간 100–120,000 ms입니다. 결과 미리보기는 2,000자, 상세 응답은 최대 16,000자입니다.
- 테스트 실행은 120초 제한, 프로세스 출력 최대 8 MB입니다. 취소 시 macOS 프로세스 그룹 또는 Windows `taskkill /T`로 자식 프로세스도 종료합니다.
- Orca 요청 크기 제한에 맞춰 컬렉션은 **40 KiB**, 결과 목록은 처음 **500개 케이스**를 표시합니다. 큰 프로젝트는 파일별로 실행하세요. 큰 탐색 결과는 오류와 함께 더 작은 루트 선택을 안내합니다.
- 결과는 메모리에 최근 5회만 유지합니다. 앱/워커 재시작 시 사라집니다. 비밀값은 별도 보관되며 환경 삭제가 비밀값을 자동 삭제하지는 않습니다. 먼저 비밀값 목록에서 삭제하세요.
- 프로젝트 루트 아래의 파일만 다루고 바깥을 향하는 심볼릭 링크를 거부합니다. 저장 시 파일 해시로 외부 변경을 감지하며, 충돌 시 프로젝트를 다시 연결해서 최신 내용을 불러옵니다.
- 이전 독립 앱 데이터/설정을 자동 변환하거나 삭제하지 않습니다.

## 개발 및 검증

```sh
npm ci
npm run check
npm test
npx playwright install chromium
npm run test:ui
```

`npm test`는 localhost 서버, 실제 Jest 29.7·Vitest 2.1 및 Go 러너를 이용합니다. UI 테스트는 실제 HTML 패널과 실제 워커를 연결하고 **Orca 호스트의 저장소/키체인/에디터 경계만 테스트 어댑터로 대체**합니다. 실제 사용자 비밀값을 사용하지 않습니다.

`artifacts/`에 API/Tests light·dark 및 작은 화면 캡처가 생성됩니다. 전체 검증 범위는 [QA 기록](docs/QA.md)을 참고하세요.

```
src/core/     요청 실행, 모델 검증, 프로젝트 저장, 프로세스 제어
src/tests/    파일 탐색, Jest/Vitest/Go 결과 정규화
src/worker.mjs  Orca 호스트·비밀값·실행 작업 관리
ui/           네트워크 없는 격리 패널
scripts/      공식 스키마 검사, 실제 워커 연결 UI 검증
```

MIT. Orca는 별도 프로젝트이며 이 플러그인은 공식 Orca 제품이 아닙니다.

## 브랜드와 디자인 시스템

[새 로고 PNG](assets/brand/pino-mark.png) · [디자인 시스템 카탈로그](ui/design-system.html) · [토큰·컴포넌트 규칙](docs/DESIGN_SYSTEM.md)

카탈로그는 브라우저에서 직접 열 수 있습니다. 실제 앱과 색상·서체·버튼·상태 컴포넌트를 공유하며 Light/Dark/System 전환을 지원합니다. 로고 생성 프롬프트와 사용 규칙은 `assets/brand/README.md`에 보관합니다.
