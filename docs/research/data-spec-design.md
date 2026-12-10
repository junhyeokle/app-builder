# 앱 데이터 설계서와 컴파일러 (A안 구현 설계, 2026-12-06)

> **현재 상태 (2026-12-11)** — 아래 "아무것도 적용하지 않았다"는 작성 당시 이야기다. 지금은 코드가 있다: `generator/lib/data-spec/` (검사기, 컴파일러, TypeScript 생성, M0~M2), 생성 과정 연결은 `generator/lib/shared-data/`. 모델이 쓰는 양식은 일부만 허용된다 (`spec-writer.js`: 승인 가입, 코드로 역할, 서버 동작, 파일 칸 등은 닫힘). 앱 DB용 `generator/apps-db/migrations/2026-12-07_app_data_v2.sql`의 머리말은 "DRAFT - NOT APPLIED"이고, 실제 B 적용 여부는 확인 안 됨. 본문은 기록으로 두었다.

상태: 구현용 설계다. 코드와 DB에는 아무것도 적용하지 않았다.

**2026-12-07 갱신:** 그날 정한 소유자 결정은 `owner-decisions-2026-12-07.md`에 있고, 이 문서와 다르면 그쪽이 우선한다.

**전제(소유자 결정, 2026-12-06, 다시 열지 않음)**
- 만들기·시험 중인 앱은 공유 DB에 산다. 모델은 SQL을 쓰지 않는다. 모델은 타입이 정해진 설계서를 채우고, 플랫폼 코드가 그것을 컴파일한다.
- 공개하는 앱은 자기 Supabase 프로젝트로 간다(B).
- 크리에이터가 떠나도 앱은 계속 동작해야 한다(넘겨주기 + 유지 요금제). 이전과 넘겨주기 **기능**은 나중에 만들지만, 지금 만드는 것이 그것을 어렵게 하면 안 된다.
- 생성은 사용자 요청 하나다. 큰 앱은 안에서 병렬 호출로 쓴다.

**근거**:
- `scratchpad/isolation-options.md`
- 보안 검토 `scratchpad/review-wall.md`(X1~X10)
- 작성자 보고 `scratchpad/wall-stage1-2-report.md`
- 벽 설계 `docs/research/shared-data-design.md`(E: 전달 전 접근 검증, D: 보드)
- 무거운 앱 시험 `scratchpad/heavy/prompts/*.txt`
- 시험 장치 `generator/apps-db/harness/`

확인하지 않은 것은 **[미확인]**으로 표시했다.

---

## 한눈에

- **모델이 내는 것**: 앱 데이터 설계서(JSON) 하나. 스키마로 제한된 출력으로 받는다. 보드의 `access` 항목이 설계서의 `access`와 같은 것이다. 정책과 전달 전 시험이 모두 여기서 나온다.
- **플랫폼이 만드는 것**:
  - 컴파일러가 표, 제약, 정책, 플랫폼 트리거(서버가 정하는 값, 상태 전환, 칸 제한, 횟수 제한, 자동화 대기열), 집계 뷰를 만든다.
  - 모델이 쓴 "서버 동작"은 `BEGIN ATOMIC` 본문만 받고, 파싱 트리의 허용 목록으로 검사한다.
  - 자동화와 예약은 중계에서 돈다.
- **없는 것**: 모델이 쓴 트리거, plpgsql, 문자열 본문 함수, 규칙, 확장, 뷰 정의, 동적 SQL. 앱 세션도 없다. DDL은 플랫폼 연결로만 적용한다.
- **신원**:
  - 앱은 중계의 토큰 교환으로 **앱 이름이 들어간 토큰**(`app = P`)을 받는다. 벽은 "이 토큰의 앱 = P"와 "이 사람이 P의 명단에 있음"을 함께 본다.
  - 웹은 `Origin`으로 앱을 확인한다.
  - APK는 확인할 수 없다. 그래서 **공개 전 앱은 사용자 20명(크리에이터 포함)이 상한**이다.
- **가장 큰 표현 한계**: 조건 분기와 반복이 있는 서버 로직. 허용된 SQL 표준 본문은 `IF`·반복·예외 처리를 못 하고, 바깥 호출도 못 한다. 그런 로직은 "실패하면 멈춤" 보조 함수와 제약으로 바꿔 쓰거나, 중계의 자동화로 가거나, 공개(B) 뒤로 간다(G절).
- **첫 목표**: 동아리 게시판(초대 코드 가입, 회장 역할, 글·댓글, 작성자만 수정, 회장은 아무 글 삭제)을 손으로 쓴 설계서로 컴파일해서, 로컬 시험 장치에서 접근 시험과 검토자 공격 회귀 시험을 모두 통과시킨다. 0원.

---

## A. 설계서 형식

### A-1. 최상위

```ts
type AppDataSpec = {
  specVersion: 1;
  app: string;                 // 접두사 P. 플랫폼이 채움, 모델은 바꾸지 못함
  roles: Role[];               // 앱이 정한 역할(이름과 수는 자유)
  join: Join;                  // 명단에 들어오는 방법
  tables: Table[];
  access: AccessLine[];        // 보드의 "누가 무엇을 할 수 있나". 정책과 시험의 유일한 원천
  transitions?: Transition[];  // 상태 칸의 허용 전환
  limits?: Limit[];            // 사람당 기간당 횟수
  derived?: Derived[];         // 집계와 계산 값
  actions?: Action[];          // 서버 동작(BEGIN ATOMIC)
  automations?: Automation[];  // 사건 → 동작 (중계 실행)
  schedules?: Schedule[];      // 시각 → 동작 (중계 실행)
  realtime?: string[];         // 실시간 반영할 표
  files?: FileSlot[];          // 파일 칸 (플랫폼 서비스 저장소와 연결)
};
```

### A-2. 역할과 가입

```ts
type Role = {
  name: string;                // "owner", "staff", "회장" … (식별자 규칙: [a-z][a-z0-9_]{0,30}, 표시 이름은 label)
  label: string;
  grantedBy: { code: true } | { role: string } | { firstMember: true };
                               // 관리자 코드(플랫폼 코드 부품) / 그 역할을 가진 사람이 줌 / 첫 가입자
  max?: number;                // 예: owner 1명
};
type Join =
  | { method: 'anyone' }
  | { method: 'invite_code' }                    // 플랫폼 코드 부품(해시, 기한, 시도 제한)
  | { method: 'approval'; approverRole: string } // 신청 → 그 역할이 승인
  | { method: 'email_domain'; domains: string[] };
```

`P.admit` 같은 앱 함수는 없어졌다(벽 설계 A-4의 모델 작성 규칙 함수를 대신함). 가입 규칙은 이 네 가지의 조합으로 플랫폼 함수가 처리한다. 이 넷 밖의 가입 방식은 G절을 따른다.

### A-3. 표와 열

```ts
type Table = {
  name: string;                // 실제 이름은 P__name
  label: string;
  columns: Column[];           // id(uuid pk)와 created_at은 항상 자동으로 들어감
  owner?: string;              // "작성자" 칸 이름. 서버가 uid로 채움
  group?: { column: string; membersTable: string; memberColumn: string; groupColumn: string };
                               // 이 줄이 속한 그룹(가계부, 스터디 그룹, 대화방)
  unique?: string[][];
  checks?: Check[];            // 단일 줄 조건
  public?: 'read' | 'none';    // 로그인 없이 읽기(인터넷의 누구나)
  softDelete?: boolean;        // 실시간 표는 기본 true(삭제 이벤트 누설 방지, F-6)
};
type Column = {
  name: string; label: string;
  type: 'text' | 'int' | 'money' | 'numeric' | 'bool' | 'date' | 'timestamp'
      | 'enum' | 'user' | 'ref' | 'geo' | 'file';
  max?: number;                // text 길이, 기본 2000
  values?: string[];           // enum
  ref?: { table: string; onDelete: 'cascade' | 'set_null' | 'restrict' };
  userOnDelete?: 'cascade' | 'set_null';  // user 칸: 계정이 지워지면
  required?: boolean;
  default?: Literal;           // 상수만. 함수 호출 기본값은 없음
  serverSet?: ServerSet;       // 화면이 보낸 값을 덮어씀
};
type ServerSet =
  | { kind: 'uid' } | { kind: 'now' } | { kind: 'now_on_update' }
  | { kind: 'copy'; from: { table: string; via: string; column: string } }   // 예: 주문 줄의 단가 = 메뉴.가격
  | { kind: 'action_only' };   // 서버 동작만 쓸 수 있음(코인, 스탬프 수)
type Check =
  | { kind: 'range'; column: string; min?: number; max?: number }
  | { kind: 'not_negative'; column: string }
  | { kind: 'compare'; left: string; op: '<' | '<=' | '=' | '<>' | '>=' | '>'; right: string | Literal }
  | { kind: 'required_if'; column: string; when: { column: string; equals: Literal } };
```

