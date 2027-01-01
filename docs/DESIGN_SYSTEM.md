# Pino Design System 1.0

Pino의 API 요청·테스트 탐색·결과 화면이 같은 시각 언어를 사용하도록 만든
실제 코드 기반 디자인 시스템입니다. [인터랙티브 카탈로그](../ui/design-system.html)는
앱과 **같은 CSS 파일**을 사용하며 색상·서체·간격·컨트롤·상태·데이터 표시를 확인할 수 있습니다.
`ui/design-system.html`을 브라우저에서 열어 Light / Dark / System을 전환하세요.

## 방향과 브랜드

조용한 중립 배경, 선명한 파란 실행 버튼, 읽기 쉬운 한국어, 의미가 분명한 결과 상태를 사용합니다.
새 로고는 곡선형 P와 민트 실행 화살표입니다. [PNG 원본](../assets/brand/pino-mark.png),
[생성 기록·사용 규칙](../assets/brand/README.md)을 포함했습니다.
로고의 민트색은 브랜드 포인트이고, 테스트 성공을 나타내는 색은 별도의 접근성용 semantic token입니다.

- 헤더 마크: 44 × 44px. 로고와 텍스트 사이: 12px.
- 최소 표시 크기: 24px. 비율 고정, 배경 투명도 유지.
- 로고 둘레에 최소 표시 크기의 25% 여백을 둡니다. 이미지 내부 여백을 포함할 수 있습니다.
- 마크를 늘이거나 자르거나 임의로 재색칠하지 않습니다.
- 워드마크는 시스템 서체로 렌더링해 작은 크기에서도 글자가 선명하도록 합니다.

## 구조와 의존성

| 계층            | 파일                                            | 책임                                                  |
| --------------- | ----------------------------------------------- | ----------------------------------------------------- |
| Foundations     | `ui/design/tokens.css`                          | 색상·서체·간격·반경·높이·모션의 단일 기준             |
| Components      | `ui/design/components.css`                      | 버튼, 폼, 탭, 배지, 상태, 통계, 진행률, 코드, 빈 상태 |
| Feature layouts | `ui/style.css`                                  | API·Tests·환경 화면 배치와 반응형 레이아웃            |
| Catalog         | `ui/design-system.html`, `ui/design/specimen.*` | 실제 컴포넌트 사용 예와 테마·키보드 상호작용          |
| Application     | `ui/index.html`, `ui/app.mjs`                   | 데이터 바인딩과 사용자 동작                           |

기능 CSS에서 색상값을 새로 만들지 말고 semantic token을 사용합니다.
기존 `--bg`, `--fg`, `--accent` 등은 semantic token을 가리키는 호환 별칭입니다.
카탈로그 전용 스타일은 `specimen.css`에만 두며 앱으로 가져오지 않습니다.

```css
.request-card {
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}
```

## 색상

| 역할                   | 토큰                                      | 사용                         |
| ---------------------- | ----------------------------------------- | ---------------------------- |
| Canvas / Surface       | `--color-canvas`, `--color-surface`       | 작업 배경 / 편집·카드 표면   |
| Text / Muted           | `--color-text`, `--color-muted`           | 본문 / 보조 설명             |
| Action / On action     | `--color-action`, `--color-on-action`     | 중요한 실행 버튼 / 버튼 글자 |
| Accent / Selection     | `--color-accent`, `--color-selection`     | 선택 상태·링크 / 선택 배경   |
| Success / Danger       | `--color-success`, `--color-danger`       | 통과 / 실패 텍스트           |
| Success bg / Danger bg | `--color-success-bg`, `--color-danger-bg` | 결과 배지·알림 배경          |
| Warning / Focus        | `--color-warning`, `--color-focus`        | 주의 / 키보드 포커스         |

밝은 테마와 어두운 테마를 CSS `light-dark()`로 정의합니다. Orca 배경·전경 변수가 있으면
이를 사용하고, 없으면 Pino 기본값을 사용합니다. Orca theme 이벤트는 명시적인 color-scheme을 설정합니다.
브랜드 파랑과 버튼 배경은 같은 역할이 아닙니다. 버튼은 흰 글자 대비를 위해 더 짙은 파랑을 사용합니다.