`money`는 원 단위 `bigint`다. `geo`는 `lat double precision, lng double precision` 두 칸이 된다.

### A-4. 접근 진술서 (단일 원천)

벽 설계 E-1의 문법을 그대로 쓴다. 다만 `which`는 **허용된 조건 모양의 조합**이다.

```ts
type AccessLine = {
  who: 'anyone' | 'member' | { role: string } | 'nobody';
  can: ('read' | 'create' | 'update' | 'delete')[];
  what: string;                       // 표 이름
  which: Which;                       // 어느 줄
  fields?: string[];                  // update 가능한 칸(없으면 서버가 정하는 칸 빼고 전부)
  text: string;                       // 보드의 쉬운 문장
  source: 'user' | 'confirmed' | 'ai';
};
type Which =
  | { all: true }
  | { own: true }                                   // 작성자 = 나
  | { field: string; equals: Literal | '$me' }      // 상태 = '판매중', 받는사람 = 나
  | { fieldIn: string; values: Literal[] }
  | { member: true }                                // 이 줄의 그룹에 내가 속함
  | { participant: string[] }                       // 나 ∈ (판매자, 구매자)
  | { parent: string; via: string; which: Which }   // 외래 키 부모 줄이 조건을 만족(한 단계)
  | { notBlocked: { table: string; blocker: string; blocked: string; rowUser: string } }
  | { and: Which[] } | { or: Which[] };             // 깊이 3까지
```

진술서에 없는 동작은 거절이다(닫힌 세계). 컴파일러가 만드는 모든 정책은 이 문법에서만 나온다. 그래서 "진술서보다 약한 정책"은 컴파일러가 옳다면 생길 수 없다.

### A-5. 전환, 횟수, 파생 값

```ts
type Transition = { table: string; column: string; from: string | '*'; to: string;
                    who: AccessLine['who'][]; set?: Record<string, ServerSet> };   // 예: 완료 시 ready_at = now
type Limit = { table: string; op: 'create'; who: AccessLine['who']; max: number;
               per: 'hour' | 'day' | 'week' | 'month' | 'ever'; scope?: string };   // 예: 끌어올리기 하루 1번
type Derived =
  | { name: string; kind: 'count' | 'sum' | 'avg' | 'min' | 'max'; of: string; // "table.column"
      groupBy: string; where?: Which; visibleTo: AccessLine['who'][] }        // 집계 뷰
  | { name: string; kind: 'time_refill'; table: string; stored: string; at: string;
      every: string; max: number };                                         // 하트 30분마다 1개, 최대 5
```

### A-6. 서버 동작 (모델이 쓰는 유일한 SQL)

```ts
type Action = {
  name: string;                                  // 실제 이름 P.name, 노출은 public.P__name
  args: { name: string; type: Column['type']; ref?: string }[];
  who: AccessLine['who'][];                      // 부를 수 있는 사람(플랫폼이 앞에서 확인)
  elevated: boolean;                             // false: 부른 사람의 권한과 정책 그대로(기본)
                                                 // true: 앱 소유 역할로 실행(정책 우회, 자기 앱 표만)
  body: string;                                  // BEGIN ATOMIC … END 만
  returns?: 'void' | Column['type'] | 'row';
  text: string;                                  // 쉬운 설명. 보드에 보임
};
```

**본문 허용 목록**(libpg_query 파싱 트리로 검사하고, 만든 뒤 `pg_proc.prosqlbody` 트리로 다시 검사):

| 구분 | 허용 | 그 밖은 거절 |
|---|---|---|
| 문장 | `SELECT`, `INSERT … [ON CONFLICT DO UPDATE/NOTHING] [RETURNING]`, `UPDATE … [RETURNING]`, `DELETE … [RETURNING]`, 마지막의 `RETURN 식`. 문장 수 20개 이하 | `LOCK`, `SET`, `RESET`, DDL 전부, `COPY`, `CALL`, `DO`, `EXECUTE`, `NOTIFY`, `LISTEN`, 커서, 트랜잭션 제어 |
| 관계 | 자기 표 `public.P__*`, 자기 파생 뷰, `app_builder.members_view(P)`(플랫폼이 주는 명단 읽기) | 다른 접두사, `auth.*`, `storage.*`, `pg_catalog.*` 표, `information_schema`, `app_builder_*` 표 |
| 식 | 상수, 인자, 열 참조, `+ - * /`, `%`, 비교, `AND/OR/NOT`, `IS [NOT] NULL`, `IN (목록)`, `BETWEEN`, `CASE`, `COALESCE`, `NULLIF`, `GREATEST`, `LEAST`, 스칼라 부질의(자기 표), `EXISTS`(자기 표), 형 변환은 허용 타입끼리만 | 그 밖의 연산자와 형 |
| 함수 | `count sum avg min max`, `now`, `date_trunc`, `extract`, `make_interval`, `abs round floor ceil`, `length lower upper trim substr`, `gen_random_uuid`, 그리고 플랫폼 함수 `app_builder.uid()`, `app_builder.has_role(P, r)`, `app_builder.require(bool, code)`, `P.is_member_<group>(id)`(컴파일러가 만든 것) | `set_config`, `current_setting`, `pg_*`, `lo_*`, `dblink*`, `query_to_*`, 정규식 함수, 형식 문자열 함수, 집합 반환 함수 일반, 모든 확장 함수 |

- `app_builder.require(cond, 'not_enough_coins')`는 조건이 거짓이면 그 코드로 예외를 낸다(플랫폼 함수). `IF`가 없는 본문에서 "실패하면 멈춤"을 표현하는 유일한 방법이다.
- 함수 OID와 관계 OID를 트리에서 꺼내 목록과 대조한다(작성자 보고의 `:funcid`·`:opfuncid` 등 트리 검사에 관계 `relid`를 더함). 문자열을 검사하지 않는다.

### A-7. 자동화, 예약, 실시간, 파일

```ts
type Automation = { on: { table: string; event: 'create' | 'update' | 'delete';
                          when?: { column: string; changedTo?: Literal } };
                    do: { action: string; args: Record<string, '$new.col' | '$old.col' | Literal> }
                      | { push: { to: '$new.col' | { role: string } | { membersOf: '$new.col' };
                                  title: string; body: string } };
                    text: string };
type Schedule = { cron: string; tz: 'Asia/Seoul'; forEach?: 'member' | 'group';
                  do: { action: string; args?: Record<string, Literal> } | { ai: string };  // ai 기능은 중계(C-2 of services)
                  text: string };
type FileSlot = { table: string; column: string; kinds: ('image' | 'pdf' | 'audio')[]; maxMb: number };
```

---

## B. 컴파일 규칙

### B-1. 플랫폼 기반(앱용 DB에 한 번, 마이그레이션 v2)

벽 초안(`generator/apps-db/migrations/2026-12-06_app_wall.sql`)을 대신하는 새 마이그레이션이다. 살리는 것은 명단 표, 앱 표, 시도 표, 가입 상한의 개념이다. **모든 플랫폼 함수는 SQL 표준 본문**(`RETURN` / `BEGIN ATOMIC`)이고 `set search_path = pg_catalog, pg_temp`다. 절차형이 꼭 필요한 것(`require`, 플랫폼 트리거)은 plpgsql로 쓰되 모든 타입을 `pg_catalog.`으로 한정한다. 이 절차형 함수들은 앱 코드가 세션을 준비할 수 없으므로 가로채기 경로가 없다(H절).

```sql
-- 신원: Supabase auth.uid()를 부르지 않고 클레임을 직접 읽는다(X6)
create function app_builder.uid() returns pg_catalog.uuid
  language sql stable set search_path = pg_catalog, pg_temp
  return (pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb
          operator(pg_catalog.->>) 'sub')::pg_catalog.uuid;
create function app_builder.app() returns pg_catalog.text
  language sql stable set search_path = pg_catalog, pg_temp
  return pg_catalog.nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb
         operator(pg_catalog.->>) 'app';

-- 벽: 토큰의 앱이 P이고, 그 사람이 P의 활성 사용자
create function app_builder.in_app(p pg_catalog.text) returns pg_catalog.bool
  language sql stable security definer set search_path = pg_catalog, pg_temp
  begin atomic
    select app_builder.app() operator(pg_catalog.=) p
       and exists (select 1 from public.app_builder_app_users u join public.app_builder_apps a using (app_prefix)
                   where u.app_prefix operator(pg_catalog.=) p and u.user_id operator(pg_catalog.=) app_builder.uid()
                     and u.status operator(pg_catalog.=) 'active' and a.closed_at is null);
  end;
create function app_builder.has_role(p pg_catalog.text, r pg_catalog.text) returns pg_catalog.bool
  language sql stable security definer set search_path = pg_catalog, pg_temp
  begin atomic
    select exists (select 1 from public.app_builder_app_roles x
                   where x.app_prefix operator(pg_catalog.=) p and x.user_id operator(pg_catalog.=) app_builder.uid()
                     and x.role operator(pg_catalog.=) r);
  end;

-- 하드닝 (H절)
revoke temporary on database postgres from public;           -- anon/authenticated/service_role 포함
revoke all on public.app_builder_apps, public.app_builder_app_users, public.app_builder_app_roles
  from public, anon, authenticated, service_role;
```

- **[미확인]** SQL 표준 본문의 타입·연산자 해석이 생성 시점에 OID로 고정되어, 실행 때 `pg_temp`의 같은 이름 타입이 끼어들지 못하는지. M0에서 X3·X6 공격을 그대로 돌려 확인한다. 그래서 `operator(pg_catalog.=)`와 `pg_catalog.` 한정을 함께 쓴다(이중 장치).
- **[미확인]** 호스팅 Supabase에서 `revoke temporary … from public`이 유지되는지, 그리고 Supabase가 `authenticated`에 TEMP를 따로 주고 있는지(M7).

### B-2. 표 하나

각 표는 플랫폼 소유 역할 `app_P_owner`(NOLOGIN, 다른 앱 권한 없음)가 소유한다. DDL은 플랫폼 관리 연결이 실행한다. 관리 역할은 `app_P_owner`의 구성원이다. 하지만 그 역할로 앱 코드를 실행하는 경로는 없다.

| 설계서 | SQL |
|---|---|
| 열 타입 | 고정 대응표(`money`→`bigint`, `user`→`uuid references auth.users(id) on delete …`, `enum`→`text check (col in (…))`, `geo`→두 칸) |
| `owner` + `serverSet: uid` | `BEFORE INSERT` 플랫폼 트리거가 `new.owner := app_builder.uid()`. 화면이 보낸 값을 덮어쓴다 |
| `serverSet: now / now_on_update / copy / action_only` | 같은 플랫폼 트리거. `action_only`는 `current_user <> 'app_P_owner'`일 때 값이 바뀌면 거절 |
| `checks`, `unique` | `check` 제약, `unique` 제약 |
| 접근 줄 | `to authenticated` 허용 정책 하나씩. 명령별로 나눔. `public: read`는 `to anon` 선택 정책 |
| 벽 | 제한 정책 `app_builder_wall` + `app_builder_open`(닫힌 앱) + 쓰기 동결 |
| `fields` | `BEFORE UPDATE` 플랫폼 트리거가 역할별 바꿀 수 있는 칸 밖의 변경을 거절 |
| `transitions` | 같은 `BEFORE UPDATE` 트리거가 (old, new, 역할) 조합을 검사 |
| `limits` | `BEFORE INSERT` 트리거가 기간 안 개수를 확인한다. 잠금은 쓰지 않는다. 동시에 들어온 요청은 데이터베이스(SERIALIZABLE)가 충돌로 잡고 PostgREST가 다시 실행한다 (R5) |
| `invariants` (R5) | 항상 참이어야 하는 조건 하나당 확인 함수 하나와, 두 표에 거는 `deferrable initially deferred` 제약 트리거(커밋 때 확인). 한 부모 표, 한 자식 표(ref 칸으로 연결), 개수 또는 한두 칸 곱의 합, 필드=값 거르기 하나. `합 = 합계 칸`, `개수 <= 정원 칸`, `합 >= 0` 꼴만 된다 |
| 동시성 (R5) | 마이그레이션이 `alter role anon, authenticated set default_transaction_isolation = 'serializable'`을 걸고 `notify pgrst, 'reload config'`를 보낸다. 액션의 `lock_actor`와 `serialize` 키는 없어졌다. `verify_app` / `verify_dedicated`가 이 설정이 빠진 것을 알린다 |
| 동시성 실패 시 닫힘 (R6) | 액션 가드, 한도 트리거, 불변식 트리거는 먼저 `app_builder.is_serializable()`을 확인하고 아니면 `not_serializable`로 거절한다(40001이 아니라서 PostgREST가 다시 시도하지 않는다). 플랫폼 관리 연결은 SERIALIZABLE로 연다 |
| 저장 값 (R6) | 액션이 저장하는 모든 값은 "단순"(인자, 리터럴, 호출자, now(), 그 행 자신의 칸, 한 행의 칸을 그대로 복사)이어야 한다. 그 밖은 계산된 값이라 `합 = 칸` 불변식이 그 칸에 있어야 하고, 불변식이 설명할 수 없으면 명세를 거절한다 |
| 저장 값, 열 단위 추적 (R7) | 다른 표의 칸에서 채워지는 칸(복사 포함)을 모든 액션에 걸쳐 끝까지 따라간다. 그런 칸에 산술, CASE, COALESCE, 함수를 쓰면(자기 행 칸이어도) 계산된 값이라 `합 = 칸` 불변식이 필요하다. 인자와 리터럴만으로 늘고 주는 카운터는 그대로 허용 |
| 서버 전용 칸의 출처 (R7) | action_only, copy, 상한 불변식 칸은 멤버가 직접 쓸 수 있는 칸에서(다른 칸을 거쳐도) 채울 수 없다. 거절 메시지가 출처 칸을 알려 준다. `= 합` 불변식이 걸린 칸은 DB가 커밋 때 검사하므로 예외 |
| 모든 표의 닫힘 (R7) | 모든 앱 표에 `app_builder_serial_i/_u/_d`(restrictive)가 있어 SERIALIZABLE이 아닌 쓰기는 한도·불변식이 없는 표에서도 거절된다 |
| 그룹 `member` | 컴파일러가 `P.is_member_<group>(id)`(SQL 표준, `security definer`, `app_P_owner` 소유)를 만든다. 정책이 그룹 구성원 표를 직접 읽지 않으므로 정책 순환(ISS-0018)이 생기지 않는다 |
| 권한 | `grant select, insert, update, delete on … to authenticated`. `truncate`, `references`, `trigger`는 주지 않음. 공개 읽기면 `grant select … to anon` |

플랫폼 트리거 함수는 컴파일러가 고정 틀에 이름과 값을 인용 함수로 끼워 만든다. 모델의 글은 한 글자도 들어가지 않는다.

### B-3. 실제 예 1: 카페 주문 (사장·직원·손님, 실시간 주문 상태)

설계서(요약):