카탈로그 테스트는 두 테마에서 본문·보조 글자·primary 버튼·성공·실패 배지의 대비 **4.5:1 이상**을 검사합니다.
이 검사는 Pino 기본 팔레트 기준이며 임의의 Orca 사용자 테마나 전체 WCAG 준수 인증을 의미하지 않습니다.

## 타이포그래피와 크기

외부 폰트 다운로드 없이 OS 한국어 폴백과 시스템 서체를 사용합니다.
코드는 `ui-monospace`, `SFMono-Regular`, `Consolas`로 표시합니다.

| 역할          | 크기 | 토큰             |
| ------------- | ---- | ---------------- |
| Display       | 32px | `--text-display` |
| Metric        | 24px | `--text-metric`  |
| Section title | 18px | `--text-title`   |
| Label         | 14px | `--text-label`   |
| Body          | 13px | `--text-body`    |
| Code / small  | 12px | `--text-small`   |
| Caption       | 11px | `--text-caption` |

본문 행간 1.55, 코드 1.7. 숫자 통계에는 tabular numerals를 사용합니다.
간격은 `space-1/2/3/4/5/6/8/10` = 4/8/12/16/20/24/32/40px입니다.
반경은 small 6, control 8, card 12, hero 20px. 일반 컨트롤 최소 높이는 36px입니다.

## 상태와 컴포넌트 규칙

- Primary는 한 행동 영역의 주요 실행에 사용합니다. 보조 행동은 기본 버튼 또는 subtle, 파괴적 행동은 danger입니다.
- Hover는 활성 버튼에만 적용합니다. Disabled는 클릭을 막고 시각적으로 구분합니다.
- 키보드 포커스: 2px outline + 2px offset. 링크·summary에도 표시합니다.
- 실패 입력에는 `aria-invalid`와 연결된 설명을 제공합니다. 단순한 빨간 테두리만으로 오류를 알리지 않습니다.
- 통과/실패/건너뜀/실행 중/중지는 텍스트와 기호를 함께 사용합니다.
- 로딩 중 상태는 실제 작업에 연결하며, 저장·프로젝트 전환을 잠그되 중지를 유지합니다.
- 잘못된 JSON은 입력을 보존하고 저장을 막습니다. 저장 성공만으로 실행 성공을 표시하지 않습니다.
- 결과는 숫자 요약 → 상태 비율 → 케이스 → 예상값/실제값 → 로그 순서로 읽힙니다.
- 파괴적 행동과 변경사항 폐기는 `dialog`로 확인하고 취소 버튼에 먼저 포커스합니다. 브라우저 `confirm()`은 사용하지 않습니다.
- 자주 쓰지 않는 행동은 `.menu`에 모읍니다. Escape와 바깥 클릭으로 닫습니다.
- 키/값 입력은 `.kv`를 사용하며 JSON 편집으로 전환할 수 있어야 합니다.
- 사용할 수 없는 행동은 비활성화하고, 오래 걸리는 버튼은 `aria-busy`와 진행 문구를 표시합니다.
- 빈 상태는 무엇이 없는지와 다음 행동을 함께 설명합니다.
- 모션은 120ms 색상 전환만 사용하며 `prefers-reduced-motion`에서 비활성화합니다.

## 반응형과 검증

720px 아래에서는 편집 필드를 쌓고, 480px 아래에서는 탐색기를 편집기 위에 배치합니다.
360px까지 페이지 전체 가로 스크롤 없이 사용할 수 있어야 하며, 긴 로그는 자체 영역에서 스크롤합니다.
카탈로그는 2열/1열, 색상 견본은 4열/2열로 바뀝니다.

`npm run test:ui`는 실제 앱 흐름과 함께 로고 로딩, 테마 전환, 탭 방향키, 버튼 피드백,
색상 대비와 360px 레이아웃을 확인하고 `artifacts/design-system-light.png`,
`artifacts/design-system-dark.png`를 생성합니다. Orca 호스트 경계는 테스트 어댑터로 대체합니다.