```json
{ "app": "cafe",
  "roles": [ {"name":"owner","label":"사장님","grantedBy":{"code":true},"max":1},
             {"name":"staff","label":"직원","grantedBy":{"role":"owner"}} ],
  "join": {"method":"anyone"},
  "tables": [
    {"name":"menu","columns":[{"name":"name","type":"text","required":true},{"name":"price","type":"money","required":true},
       {"name":"sold_out","type":"bool","default":false}],"public":"read",
     "checks":[{"kind":"not_negative","column":"price"}]},
    {"name":"orders","owner":"customer","columns":[{"name":"customer","type":"user","serverSet":{"kind":"uid"}},
       {"name":"status","type":"enum","values":["접수","만드는중","준비완료","픽업","거절"],"default":"접수"},
       {"name":"total","type":"money","serverSet":{"kind":"action_only"}},
       {"name":"reject_reason","type":"text"}],"softDelete":true},
    {"name":"order_items","columns":[{"name":"order_id","type":"ref","ref":{"table":"orders","onDelete":"cascade"}},
       {"name":"menu_id","type":"ref","ref":{"table":"menu","onDelete":"restrict"}},
       {"name":"qty","type":"int"},{"name":"unit_price","type":"money",
        "serverSet":{"kind":"copy","from":{"table":"menu","via":"menu_id","column":"price"}}}],
     "checks":[{"kind":"range","column":"qty","min":1,"max":20}]},
    {"name":"stamps","owner":"customer","columns":[{"name":"customer","type":"user","serverSet":{"kind":"uid"}},
       {"name":"count","type":"int","serverSet":{"kind":"action_only"}}],"unique":[["customer"]]} ],
  "access": [
    {"who":"anyone","can":["read"],"what":"menu","which":{"all":true},"text":"메뉴는 누구나 본다"},
    {"who":{"role":"owner"},"can":["create","update","delete"],"what":"menu","which":{"all":true},"text":"메뉴는 사장님만 고친다"},
    {"who":{"role":"staff"},"can":["update"],"what":"menu","which":{"all":true},"fields":["sold_out"],"text":"직원은 품절만 표시한다"},
    {"who":"member","can":["read"],"what":"orders","which":{"own":true},"text":"손님은 자기 주문만 본다"},
    {"who":{"role":"owner"},"can":["read","update"],"what":"orders","which":{"all":true},"fields":["status","reject_reason"],"text":"사장님은 모든 주문을 보고 상태를 바꾼다"},
    {"who":{"role":"staff"},"can":["read","update"],"what":"orders","which":{"all":true},"fields":["status"],"text":"직원은 주문을 보고 상태를 바꾼다"},
    {"who":"member","can":["read"],"what":"order_items","which":{"parent":"orders","via":"order_id","which":{"own":true}},"text":"손님은 자기 주문의 품목을 본다"},
    {"who":{"role":"owner"},"can":["read"],"what":"order_items","which":{"all":true},"text":"사장님은 모든 품목을 본다"},
    {"who":"member","can":["read"],"what":"stamps","which":{"own":true},"text":"손님은 자기 스탬프를 본다"} ],
  "transitions": [
    {"table":"orders","column":"status","from":"접수","to":"만드는중","who":[{"role":"owner"},{"role":"staff"}]},
    {"table":"orders","column":"status","from":"접수","to":"거절","who":[{"role":"owner"}]},
    {"table":"orders","column":"status","from":"만드는중","to":"준비완료","who":[{"role":"owner"},{"role":"staff"}]},
    {"table":"orders","column":"status","from":"준비완료","to":"픽업","who":[{"role":"owner"},{"role":"staff"}]} ],
  "actions": [ {"name":"place_order","who":["member"],"elevated":true,
     "args":[{"name":"items","type":"text"}], "body":"(아래)", "text":"주문하기: 금액은 서버가 메뉴 가격으로 계산"} ],
  "automations": [
    {"on":{"table":"orders","event":"update","when":{"column":"status","changedTo":"픽업"}},
     "do":{"action":"add_stamp","args":{"customer":"$new.customer"}},"text":"픽업하면 스탬프 1개"},
    {"on":{"table":"orders","event":"update","when":{"column":"status","changedTo":"준비완료"}},
     "do":{"push":{"to":"$new.customer","title":"주문 준비 완료","body":"픽업해 주세요"}},"text":"준비되면 알림"} ],
  "derived": [ {"name":"daily_sales","kind":"sum","of":"orders.total","groupBy":"day(created_at)",
     "where":{"field":"status","equals":"픽업"},"visibleTo":[{"role":"owner"}]} ],
  "realtime": ["orders"] }
```

- `items`를 `text`로 받는 것은 이 형식의 한계다. 배열 인자는 아직 없다.
- **[설계 결정]** 배열 인자 대신, 주문은 "주문 만들기(`place_order`) → 품목 넣기(`order_items` create, 단가는 서버가 복사) → 확정(`confirm_order`, 합계 계산)"의 세 단계로 컴파일 가능한 모양을 쓴다. 아래 본문은 확정 단계다.

컴파일 결과(발췌):

```sql
create table public.cafe__orders (
  id pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  created_at pg_catalog.timestamptz not null default pg_catalog.now(),
  customer pg_catalog.uuid references auth.users(id) on delete cascade,
  status pg_catalog.text not null default '접수' check (status in ('접수','만드는중','준비완료','픽업','거절')),
  total pg_catalog.int8,
  reject_reason pg_catalog.text check (pg_catalog.length(reject_reason) <= 2000),
  deleted_at pg_catalog.timestamptz);
alter table public.cafe__orders owner to app_cafe_owner;
alter table public.cafe__orders enable row level security;
grant select, insert, update, delete on public.cafe__orders to authenticated;

-- 벽
create policy app_builder_wall on public.cafe__orders as restrictive for all to authenticated
  using ((select app_builder.in_app('cafe'))) with check ((select app_builder.in_app('cafe')));
create policy app_builder_open on public.cafe__orders as restrictive for all to public
  using ((select app_builder.app_open('cafe'))) with check ((select app_builder.app_writable('cafe')));
-- 진술서
create policy cafe_orders_r1 on public.cafe__orders for select to authenticated
  using (customer = (select app_builder.uid()) and deleted_at is null);
create policy cafe_orders_r2 on public.cafe__orders for select to authenticated
  using ((select app_builder.has_role('cafe','owner')) or (select app_builder.has_role('cafe','staff')));
create policy cafe_orders_u1 on public.cafe__orders for update to authenticated
  using ((select app_builder.has_role('cafe','owner')) or (select app_builder.has_role('cafe','staff')))
  with check ((select app_builder.has_role('cafe','owner')) or (select app_builder.has_role('cafe','staff')));
-- create/delete 줄 없음 → 손님은 주문을 직접 만들지 못하고 place_order로만 만든다

-- 칸 제한 + 전환 + action_only (플랫폼 트리거, 고정 틀)
create function cafe.trg_orders_bu() returns trigger language plpgsql
  set search_path = pg_catalog, pg_temp as $f$
declare is_owner pg_catalog.bool := app_builder.has_role('cafe','owner');
        is_staff pg_catalog.bool := app_builder.has_role('cafe','staff');
begin
  if pg_catalog.current_user operator(pg_catalog.<>) 'app_cafe_owner' then
    if new.total is distinct from old.total or new.customer is distinct from old.customer then
      raise exception using errcode = 'P0001', message = 'field_not_allowed'; end if;
    if new.reject_reason is distinct from old.reject_reason and not is_owner then
      raise exception using errcode = 'P0001', message = 'field_not_allowed'; end if;
    if new.status is distinct from old.status and not (
         (old.status = '접수' and new.status = '만드는중' and (is_owner or is_staff)) or
         (old.status = '접수' and new.status = '거절' and is_owner) or
         (old.status = '만드는중' and new.status = '준비완료' and (is_owner or is_staff)) or
         (old.status = '준비완료' and new.status = '픽업' and (is_owner or is_staff))) then
      raise exception using errcode = 'P0001', message = 'transition_not_allowed'; end if;
  end if;
  if new.status is distinct from old.status then           -- 자동화 대기열(중계가 실행)
    insert into public.app_builder_outbox(app_prefix, rule, payload)
    select 'cafe', r.rule, pg_catalog.jsonb_build_object('customer', new.customer, 'order', new.id)
    from (values ('픽업','add_stamp'), ('준비완료','push_ready')) r(st, rule) where r.st = new.status;
  end if;
  return new;
end $f$;
create trigger cafe_orders_bu before update on public.cafe__orders for each row execute function cafe.trg_orders_bu();

-- 서버 동작 (모델이 쓴 본문, 허용 목록 통과)
create function cafe.confirm_order(p_order pg_catalog.uuid) returns pg_catalog.int8
  language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.require(exists (select 1 from public.cafe__orders o
           where o.id = p_order and o.customer = app_builder.uid() and o.status = '접수'), 'not_your_order');
  update public.cafe__orders set total = (select coalesce(sum(i.qty * i.unit_price), 0)
           from public.cafe__order_items i where i.order_id = p_order) where id = p_order;
  select total from public.cafe__orders where id = p_order;
end;
alter function cafe.confirm_order(pg_catalog.uuid) owner to app_cafe_owner;
-- 노출 입구: 플랫폼이 만든다. 호출자 확인(who)과 벽을 앞에 둔다
create function public.cafe__confirm_order(p_order pg_catalog.uuid) returns pg_catalog.int8
  language sql security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.require(app_builder.in_app('cafe'), 'not_member');
  select cafe.confirm_order(p_order);
end;
revoke all on function public.cafe__confirm_order(pg_catalog.uuid) from public;
grant execute on function public.cafe__confirm_order(pg_catalog.uuid) to authenticated;
```

- 실시간: `orders`는 `supabase_realtime` 발행에 더해진다(플랫폼 연결). 삭제 이벤트를 막기 위해 `softDelete`가 기본이다(벽 설계 B-4의 누설). Realtime이 플랫폼이 서명한 앱 토큰을 받는지, 관리 역할이 발행을 바꿀 수 있는지 **[미확인, M7]**.
- 집계 `daily_sales`는 `security_invoker = true` 뷰 + 사장님 역할 조건으로 컴파일된다.

### B-4. 실제 예 2: 중고거래 (글, 1:1 채팅, 차단, 평가)

핵심 접근 줄과 컴파일 결과:

```json
{"who":"member","can":["read"],"what":"listings",
 "which":{"and":[{"fieldIn":"status","values":["판매중","예약중","거래완료"]},
                 {"notBlocked":{"table":"blocks","blocker":"blocker","blocked":"blocked","rowUser":"seller"}}]},
 "text":"회원은 글을 본다. 차단한 사이면 서로 안 보인다"},
{"who":"member","can":["read","create"],"what":"messages",
 "which":{"parent":"chats","via":"chat_id","which":{"participant":["seller","buyer"]}},
 "text":"채팅 메시지는 그 대화의 두 사람만 보고 쓴다"},
{"who":"member","can":["create"],"what":"ratings",
 "which":{"parent":"chats","via":"chat_id","which":{"and":[{"participant":["seller","buyer"]},{"field":"done","equals":true}]}},
 "text":"거래가 끝난 대화의 두 사람만 서로 평가한다"}
```

```sql
create policy market_listings_r1 on public.market__listings for select to authenticated using (
  status in ('판매중','예약중','거래완료')
  and not exists (select 1 from public.market__blocks b
      where (b.blocker = (select app_builder.uid()) and b.blocked = market__listings.seller)
         or (b.blocker = market__listings.seller and b.blocked = (select app_builder.uid()))));
-- blocks 자신의 읽기 정책은 own(blocker = 나)뿐이므로, 위 exists가 상대가 나를 차단한 줄을 보려면
-- 정책을 우회해야 한다 → 컴파일러는 notBlocked를 P.is_blocked(a, b)(SQL 표준, definer, owner 소유)로 만든다:
create function market.is_blocked(a pg_catalog.uuid, b pg_catalog.uuid) returns pg_catalog.bool
  language sql stable security definer set search_path = pg_catalog, pg_temp
  begin atomic select exists (select 1 from public.market__blocks x
     where (x.blocker = a and x.blocked = b) or (x.blocker = b and x.blocked = a)); end;
-- 그래서 실제 정책은: using (status in (…) and not market.is_blocked((select app_builder.uid()), seller))

create policy market_messages_r1 on public.market__messages for select to authenticated using (
  market.is_chat_participant(chat_id));          -- parent+participant → 컴파일러가 만든 definer 함수
create policy market_messages_c1 on public.market__messages for insert to authenticated with check (
  market.is_chat_participant(chat_id) and sender = (select app_builder.uid()));
create function market.is_chat_participant(c pg_catalog.uuid) returns pg_catalog.bool
  language sql stable security definer set search_path = pg_catalog, pg_temp
  begin atomic select exists (select 1 from public.market__chats x where x.id = c
     and (x.seller = app_builder.uid() or x.buyer = app_builder.uid())); end;
```

- 그 밖:
  - 끌어올리기 하루 1번 = `limits {max 1, per day}` → `(seller, date)` 부분 고유 인덱스 대신 트리거 + 권고 잠금.
  - 매너 점수 = `derived avg`.
  - 가격 인하 알림과 키워드 알림 = 자동화(중계가 관심 목록·키워드 표를 앱 소유 권한으로 조회해 푸시).
  - 거리순 = 플랫폼이 주는 `app_builder.distance_km(lat1, lng1, lat2, lng2)`(SQL 표준, 허용 목록에 넣음)로 정렬하는 파생 질의 또는 서버 동작.
  - 사진은 파일 칸.
- 채팅 실시간은 `messages`에 대한 실시간 반영으로 컴파일된다(M7 조건 같음).

### B-5. 실제 예 3: 부부 가계부 (공유 장부 + 본인만 보는 계좌)

```json
{"tables":[
  {"name":"books","columns":[{"name":"title","type":"text"}]},
  {"name":"book_members","columns":[{"name":"book","type":"ref","ref":{"table":"books","onDelete":"cascade"}},
     {"name":"member","type":"user"}],"unique":[["book","member"]]},
  {"name":"accounts","owner":"created_by","group":{"column":"book","membersTable":"book_members","memberColumn":"member","groupColumn":"book"},
     "columns":[{"name":"book","type":"ref","ref":{"table":"books","onDelete":"cascade"}},{"name":"created_by","type":"user","serverSet":{"kind":"uid"}},
     {"name":"name","type":"text"},{"name":"private","type":"bool","default":false},{"name":"currency","type":"enum","values":["KRW","USD","JPY","EUR"]}]},
  {"name":"entries","owner":"created_by","group":{"column":"book","membersTable":"book_members","memberColumn":"member","groupColumn":"book"},
     "columns":[{"name":"book","type":"ref","ref":{"table":"books","onDelete":"cascade"}},{"name":"account","type":"ref","ref":{"table":"accounts","onDelete":"cascade"}},
     {"name":"created_by","type":"user","serverSet":{"kind":"uid"}},{"name":"amount","type":"money"},{"name":"kind","type":"enum","values":["수입","지출","이체"]}]}],
 "access":[
  {"who":"member","can":["read","create","update","delete"],"what":"accounts",
   "which":{"and":[{"member":true},{"or":[{"field":"private","equals":false},{"own":true}]}]},
   "text":"같은 가계부 사람은 계좌를 보고 쓴다. 개인 용돈 계좌는 만든 사람만"},
  {"who":"member","can":["read","create","update","delete"],"what":"entries",
   "which":{"and":[{"member":true},{"parent":"accounts","via":"account","which":{"or":[{"field":"private","equals":false},{"own":true}]}}]},
   "text":"내역도 계좌와 같은 규칙"}],
 "actions":[{"name":"transfer","who":["member"],"elevated":false,
   "args":[{"name":"from_acc","type":"ref","ref":"accounts"},{"name":"to_acc","type":"ref","ref":"accounts"},{"name":"amt","type":"money"}],
   "body":"(아래)","text":"계좌 간 이체: 두 줄을 한 번에"}],
 "schedules":[{"cron":"0 6 * * *","tz":"Asia/Seoul","forEach":"group","do":{"action":"post_recurring"},"text":"매일 아침 반복 내역 넣기"}]}
```

```sql
create function ledger.is_member_book(b pg_catalog.uuid) returns pg_catalog.bool
  language sql stable security definer set search_path = pg_catalog, pg_temp
  begin atomic select exists (select 1 from public.ledger__book_members m
     where m.book = b and m.member = app_builder.uid()); end;
create policy ledger_accounts_all on public.ledger__accounts for all to authenticated
  using (ledger.is_member_book(book) and (private = false or created_by = (select app_builder.uid())))
  with check (ledger.is_member_book(book) and (private = false or created_by = (select app_builder.uid())));
create policy ledger_entries_all on public.ledger__entries for all to authenticated
  using (ledger.is_member_book(book) and exists (select 1 from public.ledger__accounts a
          where a.id = account and (a.private = false or a.created_by = (select app_builder.uid()))))
  with check (ledger.is_member_book(book) and exists (select 1 from public.ledger__accounts a
          where a.id = account and a.book = ledger__entries.book
            and (a.private = false or a.created_by = (select app_builder.uid()))));
-- 서버 동작: elevated=false → 부른 사람의 정책 그대로. 상대 계좌가 안 보이면 insert가 정책에 막혀 전체가 되돌려짐
create function ledger.transfer(from_acc pg_catalog.uuid, to_acc pg_catalog.uuid, amt pg_catalog.int8) returns void
  language sql security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.require(amt > 0, 'bad_amount');
  insert into public.ledger__entries(book, account, amount, kind)
    select a.book, a.id, -amt, '이체' from public.ledger__accounts a where a.id = from_acc;
  insert into public.ledger__entries(book, account, amount, kind)
    select a.book, a.id, amt, '이체' from public.ledger__accounts a where a.id = to_acc;
  select app_builder.require((select count(*) from public.ledger__entries e
     where e.created_at = pg_catalog.now() and e.account in (from_acc, to_acc) and e.kind = '이체') = 2, 'transfer_failed');
end;
```

- `book_members`에 누가 들어가는지(배우자 초대)는 그룹 초대 부품(초대 코드 → `book_members` insert, 플랫폼 동작)으로 컴파일된다.
- 반복 내역은 예약(중계가 그룹마다 `post_recurring`을 앱 소유 권한으로 실행)이다. 환율 합산은 플랫폼 서비스(환율 캐시)와 화면 계산이다.

---

## C. 설계서가 일부러 표현하지 않는 것과 그 행선지

| 표현 못 하는 것 | 예(무거운 앱) | 행선지 |
|---|---|---|
| 조건 분기·반복이 있는 서버 로직 | "스탬프 10개면 쿠폰 1장 주고 스탬프를 0으로" | `require` + `CASE` + 두 문장으로 바꿔 쓴다(`update … set count = case when count+1>=10 then 0 else count+1 end`, `insert … select … where count+1>=10`). 안 되면 자동화를 두 단계로 나눈다 |
| 바깥 호출이 필요한 로직 | 바코드 조회, 환율, AI 요약 | 플랫폼 서비스 중계(화면 또는 예약이 부름) |
| 임의 SQL 함수, 정규식, 전문 검색 | 키워드 알림의 부분 일치 | 플랫폼이 허용 목록에 넣은 함수만(`app_builder.contains_text(a, b)` = `strpos` 감싼 것). 전문 검색은 나중에 플랫폼 기능으로 |
| 공간 질의(반경 안, 가까운 순) | 중고거래 동네 | `app_builder.distance_km` + 위경도 범위. PostGIS는 없음 |
| 접속 표시(지금 누가 공부 중) | 스터디 | Realtime Presence. 앱별 채널 권한을 앱 토큰으로(M7) |
| 다섯 가지 밖의 가입 방식 | "학생증 사진 확인 후 가입" | 승인제(사진은 파일 칸)로 표현. 안 되면 공개 후(B) |
| 표 사이 복잡한 접근 규칙(두 단계 넘는 부모, 임의 식) | 드묾 | 깊이 3 안으로 다시 표현. 안 되면 "AI가 만든 시험" 표시 없이 **거절하지 않고** 가장 가까운 안전한 규칙 + 보드에 차이 표시 + 공개 후 B에서 자유 SQL |
| 점수 조작 방지 | 러너 게임 전체 순위 | 어느 안에서도 못 함. 횟수와 범위 검사만 |

원칙:
- 설계서 밖의 요청을 받으면 "만들 수 없다"고 하지 않는다. 가장 가까운 표현과 그 차이를 보드에 보여 준다.
- 공개(B) 뒤에는 같은 앱에 설계서 밖의 자유를 더 줄 수 있다(소유자 결정 1의 범위 안).

---

## D. 수정: 설계서 차이 → 마이그레이션

1. 모델은 **새 설계서 전체**를 낸다. 플랫폼이 이전 판과 구조적으로 비교한다(diff).
2. 변경 분류:

   | 변경 | 처리 |
   |---|---|
   | 표·열 추가(빈칸 허용 또는 상수 기본값), enum 값 추가, 고유·검사 제약 추가 | 자동. 제약 추가는 기존 데이터가 어기면 실패 → 크리에이터에게 그 줄 수를 보여 주고 선택받음 |
   | 이름 바꾸기 | 설계서에 `renamedFrom`이 있어야 한다. 없으면 "지우고 새로 만들기"로 보고 파괴적 변경으로 취급 |
   | 타입 변경 | 안전한 변환(int→numeric, text 길이 늘림)만 자동. 그 밖은 새 열 + 복사 + 확인 |
   | 열·표 삭제, enum 값 삭제, 길이 줄임 | **파괴적**. 크리에이터 확인 필수. 직전 스냅샷(그 표의 `COPY`를 플랫폼 저장소에 30일)을 남긴 뒤 실행 |
   | 접근 줄·전환·칸 제한·횟수 | 정책과 플랫폼 트리거를 **표 단위로 전부 다시 만든다**(같은 트랜잭션에서 drop + create). 부분 수정은 없다 |
   | 서버 동작 | `create or replace`. 인자가 바뀌면 이전 입구를 지우고 새로 만든다(앱 코드도 같이 다시 생성) |

3. 적용 순서(모두 플랫폼 연결):
   1. 시험 DB에 이전 설계서 + 표본 데이터 → 마이그레이션 → 전달 전 접근 시험(벽 설계 E)과 회귀 공격 시험.
   2. 통과하면 실제 DB에 한 트랜잭션으로 적용하고, 끝에 구조 검사(`verify_app` v2: 플랫폼 연결에서, 소유자와 무관하게 `P__*` 전체와 스키마 P 전체를 컴파일러의 기대 목록과 대조)를 돌린다.
4. 데이터 보존이 기본이다. 사라지는 것은 크리에이터가 확인한 파괴적 변경뿐이다.

---

## E. 앱 코드의 타입 있는 접근

- 컴파일러가 설계서에서 **보호 파일**(모델이 고칠 수 없음, `generator/lib/scaffold.js`의 보호 파일 방식) 세 개를 만든다:
  - `src/lib/data/schema.ts`: 표마다 `Row`, `Insert`(서버가 정하는 칸 제외), `Update`(바꿀 수 있는 칸만, 역할 무관한 상위 집합) 타입, enum 유니언, 동작 인자 타입, 오류 코드 유니언(`'not_your_order' | 'transition_not_allowed' | …`).
  - `src/lib/data/db.ts`: `db.orders.list({ where, order, limit })`, `db.orders.get(id)`, `db.orders.update(id, patch)`, `actions.confirmOrder(orderId)`, `realtime.orders.subscribe(cb)`, `files.upload(...)`. 내부에서 `supabase.from('cafe__orders')`를 쓴다. **표 이름과 접두사는 이 파일 밖에 나타나지 않는다.**
  - `src/lib/data/client.ts`: 접속 설정(URL, 공개 키, 토큰 공급자)을 한 곳에서 읽는다. A에서는 중계 토큰 교환(H-4), B에서는 그 앱 프로젝트의 Supabase Auth.
- 모델이 쓰는 화면 코드는 이 helper만 쓴다. `tsc` 빌드 검증이 표, 칸, 동작 이름의 어긋남을 잡는다.
- 생성기 규칙: `supabase.from(` 직접 호출을 금지한다. 빌드 검증에 문자열 검사를 더한다. 보안 경계가 아니라 이전 가능성을 지키는 품질 규칙이다.
- 큰 앱의 병렬 생성(소유자 결정 4): 설계서와 이 세 파일을 **먼저** 만든 뒤 화면별 병렬 호출에 공통 입력으로 준다. 화면 사이의 데이터 어긋남이 생기지 않는다.

---

## F. 하드닝 (검토 요구 전부)

| 요구 | 처리 | 확인 |
|---|---|---|
| API 역할에 TEMP 없음 | `revoke temporary on database … from public`. `anon`, `authenticated`, `service_role`, `app_*_owner`에 TEMP를 주지 않는다 | M0 시험 장치, M7 실제 프로젝트에서 유지되는지 **[미확인]** |
| 플랫폼 함수가 `pg_temp`를 통한 `auth.uid()` 해석에 기대지 않음 | `app_builder.uid()`/`app()`가 클레임을 직접 읽는다. 모든 플랫폼 함수가 SQL 표준 본문, `pg_catalog, pg_temp` 경로, 한정된 타입·연산자. Supabase `auth.uid()`는 플랫폼 코드가 부르지 않는다 | X6·X3 공격을 회귀 시험으로(G절) |
| DDL은 플랫폼 연결로만 | 앱 로그인 역할 없음(`app_P_owner`는 NOLOGIN). 빌드 세션 없음. 모델 SQL은 서버 동작 본문뿐이고, 트리 허용 목록을 통과한 것만 플랫폼 연결이 만든다 | X3 회귀 |
| 문자열 본문 검사 없음 | 문자열 본문 함수를 받지 않는다. 플랫폼 트리거의 plpgsql은 컴파일러의 고정 틀이고 모델 글이 없다 | X1 회귀 |
| 카탈로그 노출 | 앱 코드가 카탈로그를 읽을 수 없다(허용 목록에 없음). PostgREST는 `pg_catalog`를 노출하지 않는다. `graphql_public`의 반영을 끄거나(`pg_graphql` 사용 안 함) 앱 표가 보이지 않는지 확인 **[미확인]**. 비밀(초대 코드)은 플랫폼 코드 부품의 해시 표에만 둔다 | X4 회귀 |
| 잠금·DoS | 앱 SQL에 `LOCK`이 없다. PostgREST는 LOCK을 내지 않는다. `truncate`·`trigger`·`references` 권한 없음. 권고 잠금은 플랫폼 트리거만 쓰고 키 공간을 앱별로 나눈다. 남는 것: 다른 앱의 토큰으로 C의 큰 표를 스캔시키는 비용(행은 0이지만 스캔은 함). 8초 상한 + 중계 밖의 직접 호출은 Supabase 쪽 제한뿐 → 공개 시 B로 격리 | X5 회귀(LOCK 시도가 권한 없음으로 실패) |
| `pg_settings` 쓰기, `pg_notify`, 큰 객체 | 앱 코드 경로가 없다. 허용 목록에 없음 | X8 회귀 |
| 가입 시도 제한 | 사용자별 10분 5회(유지) + **앱별 시간당 실패 50회**(모든 호출자 합) + 중계의 IP별 한도. 익명 로그인 생성 속도는 Supabase 설정 **[미확인: 현재 값]**. 공개 전 앱은 사용자 상한(아래)이 사실상 상한 | X9 회귀 |
| 정리 누락 | `verify_app` v2와 철거는 이름 기준(`P__*`, 스키마 P, `app_P_owner` 소유 전부)으로 지우고, 기대 목록에 없는 것이 남으면 경보 | X10 회귀 |

### F-1. X2: 공개 전 앱의 앱 범위 신원

- **토큰 교환**(중계, `POST /v1/session/exchange`):
  1. 입력: 공유 명부의 접근 토큰과 앱 이름 P.
  2. 확인: 토큰 검증, P의 활성 사용자인지, 웹이면 `Origin`이 P의 미리보기 출처인지.
  3. 발급: `{ role: 'authenticated', sub, app: P, exp: 10분 }`.
  - 발급 서명은 PostgREST와 Realtime이 믿는 키여야 한다 **[미확인: 비대칭 서명 키에 플랫폼 키를 더할 수 있는지, 또는 예전 HS256 비밀이 유효한지. M7 첫 항목]**.
  - `supabase-js`는 `accessToken` 공급자 옵션으로 이 토큰을 쓴다 **[미확인: 템플릿 버전에서의 옵션 이름]**.
- **벽**: `in_app(P)` = 토큰의 `app = P` + 명단의 활성 사용자. D의 토큰으로는 C의 줄이 하나도 보이지 않고 쓰이지 않는다. 같은 사람이 C의 활성 사용자라도 마찬가지다.
- **앱별 API 역할**(`app_P_user`)은 쓰지 않는다. 앱 SQL이 없으면 공유 `authenticated`로도 LOCK·TRUNCATE에 닿지 않고, `authenticator`에 역할을 붙이는 것은 호스팅에서 **[미확인]**이기 때문이다. M7에서 가능하다고 확인되면 겹을 더하는 장치로 추가한다.
- **남는 구멍: APK.** D의 앱은 사용자의 공유 명부 토큰으로 C의 앱 토큰을 청할 수 있다(그 사용자가 C의 명단에 있다면).
- **제안: 공개 전 앱의 사용자 상한 20명(크리에이터 포함, 정지 포함, 탈퇴는 제외).**
  - 근거: 공개 전은 크리에이터와 지인 시험자의 단계다. 20명이면 친구·동아리 한 무리의 시험이 가능하다. 피해 범위는 "두 공개 전 앱에 모두 들어간 20명 안쪽의 사람"으로 묶인다.
  - 가입 함수가 `app_full`로 거절한다. 웹 미리보기도 같은 상한이다(단순하게).
  - 이 숫자는 보안 경계에서 나온 플랫폼 조건이고, 소유자가 바꿀 수 있다.
  - 공개(B)하면 앱별 로그인 명부라서 이 구멍과 상한이 함께 사라진다.

---

## G. 시험 계획

1. **시험 장치 재사용**: `generator/apps-db/harness/harness.js`의 `startHarness`(postgres:17 컨테이너, Supabase 대역).
   - `request()`가 클레임의 `app`을 그대로 넣도록 이미 되어 있다(클레임 JSON 전체를 `request.jwt.claims`에 넣음).
   - 대역 SQL에 TEMP 회수를 더한 판(`supabase-standin.sql` + v2 마이그레이션)을 쓴다.
2. **컴파일러 단위 시험**:
   - 설계서 → SQL 기대 파일(카페, 중고거래, 가계부, 동아리 게시판).
   - 설계서 검증기의 거절 사례(허용 목록 밖 함수·관계·문장, 깊이 초과, 예약어 이름, 다른 접두사 참조, 식별자 주입 문자열).
3. **전달 전 접근 시험(벽 설계 E-2를 그대로)**: 진술서에서 배우 × 표 × 동작 × 칸 표를 만들어 시험 장치에서 실행한다. 배우에 더하는 것:
   - **같은 사람의 다른 앱 토큰**(X2)
   - 다른 앱 사용자
   - 명단 밖 로그인
   - 정지·탈퇴
   - 역할별 사용자
4. **공격 회귀 시험**: `scratchpad/review-wall/exploits.js`, `exploits2.js`, `pgsettings.js`의 사례를 `generator/scripts/app-data-regression.js`로 옮겨 **영구 사례**로 둔다. 각 사례는 두 형태로 돈다:

   | 사례 | (a) 설계서·동작 본문으로 시도 → 검증기가 거절해야 함 | (b) 실행 중 직접 시도 → 권한이 막아야 함 |
   |---|---|---|
   | X6 | 동작 본문에 `create domain pg_temp.uuid` → 문장 허용 목록 거절 | `authenticated` 세션에서 `create domain pg_temp.uuid …` → TEMP 없음으로 실패. 더해서 **면역 시험**: 슈퍼유저로 같은 세션에 `pg_temp.uuid`·`pg_temp.oid`·`pg_temp.text` 함정 타입을 심은 뒤 `in_app`, `has_role`, 가입 RPC, 플랫폼 트리거를 불러 함정이 실행되지 않음을 확인 |
   | X3 | 빌드 경로가 없으므로 (a)만: 동작 본문의 `pg_temp` 참조 거절 | 마이그레이션 적용을 함정이 심긴 세션에서 돌려도 결과 카탈로그가 같은지(플랫폼 연결은 새 연결만 쓰는지) |
   | X1 | 문자열 본문, `set_config`, `current_setting`, `'--'` 문자열 → 거절 | `authenticated`로 `select set_config('role','service_role',true)` → 앱 경로가 없음을 기록. PostgREST가 임의 SQL을 받지 않는다는 전제는 대역의 `rpc()`가 노출 스키마만 받는 것으로 시험 |
   | X2 | - | C·D 둘 다 가입한 사람이 D 토큰으로 `cafe__*` 읽기·쓰기 → 0줄·거절. C 토큰으로는 정상 |
   | X4 | `pg_proc` 참조 → 거절 | `authenticated`로 노출 스키마 밖 접근 → PGRST106 |
   | X5 | `LOCK` → 거절 | `authenticated`로 `lock table public.c__x` → 권한 부족 확인(UPDATE 권한이 있으면 LOCK이 되므로, **이 사례가 실패하면** 앱별 API 역할을 필수로 승격) |
   | X8 | `pg_settings` 참조, `pg_notify`, `lo_*` → 거절 | `authenticated`로 `update pg_settings …` → PostgREST로는 불가 경로임을 기록 |
   | X9 | - | 새 계정 30개로 초대 코드 추측 → 앱별 실패 예산에서 멈춤 |
   | X10 | - | 철거 뒤 `P__*`·스키마 P·소유 객체 0개 |

   - **X5 주의**: 공유 `authenticated`가 C 표에 UPDATE 권한을 가지므로, 직접 SQL을 낼 수 있다면 LOCK이 된다. 그런 경로(PostgREST)가 없다는 것이 근거다. 회귀 시험은 "앱 코드에서 LOCK에 닿는 경로가 없음"을 확인하고, 대역의 `request()`로 직접 낸 LOCK이 된다는 사실도 **기록**한다. 그 경로가 생기는 순간(예: 앱 코드가 쓰는 SQL 경로 추가) 앱별 API 역할이 필수가 된다.
5. **무작위 설계서 시험**: 문법에서 무작위 설계서를 만든다 → 컴파일 → 적용 → 불변식을 확인한다(모든 `P__*`에 RLS·벽, 정책이 틀에서만 나옴, 권한에 truncate 없음, `pg_temp` 객체 0).
6. 모든 시험은 로컬 컨테이너, 0원이다.

---

## H. 단계

| 단계 | 내용 | 비용 | 끝 조건 |
|---|---|---|---|
| **M0** | v2 마이그레이션(명단, 역할, 가입 4종, 코드 부품 연결, SQL 표준 신원·벽 함수, TEMP 회수, outbox 표) + 공격 회귀 시험 이식(G-4) | 0원 | X1~X10 회귀가 모두 "막힘", 면역 시험 통과 |
| **M1 (첫 목표)** | **동아리 게시판**: 손으로 쓴 설계서 → 컴파일러(표, 열, 서버가 정하는 값, 접근 진술서, 역할 1개 = 회장, 초대 코드 가입, 사용자 상한 20) → 시험 장치 적용 → 전달 전 접근 시험 전부 통과(회원·비회원·다른 앱의 같은 사람·정지·회장·작성자/비작성자) → 회귀 시험 통과 → `schema.ts`/`db.ts` 생성과 `tsc` 통과 | 0원 | 위 시험이 로컬에서 끝까지 녹색. 모델 호출 없음 |
| M2 | 질문 단계 보드의 `access`와 설계서 연결, 모델이 설계서를 채움(스키마 제한 출력), 생성기 연결 | 유료 호출(승인) | 동아리 게시판을 요청 한 번으로 |
| M3 | 서버 동작(허용 목록 검사기, 입구 생성), 전환·칸 제한·횟수·파생 | 0원 | 카페 설계서(B-3)가 컴파일·시험 통과 |
| M4 | 중계: 토큰 교환(웹 Origin), 자동화 실행기(outbox), 예약기 | 0원(가짜 공급자) | 카페 스탬프·알림 자동화가 대기열 → 동작 |
| M5 | 수정(설계서 차이 → 마이그레이션, 파괴적 변경 확인과 스냅샷) | 0원 | 열 추가·삭제·이름 변경 시험 |
| M6 | 파일 칸(서비스 저장소와 연결), 실시간(소프트 삭제) | 0원 → 버킷(승인) | 중고거래 설계서(B-4) |
| M7 | 실제 프로젝트 확인(소유자 승인): TEMP 회수 유지, 플랫폼 서명 토큰 수용(PostgREST·Realtime), 발행 변경, `pg_graphql` 노출, 익명 로그인 한도 | 0원(기존 프로젝트) | 항목별 기록. 토큰 서명이 안 되면 F-1을 "모든 데이터 접근을 중계 경유"로 바꾸는 대안 설계 |

---

## I. 나중의 이전(A→B)과 넘겨주기가 다시 쓰기 없이 되려면, 지금 지킬 것

1. **설계서가 유일한 원천이다.** 앱 판마다 저장한다. 컴파일러에는 목표 모드가 둘이다:
   - `shared`: 벽, 앱 클레임, 명단
   - `dedicated`: 벽 없음, 명단은 그 앱 자신의 표
   - 같은 설계서가 두 모드로 컴파일되어야 하고, M1부터 두 모드의 기대 SQL 파일을 함께 둔다.
2. **표 이름(`P__*`), 동작 입구 이름(`public.P__name`), 스키마 P는 B에서도 그대로 둔다.** 앱 코드가 바뀌지 않는다.
3. **앱 코드는 `src/lib/data/*`만 쓴다.** 접속 설정은 `client.ts` 한 곳이다. 이전은 이 설정과 새 빌드로 끝난다.
4. **플랫폼 부품 표**(명단, 역할, 코드, 파일 행, 푸시 토큰, outbox, 기기 연결)는 앱 하나의 데이터만 따로 뽑아낼 수 있게 모든 줄에 `app_prefix`를 둔다. 그리고 같은 마이그레이션을 전용 프로젝트에 설치할 수 있게 만든다.
5. **사용자 id(uuid)를 앱 데이터의 키로 쓴다.** 이메일을 키로 쓰지 않는다. 이전 때 `auth.users`의 id를 보존해 옮길 수 있는지는 **[미확인]**. 안 되면 id 대응표로 `user` 칸을 다시 쓴다(설계서가 `user` 칸을 모두 알고 있으므로 기계적으로 가능하다).
6. **중계 주소와 앱 식별은 앱 이름(P)으로 한다.** 공유 명부에 묶인 값(공유 공개 키 등)을 앱 코드가 알지 않는다.
7. **비밀은 앱에 없다.** 넘겨줄 때 바꿀 키가 앱 묶음에 들어 있지 않다(지도 표시 키는 앱별 제한 키라 넘겨줄 때 새 키로 다시 빌드).
8. **자동화와 예약은 설계서에 선언으로만 존재한다.** 넘겨준 뒤에는 같은 선언을 그 프로젝트의 Edge Function이나 크리에이터의 유지 요금제 중계가 실행한다. 코드가 플랫폼 내부에 흩어지지 않는다.

## 확인되지 않은 것

- SQL 표준 본문의 `pg_temp` 면역(PG 17).
- 호스팅에서 TEMP 회수 유지.
- 플랫폼 서명 JWT를 PostgREST·Realtime이 받는지.
- `supabase-js`의 `accessToken` 옵션.
- 관리 역할의 발행(`supabase_realtime`) 변경 권한.
- `pg_graphql` 노출.
- 익명 로그인 생성 한도.
- `auth.users` id를 보존한 이전.
- libpg_query Node 바인딩의 선택(이름, 유지 상태, `prosqlbody` 트리와의 대응).
