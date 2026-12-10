# 계산 부품 설계: 정원, 합계, 잔액, 재고 (2026-12-10, 4차 개정)

> **현재 상태 (2026-12-11)** — 설계만 있다. 이 문서를 가리키는 코드는 없다. 비슷한 일부(개수·합계 같은 계산 값, 불변 조건, 사람별 한도)는 데이터 양식 컴파일러에 따로 있다 (`generator/lib/data-spec/`). 본문은 기록으로 두었다.

상태: 설계만. 코드, 골든 파일, 다른 문서, DB는 바꾸지 않았다. 아무것도 실행하지 않았다.

근거:
- 소유자 결정 `docs/research/owner-decisions-2026-12-07.md:66-68`.
- 설계서 문법 `docs/research/data-spec-design.md` A절과 B-2 표(`:257-276`).
- 검토 `review-spec-8.md`(B1~B6, `:82-96`), `review-spec-10.md:52`, `review-spec-13.md:63-64`, `review-spec-14.md:54-69`.
- 이 설계에 대한 보안 검토 `review-calc-parts-1.md`(1차), `review-calc-parts-2.md`(2차), `review-calc-parts-3.md`(3차).

표기:
- `파일:줄` = 그 줄을 읽고 확인한 지금 동작.
- **[가정]** = 확인하지 않은 것. 12절 "적용 전 확인"에 모았다.

구현하는 사람은 14절 "구현 순서"부터 읽으면 된다.

---

## 4차 개정에서 바뀐 것 (`review-calc-parts-3.md`에 대한 답)

3차 판정: 하네스 뒤에서 구현해도 된다. 세 가지 수정이 필요하고 구조는 바뀌지 않는다. 모두 받아들였다.

| 지적 | 바꾼 것 | 절 |
|---|---|---|
| **N9** 서버 동작 표시값이 지워지지 않아, `pg_graphql` 한 요청의 여러 mutation이 한 트랜잭션에서 돌면 회원이 서버 동작을 부른 뒤 움직임 함수를 직접 불러 서버 동작의 자체 조건을 건너뜀 | (1) 앱 역할(`anon`, `authenticated`)에서 `graphql`, `graphql_public` 스키마 사용 권한을 거둔다(또는 확장을 뺀다). `verify_app`/`verify_dedicated`가 권한이 남아 있으면 알린다. (2) 컴파일러가 `returns void` 서버 동작의 마지막 문장으로 `select pg_catalog.set_config('app_builder.action', '', true)`를 붙인다. 값을 돌려주는 서버 동작이 움직임을 부르면, (1)이 호스팅에서 확인될 때까지 움직임은 역할 전용 서버 동작에서만 부를 수 있게 한다(2차 모양). (3) T28. (4) N9·T28이 14절 4단계의 문턱이다 | 3-3, 6, 12(확인 18), 14 |
| N9의 같은 길이 **지금 코드**의 `by` 전환에도 닿음 | 12절에 **R14-cond-10**으로 적었다. 미확인(하네스나 호스팅 확인 전까지). 고침은 위 (1), (2)와 같고 부품과 무관하게 14절 0단계에 넣었다 | 12, 14 |
| **N10** 두 용어가 `anyone`을 세지 않음 | "클라이언트 쓰기 칸"과 "회원 손 닿는 칸"의 `member`를 "`member` 또는 `anyone`"으로 읽는다. 4-1 표를 고쳤다 | 4-1 |
| **N11** `on conflict do nothing`의 대상이 없음 | `on conflict (move, ref) where move = '<name>' do nothing`으로 적었다. 다른 고유 색인 충돌은 그대로 오류다 | 3-3 |
| 제한+알림 문구 | 알림을 "계정마다 하루 ○번"으로 바꾸고, 같은 잔액에 보내기 움직임이 있으면 "여러 계정으로 받아 한 계정에 모을 수 있어요"를 같은 문장에 붙인다. 소유자 질문 3에도 적었다 | 8, 13 |
| 14절 순서 | 3~5단계는 6단계(옮기기) 전에는 데이터가 있는 앱에 쓰지 않는다(합계 NOT NULL과 엄격한 불변식이 기존 행에서 실패하고, 잔액이 0에서 시작함) | 14 |
| N1 ③의 "역할 전용" | `from: '*'` 전환과, `who`가 역할만인 `by` 서버 동작을 포함한다고 명시했다 | 4-1 |

---

## 3차 개정에서 바뀐 것 (`review-calc-parts-2.md`에 대한 답)

2차 판정: 정원은 바로 구현해도 된다. 합계, 잔액, 재고, refill은 고칠 점이 남았다. 고칠 점은 모두 문서 수정이고 구조는 바뀌지 않는다. 아래는 전부 받아들였다.

| 지적 | 바뀐 것 | 절 |
|---|---|---|
| **N1** 회원 `+` 움직임이 아직 무한히 쌓임: 근거 행은 있는데 `once`가 없는 경우, 회원이 직접 만드는 근거 행, `fromRef` 칸의 쓰기 규칙이 빠짐 | 회원이 부를 수 있는 `+` 움직임은 **근거 행이 있으면 언제나 `once`**다(`member_plus_needs_once`). 근거 행은 **회원 손이 닿지 않아야** 한다. 조건은 네 가지다. `ref.user`는 `forOthers` 없는 `serverSet uid`다. `ref.in`이 있어야 한다. `ref.in` 상태로 들어가는 전환은 모두 역할 전용이다. 회원이 만든 행은 `ref.in` 상태로 시작할 수 없다(`ref_member_reachable`). 손이 닿는 근거 행(출석, 글)을 쓰려면 `limit`가 필수이고 설계서에 알린다. 근거 행 없는 `+`도 `limit` 필수다. 전환에 묶인 `+` 움직임도 그 전환을 회원이 할 수 있으면 `limit`가 필수다. `fromRef`는 부품 칸이거나 회원 손이 닿지 않는 칸이어야 하고, `not_negative`가 있어야 한다(`fromref_member_reachable`). | 3-3, 4-1 |
| **N2** "기록 행 넣기 → FOR UPDATE" 순서가 외래 키의 KEY SHARE 잠금을 올리다 교착함 | 잠금이 **먼저**, 세기는 **`FOR NO KEY UPDATE`**다. 움직임 함수와 재고 설정은 holder·상품을 먼저 잠그고 기록을 넣는다. 문장 단위 건드리기는 이미 들어간 자식의 KEY SHARE와 충돌하지 않는 NO KEY UPDATE로 잠근다. 그래도 서버 동작 여러 문장 사이나 표 사이에서 생기는 40P01은 40001과 똑같이 트랜잭션 전체가 되돌려진다. PostgREST는 40P01을 다시 시도하지 않으므로 **`db.ts`가 40P01을 40001처럼 다시 보낸다**(최대 3번, 짧은 무작위 대기). 다 실패하면 `busy`다. | 3-0, 3-3, 3-4 |
| **N3** "회원 쓰기 길" 정의 때문에 `running_number_needs_part`, `server_number_from_argument`가 회원 서버 동작에 걸리지 않음 | 용어를 둘로 나눴다. **클라이언트 쓰기 칸**(표 API 줄과 그 복사)은 이 두 규칙의 예외 범위다. **회원 손 닿는 칸**(표 API, 회원이 부를 수 있는 서버 동작의 흐름, 그 복사)은 부품 입력 금지 범위다. 흐름 고정점은 설계서의 **모든** 서버 동작에 걸쳐 돈다. 알 수 없는 원천은 자기 자신을 읽는 것으로 본다. 그래서 `claim_bonus`, `spend_coins` 모양이 이제 걸린다. 5절 표를 고쳐 썼다. | 4-1, 5 |
| **N4** 주문 확정 뒤 계정을 지우면 잡힌 재고가 안 돌아옴(재고 고갈) | `hold`를 **`pending`**(잡았지만 끝나지 않음)과 **`done`**(넘겨줌)으로 나눴다. 주문이 지워질 때 pending이었으면, 문장 단위 AFTER DELETE 트리거가 그 주문의 잡기마다 `give_back`을 쓴다. 금액은 지금 수량이 아니라 `−take.amount`이고, 잡기가 있을 때만 쓴다. done은 돌려주지 않는다(H3 유지). 기록표에 `order_ref` 칸(외래 키 없음)을 더했다. | 3-4 |
| **N5** "움직임을 부르면 elevated" 때문에 본문 전체가 RLS를 벗어남 | 검토자 권고 (a)를 따른다. 움직임 함수(와 refill `use`)는 `authenticated`에 EXECUTE를 준다. invoker 서버 동작도 부를 수 있다. 보호는 앱 이름이 붙은 표시값, `in_app`/`app_writable`, 선언된 확인이 맡는다. `move_call_needs_elevated`는 없앴다. `prt_*` 도우미는 여전히 아무에게도 주지 않는다. | 3-3 |
| **N6** 전환 움직임의 `once`가 상태 변경을 실패시킴 | 전환에 묶인 움직임은 `on conflict do nothing`이다. 두 번째는 조용히 아무것도 주지 않는다. `by` 움직임은 `already_done` 오류를 유지한다. | 3-3 |
| **N7** 옮기기의 빈틈 | `unique (holder) where move = 'opening'`(재고는 상품당)를 둔다. 앱을 쓰기 동결한 채 옮긴다. 옮기기 전 이미 잡힌 주문은 잡기가 없으므로 돌려주지 않는다. 옮겨 올 합계와 튀는 값을 만드는 사람에게 보여 주고, "그대로 옮기기 / 0부터"를 고르게 한다. | 7-1 |
| **N8** refill `use(p_n)` | `require(p_n between 1 and max)`를 둔다(NULL 거절). BI가 모든 쓰는 사람에게 `stored := max`, `at := now()`로 넣는다. | 3-5 |
| **R2** 합계 `where` 거절 반대를 받아들이지 않음 | 받아들인다. 잠금이 있어도 회원이 고른 값이 잠긴 채 남는다. `part_where_member_written`은 잠금 여부와 관계없이 적용한다. 예외는 하나다. `where` 칸이 역할만 움직이는 상태 칸이면 허용한다. | 4-1 |
| 정원 `where` 반대 | 받아들여졌다. 남는 B군(대기에서 확정으로 스스로 옮기기)은 알린다. 정원 `where`에 `in`을 쓰면 그 칸에 전환 선언을 요구한다. | 3-1, 8 |
| **L-a** holder 주인 `set_null`이면 계정 삭제가 `holder_owner_fixed`로 막힘 | holder 주인 칸은 `userOnDelete: cascade`여야 한다(`holder_owner_not_cascade`). | 3-3 |
| **L-b** 열 단위 SELECT가 PostgREST `select=*`를 깸 | 기록표는 `security_invoker` 보기 `P__<name>_history`(감춘 칸 없음)로 읽는다. `db.ts`는 보기만 쓴다. | 3-3 |
| **L-c** 플랫폼 쪽에서 잡는 상태로 바로 넣은 주문은 잡기가 없음 | 재고 부품 트리거가 pending/done/release 상태로의 INSERT를 거절한다(`stock_insert_in_hold`). | 3-4 |
| **L-d** 여러 계정으로 받아 한 계정에 모으기 | 플랫폼 구멍은 아니다(보내기의 합은 0). 설계서에 알린다. | 8 |
| **L-e** cascade 때 문장 트리거가 여러 번 돎 | 기록만 한다. 느려질 뿐 결과는 맞다. | 11 |
| 3절 A 트리거 이름 순서 | 컴파일 때 모든 `trg_prt_*`가 `trg_bu`/`trg_lim` 뒤에 정렬되는지 확인한다. 변이 `part_trigger_before_bu`를 둔다(T26). | 3-0 |
| 4절 계정 삭제(R14-cond-9) | **지금 코드의 결함**으로 12절에 넣었다. 부품과 무관하게 먼저 고친다(14절 0단계). | 12, 14 |
| 시험 T21~T27, T1·T5·T8·T12·T16·T20 확장 | 6-1에 넣었다. | 6 |

---

## 2차 개정에서 바뀐 것 (`review-calc-parts-1.md`에 대한 답)

| 지적 | 판정 | 바뀐 것 |
|---|---|---|
| **H1** `by` 움직임이 서버 동작에서 받은 `p_ref`를 그대로 믿음 | 받아들임 | 근거 행을 선언에 넣는다: `ref: {table, user, column?, in?}`. 플랫폼 함수가 안에서 확인하는 것은 다음 네 가지다. 그 행이 있는가, 그 행의 사람이 받는 사람인가, 그 행이 허락된 상태인가, 금액은 그 행에서만 읽는가. `once`는 `ref` 없이 선언할 수 없다. `ref` 없는 회원용 `+` 움직임은 `limit`가 필수다. 회원이 부르는 움직임은 받는 사람을 인자로 받지 않는다(함수가 `uid()`로 찾는다). 3-3, 4-1 |
| **H2** holder의 주인 칸을 서버 동작이 바꿀 수 있음 | 받아들임 | 따로 있는 definer BEFORE UPDATE 트리거가 모든 쓰는 사람에게 `holder_owner_fixed`로 거절한다. owner 역할과 플랫폼 쪽 쓰기도 예외가 없다. 검증기 `part_holder_owner_written`도 둔다. `forOthers`는 INSERT(자동 생성)에만 뜻이 있다. 3-3 |
| **H3** 재고를 주문 상태에서 계산하면 삭제·cascade로 재고가 되살아남 | 받아들임, 모양은 조금 다름 | 재고도 잔액과 같은 **플랫폼 전용 기록표**의 합이다. 기록은 세 가지다. 주문이 잡는 상태로 들어갈 때 `take`(−수량), 풀어 주는 상태로 갈 때 `give_back`(+수량), 사장님 설정 `restock`. 기록은 주문·품목을 외래 키로 가리키지 않는다. 그래서 주문이나 계정이 지워져도 재고는 그대로다. `actor`는 `set null`이다. 커밋 시 안전망은 `stock = Σ 기록`의 엄격한 불변식이고, 이제 자식 표가 하나라서 표현된다. 검토자가 제안한 "끝 상태에서 consumed + 열린 주문의 hold 합"보다 기록 한 종류가 단순해서 이쪽을 골랐다. 3-4 |
| **M1** 여러 행 건드리기의 교착(40P01) | 받아들임 | 건드리기는 문장 단위 AFTER 트리거(전이 표)로 하고, 부모 id를 정렬해 `for update`로 잠근 뒤 갱신한다. `transfer`도 두 holder를 id 순서로 잠근다. 그래도 남는 40P01은 화면에 "잠시 후 다시 시도해 주세요"(`busy`)로 보이고, 호스팅 확인 10에 넣었다. 3-0 |
| **M2** 다시 계산 위치, 권한, RLS에 가려진 부모 | 받아들임 | 다시 계산, 자식 잠금, holder 주인 고정은 모두 **따로 있는 SECURITY DEFINER 트리거**다. 이름은 `trg_bu` 뒤에 돌도록 짓는다. `prt_*` 도우미는 어떤 API 역할에도 EXECUTE를 주지 않는다. 자식 잠금은 owner 역할로 부모를 보므로 RLS에 가려지지 않는다. "부모 없음"은 cascade일 때만이다. 3-0 |
| **M3** 회원 서버 동작이 인자로 단가를 넣을 수 있음(B4 미완) | 받아들임 | 합계의 `price`는 **역할만 쓰는 칸에서 온 `copy`**여야 한다(`part_price_not_copied`). 원천 칸의 "회원 쓰기 길"은 표 API 줄과 회원이 부를 수 있는 서버 동작 흐름을 모두 포함한다. 합계 `where` 칸도 같은 규칙이다. 단, 잠금(freeze)이 있으면 장바구니가 열려 있는 동안의 변경을 허용한다. 정원 `where` 칸에는 **반대한다**(아래). 4-1 |
| **M4** `running_number_needs_part` 우회 | 받아들임 | 문법 맞추기 대신 흐름 분석의 고정점으로 판정한다(자기 자신에서 계산되는 칸이면 해당). 대상은 회원이 표 API로 쓰지 못하는 모든 숫자 칸이다(`action_only`가 아니어도). `time_refill` 예외는 **없앴다.** 하트 쓰기는 플랫폼이 쓰는 `refill` 사용 함수가 맡는다. 계산 캐시(좋아요 수)를 위해 합계에 `count: true`를 더했다. 3-5, 4-1 |
| **M5** `paid_amount_from_argument`가 다른 표만 봄 | 받아들임 | "그 움직임 말고 다른 모든 쓰기"(holder 표 자신 포함)로 넓혔다. 서버 동작을 둘로 나누는 우회는 막을 수 없으므로 설계서에 알린다. 4-1, 8 |
| **M6** `holder: 'arg'` 규칙 없음 | 받아들임 | `holder: 'arg'`는 `by` 서버 동작이 모두 역할 전용일 때만 허용한다. 회원 사이의 이동은 `transfer`만 된다(부른 사람이 내고, 같은 holder끼리는 거절). 4-1 |
| **M7** 옮길 때 잔액이 0이 됨 | 받아들임 | 같은 이전 트랜잭션에서 holder마다 `opening`(이전 잔액) 기록을 남긴다. 재고는 `restock`, 마지막 보너스 시각은 `limit_log`로 옮긴다. 합이 같은지 확인한 뒤에야 엄격한 불변식을 건다. 7-1 |
| **M8** 남은 자리 보기가 보는 사람의 RLS를 따름 | 받아들임 | definer 도우미가 전체를 센다. 단, 보는 사람이 그 부모를 읽을 수 있을 때만 값을 낸다. "다른 사람의 예약 수가 보인다"를 설계서에 알리고 소유자에게 묻는다. 3-1 |
| **M9** 움직임 함수의 보호, 표시값 | 받아들임 | 움직임 함수 앞에 `in_app`/`app_writable` 확인을 둔다. 실행 중 서버 동작 표시값은 앱 이름을 붙여 `'P:name'`으로 바꾼다(`compile.js:535`, `:401` 함께). 재고 설정 RPC의 표시값은 설계서 이름에 쓸 수 없는 글자를 넣는다(`'P:#stock_set'`). ~~더해서 움직임을 부르는 서버 동작은 elevated여야 한다~~ (3차에서 철회, N5). 3-3 |
| **M10** 계정 삭제와 움직임 기록, 제한의 셈 대상 | 받아들임 | 모든 `actor`는 `userOnDelete: set_null`이다. 움직임 `limit`는 받는 사람(holder의 사람)으로 센다. 3-3 |
| **L1** | 받아들임 | 차이 0이면 restock 기록을 넣지 않는다. 건드리기만으로는 `now_on_update`가 바뀌지 않는다. 잠금 조건은 `closed()`로 감싼다. 기록표의 `actor`/`action` 칸은 열 단위 권한으로 감춘다. 부품 그래프의 순환은 `part_cycle`로 거절한다. int8 끝 근처 금액은 역할만 넣을 수 있으므로 그대로 둔다. |
| 검토 질문 5(약해지는 점), 호스팅 확인 9~12 | 받아들임 | 12절 "적용 전 확인"에 넣었다. 계정 삭제가 SERIALIZABLE로 돌지 않을 때(확인 12)를 위한 제안은 3-0에 있다. |

(이 표의 M1 "`for update`", M3 "잠금이 있으면 허용", M9 "elevated 요구"는 3차에서 바뀌었다. 위 3차 표의 N2, R2, N5를 본다.)

**반대하는 것:**
- **M3 중 정원 `where` 칸.** 회원이 자기 예약을 "취소"로 바꾸면 세는 수가 줄 뿐이고, 남에게 손해가 없다. "세는 상태"로 바꾸는 쪽은 그 칸이 불변식의 감시 칸이라 커밋 때 정원 검사를 다시 받는다(`compile.js:473-475`). 그래서 정원 `where` 칸에는 회원 쓰기 길을 허용한다. 합계 `where` 칸은 잠금이 없을 때만 막는다. **(3차에서 합계 쪽은 철회했다(R2). 정원 쪽은 받아들여졌다.)**
- **L1 int8 넘침.** 역할만 넣을 수 있는 값이라 만드는 사람의 선택으로 둔다(검토자와 같은 결론).

---

## 0. 한눈에

| 부품 | 크기 | 하는 일 | 닫는 것 |
|---|---|---|---|
| `cap` 정원 | S | 지금의 `<=` 불변식에 "여러 상태 중 하나" 거르기, 전체를 세는 남은 자리 보기, 쉬운 오류 코드를 더한다 | R12-2 이후의 남은 틈, M8 |
| `total` 합계 | M | 부모 칸 = Σ 수량 × 단가(또는 개수). 플랫폼이 다시 계산하고, 열린 상태를 벗어나면 잠근다 | B1, B2, B4, B5·B6(합계 칸), R10 관찰 |
| `balance` 잔액 | L | 포인트·스탬프·코인 = 플랫폼 전용 기록의 합. 하한이 있고, 선언된 근거 행과 받는 사람 규칙을 플랫폼 함수가 확인한다 | B1, B6, B5(값 쪽), H1, H2, M6 |
| `stock` 재고 | M | 재고 = 플랫폼 전용 기록(입고, 잡기, 돌려주기)의 합. 0 아래로 팔리지 않는다. 넘겨준 주문은 지워도 되돌아오지 않고, 끝나지 않은 주문은 지우면 돌아온다 | H3, N4 |
| `refill` 하트 사용 | S | 지금의 `time_refill` 보기에 플랫폼이 쓰는 "사용" 함수를 더한다. 하트 산술을 모델이 쓰지 않는다 | M4.1(예외 제거) |

공통 원칙:
1. **부품 칸은 그 행의 것이다.** 쓰는 사람이 누구든 그 행의 definer 트리거가 원천에서 다시 계산해 덮어쓴다. 이 트리거는 `trg_bu` 뒤에 돈다.
2. **원천이 바뀌면 원천 쪽 문장 단위 트리거가 부모를 정렬된 순서로 `FOR NO KEY UPDATE`로 잠그고 건드린다.** 플랫폼 함수는 기록 행을 넣기 **전에** 잠근다. 그래서 읽기-쓰기가 쓰기-쓰기 충돌이 되고, 부품끼리는 교착하지 않는다. 남는 40P01은 `db.ts`가 40001처럼 다시 보낸다.
3. **안전망**으로 커밋 시 엄격한 `=` 불변식을 둔다(`compile.js:446-478` 틀, null 면제 없음).
4. **모델은 이름과 상태만 고른다.** 금액, 근거 행, 받는 사람은 플랫폼 함수가 정하거나 확인한다.
5. **낮춰 쓴다.** 기록표는 평범한 설계서 표와 접근 줄로 바뀐 뒤 컴파일된다. 그래서 행렬과 변이 시험이 그 표를 저절로 다룬다.

---

## 1. 지금 무엇이 있고 무엇이 비었나 (확인한 것)

- 불변식은 부모 한 표, 자식 한 표, 개수 또는 한두 칸 곱의 합, 필드=값 하나만 된다(`validate.js:467-521`, `compile.js:446-478`). 칸에 대해서는 `=`과 `<=`만 된다(`validate.js:492`).
- `=` 불변식은 칸이 비면 검사하지 않는다(`compile.js:458`). 그래서 `=` 칸은 선택 칸이어야 한다(`validate.js:493`). R10-1에서 확정된 주문이 합계 없이 남았다(`review-spec-10.md:30,52`).
- 서버 동작이 쓴 계산값은 `=` 불변식이 있으면 받아들인다. 이 면제가 세 곳에 있다: `validate.js:553`, `:608-609`, `action-validator.js:587`. B4는 이 면제를 이용한다.
- 복사 칸은 모든 쓰는 사람에 대해 다시 채워진다(`compile.js:358`, `:389-411`). 서버 동작이 복사 칸에 쓰면 거절된다(`validate.js:595`).
- B1은 열려 있다. `foreignFed`가 복사 칸으로 씨앗을 받지 않는다(`validate.js:540-551`). B2도 열려 있다. `cwDirect`가 serverSet 칸에 false를 낸다(`validate.js:537`).
- `trg_<t>_bu`는 SECURITY INVOKER다(`compile.js:435`). owner 역할 분기 안의 `rowRules`(`:432`)는 클라이언트 쓰기에는 돌지 않는다. 클라이언트 쓰기는 `:433`의 칸 비교를 지난다.
- 횟수 제한 트리거는 따로 있는 definer 트리거다(`compile.js:377-386`). 이 설계의 부품 트리거도 같은 모양을 따른다.
- 서버 동작이 부를 수 있는 앱 스키마 함수는 `is_member_*`뿐이다(`action-validator.js:206`). 의존성 목록은 `compile.js:56`, 검사는 `2026-12-07_app_data_v2.sql:1860-1871`에 있다.
- 실행 중 서버 동작 표시값은 앞부분의 `set_config('app_builder.action', <이름>, true)`가 넣는다(`compile.js:535`). `by` 전환 검사가 이 값을 비교한다(`:401`).
- `require`는 NULL이면 거절한다(`cond is not true`, `2026-12-07_app_data_v2.sql:380-388`).
- 흐름 분석은 ON CONFLICT DO UPDATE의 대입과 `excluded.*`를 따라간다(`action-validator.js:513-518`, `:424`, `:480`).
- `user` 칸은 `userOnDelete: set_null`을 고를 수 있다(`validate.js:153-155`, `compile.js:95`).
- 모든 쓰기 경로는 SERIALIZABLE이 아니면 거절된다(`compile.js:312-314`, `:368`, `:472`). 하네스는 40001만 다시 실행한다(`harness.js:115,151`).

---

## 2. 설계서 모양

새 최상위 키는 `parts: Part[]`이다(`validate.js:15` `TOP_KEYS`에 추가). `time_refill` 보기에는 `use`를 더한다.

```ts
type PartWhere = { field: string; equals: Literal } | { field: string; in: Literal[] };   // in: 새로 더함 (1~10)

type Part =
  | { kind: 'cap'; name: string; table: string; column?: string; value?: number;
      of: { table: string; via: string; count?: true; sum?: string; where?: PartWhere };
      remaining?: { visibleTo: Who[] } }

  | { kind: 'total'; name: string; table: string; column: string;
      of: { table: string; via: string; where?: PartWhere }
          & ({ qty: string; price?: string } | { count: true });   // count: 좋아요 수 같은 계산 캐시
      freeze?: { column: string; open: string[] } }

  | { kind: 'balance'; name: string; table: string; column: string;
      owner: string;                     // holder의 user 칸 (주인, 넣은 뒤 바뀌지 않음)
      floor?: number | null;             // 기본 0. null = 하한 없음 (역할 전용 움직임만 있을 때만 허용)
      moves: Move[] }

  | { kind: 'stock'; name: string; table: string; column: string;
      of: { table: string; via: string; qty: string;                       // 품목 표, 상품 ref, 수량
            order: { via: string; column: string;
                     pending: string[];    // 재고를 잡았지만 아직 넘겨주지 않은 상태 (확정, 만드는중, 준비완료)
                     done: string[];       // 넘겨준 상태 (픽업). 지워도 돌려주지 않음
                     release: string[] } };// 잡은 것을 돌려주는 상태 (거절, 취소)
      set: { who: Who[] } };

type Move = {
  name: string;
  sign: '+' | '-' | 'transfer';
  amount: { value: number } | { fromRef: string } | 'arg';  // fromRef: 근거 행의 칸 (예: 주문 합계)
  ref?: { table: string; user: string; column?: string; in?: string[] };
        // 근거 행: 어느 표의 행인가, 그 행의 사람 칸(받는 사람과 같아야 함), 상태 칸과 허락된 상태
  on: { transition: { table: string; column: string; to: string; from?: string }; holderUser: string }
    | { by: string[]; holder: 'caller' | 'arg' };
  once?: true;            // 근거 행 하나에 한 번 (ref 또는 transition 필수). 회원이 부르는 '+'에 ref가 있으면 필수 (N1)
  limit?: { max: number; per: 'hour' | 'day' | 'week' | 'month' | 'ever' };   // 받는 사람 기준
};

// time_refill에 더함: 플랫폼이 쓰는 사용 함수
type TimeRefill = { …지금 그대로…; use?: { by: string[] } };
```

돈 단위는 `money`(원 단위 `int8`, `compile.js:36`)와 `int`만 쓴다. 통화는 앱 하나에 하나다. 반올림할 곳이 없다. `numeric` 입력은 거절한다.

### 2-1. 예: 카페

```json
"parts": [
  { "kind": "total", "name": "order_total", "table": "orders", "column": "total",
    "of": { "table": "order_items", "via": "order_id", "qty": "qty", "price": "unit_price" },
    "freeze": { "column": "status", "open": ["접수"] } },
  { "kind": "balance", "name": "stamps", "table": "stamps", "column": "stamp_count", "owner": "customer", "floor": 0,
    "moves": [
      { "name": "pickup", "sign": "+", "amount": { "value": 1 }, "once": true,
        "on": { "transition": { "table": "orders", "column": "status", "to": "픽업" }, "holderUser": "customer" } },
      { "name": "redeem", "sign": "-", "amount": { "value": 10 },
        "on": { "by": ["use_coupon"], "holder": "caller" } } ] }
]
```

---

## 3. 컴파일러가 내는 것

### 3-0. 모든 부품의 공통 틀

**트리거 이름과 순서.** PostgreSQL은 같은 이벤트의 트리거를 이름 순서로 부른다. 부품 트리거는 `trg_prt_*`로 짓는다. 그러면 `trg_bi` → `trg_lim` → `trg_prt_*` 순서가 되고, BU에서는 `trg_bu` → `trg_prt_*` 순서가 된다.
- 클라이언트가 부품 칸을 바꾸려 하면 `trg_bu`의 칸 비교(`compile.js:433`)가 `field_not_allowed`로 거절한다.
- 다른 칸만 바꾸면 부품 칸은 old와 같아 비교를 통과한다. 그 다음 `trg_prt_*`가 다시 계산한다(M2.2).
- 이름은 컴파일러가 만든다(설계서 글이 아님). 컴파일러는 모든 `trg_prt_*`가 같은 표의 `trg_bi`, `trg_bu`, `trg_lim`보다 바이트 순서로 뒤인지 **컴파일 때 확인**하고, 아니면 멈춘다. `verify_app`은 트리거 이름 집합(`expected.triggers`)을 이미 고정한다. 변이 `part_trigger_before_bu`(T26)가 이것을 지킨다.

**권한.** 다시 계산, 자식 잠금, holder 주인 고정, 건드리기 트리거는 모두 `security definer`이고 소유자는 `app_P_owner`다. `prt_*` 도우미는 `revoke all … from public, anon, authenticated, service_role`이고 아무에게도 주지 않는다. 지금 `cnt_`/`rec_` 도우미와 같다(`compile.js:234-237`). 그래서 회원이 아무 id의 합을 읽는 길이 없다(M2.1).

**SERIALIZABLE.** 모든 부품 트리거와 함수는 첫 줄에서 `is_serializable()`을 확인한다(`compile.js:472`와 같음). owner 역할의 건드리기는 `app_builder_serial_*` 정책을 거치지 않기 때문에, 이 확인이 닫힘을 지킨다. 예외는 아래 "통째로 지워지는 경우" 하나뿐이다.

**건드리기(M1).** 자식 쪽은 문장 단위 AFTER INSERT, AFTER UPDATE, AFTER DELETE 트리거 세 개다. 각각 `REFERENCING NEW TABLE / OLD TABLE`을 쓴다. **[가정, 확인 13]** 전이 표는 열 목록(`UPDATE OF`)이 있는 트리거에 쓸 수 없고, 이벤트 하나당 트리거 하나여야 한다. 그래서 칸 거르기는 본문 안에서 한다.
```sql
-- 부모 id를 모아 정렬, 잠그고, 갱신 (owner 역할, definer)
with ids as (select distinct x.order_id as id from new_rows x
             union select distinct x.order_id from old_rows x)
select 1 from public."P__orders" p where p.id in (select id from ids) order by p.id for no key update;   -- N2
update public."P__orders" p set total = total where p.id in (select id from ids);
```

**잠금 세기와 순서(N2).**
- 외래 키가 있는 행(품목, 기록)을 넣으면, RI 검사가 부모·holder·상품 행에 `FOR KEY SHARE`를 건다. 여기서 `FOR UPDATE`로 올리면, 같은 일을 하는 두 트랜잭션이 서로 기다려 교착한다.
- 그래서 부품의 모든 잠금은 **`FOR NO KEY UPDATE`**다. 이것은 KEY SHARE와 충돌하지 않는다. 키가 아닌 칸만 바꾸는 `update … set col = col`이 원래 잡는 세기와 같다.
- **플랫폼 함수는 먼저 잠그고 나중에 쓴다.** 움직임 함수, 재고 설정 RPC, refill `use`가 그렇다. holder나 상품을 `FOR NO KEY UPDATE`로 잠근 뒤에 기록 행을 넣는다.
- 문장 단위 건드리기는 자식 행이 이미 들어간 뒤(KEY SHARE를 쥔 채) 돈다. NO KEY UPDATE끼리는 충돌하므로 한쪽이 기다린다. 앞쪽이 커밋하면 기다린 쪽은 SERIALIZABLE에서 40001을 받고 다시 실행된다. 교착이 아니다.
- `transfer`는 두 holder를 `order by id for no key update`로 먼저 잠근다.
- `ORDER BY … FOR NO KEY UPDATE`는 정렬된 순서로 잠근다(LockRows가 Sort 위에 있음, `review-calc-parts-2.md:69`).
- N개 품목을 한 번에 넣어도 부모 갱신은 부모당 한 번이다.

**남는 40P01과 재시도(N2.3).**
- 모델이 쓴 서버 동작이 여러 문장에 걸쳐 다른 순서로 행을 잠그거나(holder H에 움직임 → 주문 갱신 → 전환 움직임이 H′), 표 사이 순서가 엇갈리면 40P01이 날 수 있다.
- 40P01도 40001처럼 **트랜잭션 전체가 되돌려지므로**, 다시 보내도 안전하다.
- PostgREST는 40P01을 다시 시도하지 않는다고 본다. 호스팅 PostgREST가 40001을 다시 시도하는지는 확인 10이다.
- 그래서 **`db.ts`(보호 파일)**가 40P01을 40001과 똑같이 다룬다: 같은 요청을 최대 3번, 50~200ms 무작위 대기 후 다시 보낸다. 다 실패하면 오류 코드 `busy`이고, 화면은 "잠시 후 다시 시도해 주세요"를 보인다.
- 플랫폼 함수 안에서는 다시 시도하지 않는다. SQL 표준 본문은 예외를 잡을 수 없고, 되돌려진 트랜잭션 안에서는 이어 갈 수 없다.
- 하네스는 지금 40001만 다시 실행한다(`harness.js:151`). 하네스 재시도에 40P01을 더하고, 40P01이 몇 번 났는지 따로 센다. T5, T12, T16의 합격 조건은 "부품끼리의 경쟁에서 40P01이 0번"이다.

**`now_on_update`(L1).** 건드리기는 부품 칸만 바꾼다. 그래서 `now_on_update` 규칙(`compile.js:410`, `:428`)은 "부품 칸 말고 바뀐 칸이 있을 때만"으로 바꾼다. `to_jsonb(new) - 부품칸들`과 `to_jsonb(old) - 부품칸들`을 비교한다.

**통째로 지워지는 경우(보조 장치, 12절 R14-cond-9).** 지울 때 부모(또는 holder)가 owner 역할에게도 이미 없으면, 다시 계산할 것이 없다. 이 경우 부품 트리거는 `is_serializable()`보다 **먼저** 돌아간다.
- 주된 고침은 "계정 삭제를 플랫폼의 SERIALIZABLE 함수로만 한다"이다(12절).
- 이것은 그 고침이 빠졌을 때 계정 삭제가 막히지 않게 하는 보조 장치다.
- 엄격한 `=` 불변식과 부품의 하한 검사는 부모가 **남아 있는** 동안에는 절대 건너뛰지 않는다.

### 3-1. cap (정원), 크기 S

지금의 `<=` 불변식으로 낮춰 쓴다. NOT NULL, 빈 입력, 동시 예약은 이미 처리된다(`validate.js:510-514`, `compile.js:455-457`).

더할 것:
1. `where.in`: `compile.js:451`의 `= lit`를 `in (lit, …)`로 바꾼다. 감시 칸은 그대로다(`:473-474`).
2. 남은 자리(M8):
   - definer 도우미 `P.cap_left_<name>(pid)`는 **모든** 자식을 센다. 단, 부르는 사람이 그 부모를 읽을 수 있을 때만 값을 내고, 아니면 null이다. 부모의 읽기 줄로 확인하며, 복사 칸의 `readableBy`와 같은 틀이다(`compile.js:217-222`).
   - 이 도우미는 `authenticated`에 EXECUTE를 준다. 보기(`security_invoker`)가 부르기 때문이다. 직접 불러도 읽을 수 있는 부모의 수만 알 수 있다.
   - 보기는 `select p.id, P.cap_left_<name>(p.id) from <부모> p`다. 부모의 RLS가 행을 거른다.
   - 설계서에 "다른 사람의 예약 수(남은 자리)가 보여요"를 알린다(질문 5).
3. 오류 코드: `invariant_violated`의 detail(부품 이름)을 `schema.ts`에서 `full:<name>`으로 둔다. 화면은 "자리가 다 찼어요"를 보인다.
4. `where` 칸이 회원 손 닿는 칸이어도 된다(2차 판정에서 받아들여짐). 정원은 커밋 때 다시 검사된다.
   - `where`가 `in`(여러 상태)이면 그 칸에 전환 선언을 요구한다(`cap_where_not_governed`).
   - 누가 "대기 → 확정"을 할 수 있는지는 그 전환의 `who`로 설계서에 보인다. 회원이 스스로 할 수 있게 되어 있으면 "회원이 스스로 대기에서 확정으로 옮길 수 있어요(순서 새치기)"를 알린다. 정원 자체는 지켜진다.

### 3-2. total (합계), 크기 M

**부모 칸.** `int8 not null default 0`이다. 내부 `serverSet: {kind:'part'}`(모델은 못 씀)로 표시되므로, `fields`에 들어갈 수 없다(`validate.js:353-356`).

**부모 트리거 `trg_prt_<name>_bi` / `_bu`.** definer이고 모든 쓰는 사람에게 돈다.
```sql
-- bi: new.total := 0;
-- bu (freeze 있음):
if coalesce(old."status" in ('접수'), false) then        -- closed()로 감쌈 (L1)
  new."total" := P.prt_sum_order_total(new."id");
else
  new."total" := old."total";
end if;
-- freeze 없음: 언제나 다시 계산
```
`prt_sum`은 `coalesce(sum(c.qty::int8 * c.unit_price), 0)::int8`이다. `count: true`면 `count(*)`다. `where`를 적용하고, 넘치면 오류로 닫힌다.

**자식 잠금 `trg_prt_<name>_guard`.** BEFORE INSERT / UPDATE / DELETE, definer, 모든 쓰는 사람에게 돈다.
```sql
-- owner 역할로 보므로 RLS가 부모를 가리지 못함 (M2.3)
select p.status into v_s from public."P__orders" p where p.id = coalesce(new.order_id, old.order_id);
if not found then
  if tg_op = 'DELETE' then return old; end if;        -- 부모가 owner에게도 없음 = cascade
  raise exception using errcode = 'P0001', message = 'parent_missing';
end if;
if not coalesce(v_s in ('접수'), false) then raise exception … 'total_frozen'; end if;
-- UPDATE에서 via가 바뀌면 옛 부모도 같은 검사
```
**[가정, 확인 14]** cascade의 RI 질의에서 부모 행은 이미 보이지 않는다.

서버 동작의 데이터 변경 CTE(`with o as (insert into orders …) insert into order_items …`)에서는, 자식 잠금이 같은 문장의 부모 행을 못 볼 수 있다. 이 경우 `parent_missing`으로 닫힌다. 기능 문제일 뿐 틀린 합계는 생기지 않는다. T22로 확인한다.

**건드리기.** 3-0의 문장 단위 트리거다. INSERT/DELETE는 항상, UPDATE는 via·qty·price·where 칸이 바뀐 행만.

**안전망.** 엄격한 `=` 불변식, null 면제 없음.

**가격 시점.** 담는 순간의 가격이다(`copy`, `compile.js:358`, 시나리오 `scenarios.js:71-72`). 질문 4.

**SERIALIZABLE.** 확정(T1)과 품목 추가(T2)가 동시에 오면, 같은 부모 행에 둘 다 쓰므로 한쪽은 40001이다. 다시 실행된 쪽은 `total_frozen`을 받는다. 건드리기가 없어도 SSI 순환과 지연 불변식이 잡는다(`review-calc-parts-1.md:17`).

### 3-3. balance (잔액), 크기 L

**기록표 `P__<name>_moves`.** 낮춰 쓴 설계서 표다.

| 칸 | 타입 | 뜻 |
|---|---|---|
| `holder` | ref → holder, `on delete cascade`, required | 누구의 잔액인가 |
| `move` | enum(선언된 움직임 + `opening`), required | 어떤 움직임인가 |
| `amount` | money, required, `check (amount <> 0)` | 부호 있는 금액 |
| `ref` | uuid, **외래 키 없음**(선택) | 근거 행 id. 근거 행이 지워져도 `once`가 남는다 |
| `actor` | user, `userOnDelete: set_null` | 부른 사람(M10) |
| `action` | text | `'P:name'` 또는 `'P:#transition'` |

- 접근 줄: holder의 읽기 줄마다 `parent: holder` 읽기 줄이 하나씩 생긴다. 쓰기 줄은 없다.
- 열 단위 권한: `authenticated`에는 `actor`, `action`을 뺀 칸만 SELECT를 준다(L1). **[가정, 확인 15]** 행렬과 `verify_app`이 열 단위 권한을 다룬다.
- 읽기는 `security_invoker` 보기 `P__<name>_history`(감춘 칸 없음)로 한다(L-b). 열 단위 권한 때문에 PostgREST의 `select=*`가 기록표에서는 실패하기 때문이다. `db.ts`는 이 보기만 쓴다.
- `once` 움직임마다 부분 고유 색인 `unique (move, ref) where move = '<name>'`를 둔다. 중복 키(23505)는 `already_done`으로 바뀐다(확인 10). 색인 `(holder)`도 둔다.

**holder 표.**
- 부품 칸은 `int8 not null default 0`이다.
- `trg_prt_<name>_bi`: `:= 0`.
- `trg_prt_<name>_bu`(definer, 모든 쓰는 사람):
  ```sql
  if new."customer" is distinct from old."customer" then        -- H2: 주인은 넣은 뒤 고정
    raise exception using errcode = 'P0001', message = 'holder_owner_fixed', detail = 'stamps';
  end if;
  new."stamp_count" := P.prt_sum_stamps(new."id");
  if not coalesce(new."stamp_count" >= 0, false) then           -- floor
    raise exception using errcode = 'P0001', message = 'balance_below_floor', detail = 'stamps';
  end if;
  ```
  이 트리거는 owner 역할, 플랫폼 쪽(`uid()` null), ON CONFLICT DO UPDATE, `update … from`에 모두 돈다. `compile.js:394`가 `forOthers` 칸을 건너뛰는 것과 무관하다.
- holder 주인 칸은 `userOnDelete: cascade`여야 한다(`holder_owner_not_cascade`, L-a). `set_null`이면 계정 삭제가 위 검사에 걸려 막힌다.
- 안전망: 엄격한 `=` 불변식 `holder.col = Σ moves.amount`.

**움직임 함수.** 하나에 하나씩, SQL 표준 `BEGIN ATOMIC`, `security definer`, 소유자 `app_P_owner`다.
- **`authenticated`에 EXECUTE를 준다**(N5, 검토자 권고 (a)). invoker 서버 동작도 부를 수 있으므로 "움직임 때문에 본문 전체가 RLS를 벗어나는" 일이 없다. 2차의 `move_call_needs_elevated`는 없앴다.
- 보호는 세 겹이다.
  - 앱 이름이 붙은 실행 중 서버 동작 표시값(클라이언트가 만들 수 없음, 호스팅 조건 3)
  - `in_app`/`app_writable`
  - 선언된 근거 행·받는 사람 확인
- 스키마 P가 노출되지 않는 것(확인 9)은 겹을 하나 더하는 것이지, 이것에 기대지 않는다. 클라이언트가 직접 불러도 표시값이 없어서 `move_not_allowed`다.
- `prt_*` 도우미는 여전히 아무에게도 주지 않는다.

시그니처는 선언에서 정해지고, 서버 동작이 넘길 수 있는 것만 받는다:

| 움직임 | 인자 |
|---|---|
| `holder: 'caller'`, ref 없음 | `()` |
| `holder: 'caller'`, ref 있음 | `(p_ref uuid)` |
| `holder: 'arg'`(역할 전용) | `(p_holder uuid[, p_ref uuid])` |
| `amount: 'arg'` | 끝에 `p_amount int8` |
| `transfer` | `(p_to uuid, p_amount int8)` |

```sql
create function P."stamps_refund"(p_ref pg_catalog.uuid) returns void
  language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('P') and app_builder.app_writable('P'), 'not_allowed');                 -- M9.1
  select app_builder.require(coalesce(pg_catalog.current_setting('app_builder.action', true), '')
                             operator(pg_catalog.=) any (array['P:request_refund']), 'move_not_allowed');                  -- M9.2
  -- 받는 사람: 부른 사람 자신 (holder: 'caller'). 없으면 만든다(주인 = uid)
  insert into public."P__stamps" (customer) values (app_builder.uid()) on conflict (customer) do nothing;
  -- N2: 기록을 넣기 전에 holder를 NO KEY UPDATE로 잠금
  select 1 from public."P__stamps" h where h.customer = app_builder.uid() for no key update;
  -- H1: 근거 행 확인 (표, 사람, 상태). 이 움직임의 선언: ref {table: orders, user: customer, column: status, in: ['거절']}, once (N1)
  select app_builder.require(exists (select 1 from public."P__orders" r
           where r.id = p_ref and r.customer = app_builder.uid() and r.status operator(pg_catalog.=) any (array['거절'])), 'bad_ref');
  -- limit (있으면): 받는 사람 기준 (M10)
  -- once: unique (move, ref) 색인. 두 번째는 23505 → already_done
  insert into public."P__stamps_moves" (holder, move, amount, ref, actor, action)
    select h.id, 'refund', (select r.total from public."P__orders" r where r.id = p_ref), p_ref, app_builder.uid(),
           pg_catalog.current_setting('app_builder.action', true)
    from public."P__stamps" h where h.customer = app_builder.uid();
  update public."P__stamps" set stamp_count = stamp_count where customer = app_builder.uid();  -- 건드리기
end;
```
이 예는 N1의 규칙을 모두 만족한다:
- 근거 행의 `customer`는 `forOthers` 없는 `serverSet uid`다.
- `ref.in`(`거절`)으로 가는 전환은 사장님 전용이다(`cafe.js:65-66`).
- 회원이 만든 주문은 `접수`로 시작한다(`compile.js:363`).
- `fromRef`(`total`)는 부품 칸이다.
- `once`다.
- 금액:
  - `value`: 상수.
  - `fromRef`: **확인한 근거 행에서만** 읽는다.
  - `'arg'`: `require(p_amount > 0)`.
  - 0인 금액은 기록하지 않는다(`fromRef`가 0이면 `nothing_to_move`).
- `holder: 'arg'`(역할 전용):
  - holder가 있어야 한다.
  - `ref`가 있으면 `r.<user> = (holder의 주인)`이어야 한다.
- `transfer`:
  - 부른 사람의 holder에서 빼고 `p_to`에 더한다.
  - `p_to`는 부른 사람의 holder와 달라야 한다(`same_holder`).
  - 두 holder를 id 순서로 잠근다.
- `limit`:
  - `limit_log`에 `tbl = '<part>.<move>'`, `owner = 받는 사람의 user`로 센다(`compile.js:234-237` 틀).
- `once`:
  - `ref`나 `transition` 없이는 선언할 수 없다(`once_needs_ref`).
  - `by` 움직임에서 두 번째는 `already_done` 오류다.
  - 전환에 묶인 움직임에서는 `insert … on conflict (move, ref) where move = '<name>' do nothing`이다(N6, N11: 대상을 적어서 다른 고유 색인 충돌은 오류로 남는다). 허락된 전환이 `to` 상태로 다시 들어와도 직원의 상태 변경이 실패하지 않고, 두 번째는 조용히 아무것도 주지 않는다.
- 회원이 부르는 `+` 움직임의 한도(N1, 검증기 4-1):
  - 근거 행이 있으면 언제나 `once`다.
  - 근거 행은 회원 손이 닿지 않아야 한다. 아니면 `limit`가 필수이고 설계서에 알린다.
  - 근거 행이 없으면 `limit`가 필수다.
- 표시값(M9.2):
  - 실행 중 서버 동작 표시값을 앱 이름 포함 `'P:name'`으로 바꾼다. `compile.js:535`의 `set_config`과 `:401`의 비교 둘 다다.
  - 플랫폼 RPC는 `'P:#…'`를 쓴다. 이 값은 설계서 이름 규칙(`names.js`의 IDENT)으로 만들 수 없다.
  - **표시값 지우기(N9).** 지금 표시값은 커밋까지 남는다. 컴파일러가 `returns void` 서버 동작의 마지막 문장으로 `select pg_catalog.set_config('app_builder.action', '', true)`를 붙인다. 값을 돌려주는 서버 동작이 움직임을 부르는 경우, 확인 18이 호스팅에서 통과할 때까지 그 움직임은 역할 전용 서버 동작에서만 부를 수 있다(`move_from_returning_action`, 오류). 주된 막기는 앱 역할의 `pg_graphql` 사용 권한 회수다(12절 확인 18). 한 API 요청이 두 번 부르기를 한 트랜잭션에서 하지 못하게 한다.

**전환에 묶인 움직임.** 전환 표에 문장 단위 AFTER UPDATE 트리거를 단다(definer).
- 새로 `to` 상태가 된 행마다 `holderUser`의 holder를 찾거나 만든다.
- holder를 id 순서로 `FOR NO KEY UPDATE` 잠근다(N2).
- 그 행을 근거 행(`ref = 행 id`)으로 기록한다(`once`면 `on conflict (move, ref) where move = '<name>' do nothing`, N11).
- holder를 건드린다.
- `+` 움직임인데 그 전환을 회원이 할 수 있으면(`who`에 member, 또는 회원이 부를 수 있는 `by`), `limit`가 필수다(`member_plus_unbounded`).
- `actor`는 `uid()`, `action`은 `'P:#transition'`이다.
- 자동 생성 조건(`balance_holder_not_creatable`): holder에 `unique [[owner]]`가 있고, owner 칸이 `serverSet uid` + `forOthers`이며, 다른 필수 칸에는 기본값이 있다. `forOthers`는 이 INSERT에만 쓰이고, 이후 주인 칸은 위 트리거가 고정한다.

**holder 삭제.** `delete` 접근 줄이 있으면 거절한다(`balance_holder_deletable`). 계정 삭제는 holder와 기록을 함께 지운다(통째로 지워지는 경우, 3-0).

**서버 동작 허용 목록.** `action-validator.js:206`에 `P.<part>_<move>`를 더한다. 정규식이 아니라 **컴파일러가 만든 정확한 이름 목록**으로 대조한다. `assert_function`의 의존성 목록(`compile.js:56,543`)에도 그 이름들을 넣는다. **[가정, 확인 11]** `function_deps`가 앱 스키마 함수를 이름으로 대조할 수 있다.

### 3-4. stock (재고), 크기 M (H3·N4 반영)

**기록표 `P__<name>_moves`.** 잔액과 같은 틀이다.

| 칸 | 뜻 |
|---|---|
| `product` | ref → 상품, cascade |
| `kind` | enum: `restock` / `take` / `give_back` / `opening` |
| `amount` | money, `<> 0` |
| `item` | uuid, **외래 키 없음**. 품목 id. `take`, `give_back`일 때 |
| `order_ref` | uuid, **외래 키 없음**. 주문 id. `take`, `give_back`일 때(N4) |
| `actor` | user, `set_null` |

- 고유 키: `unique (kind, item) where kind in ('take','give_back')`, `unique (product) where kind = 'opening'`(N7).
- 읽기: 상품의 읽기 줄을 `parent`로 따르고, 보기 `P__<name>_history`로 읽는다(L-b). 쓰기 줄은 없다.

**상품 칸.** 상품의 `stock`은 `int8 not null default 0`이다.
- `trg_prt_<name>_bu`(definer)가 `new.stock := Σ moves.amount`로 계산하고, 0보다 작으면 `out_of_stock`을 낸다.
- 안전망은 엄격한 `=` 불변식 `stock = Σ moves.amount`다.

**세 가지 상태 묶음(N4).**

| 묶음 | 뜻 | 카페 예 |
|---|---|---|
| `pending` | 재고를 잡았지만 아직 넘겨주지 않음 | 확정, 만드는중, 준비완료 |
| `done` | 넘겨줌. 끝 | 픽업 |
| `release` | 잡은 것을 돌려주고 끝 | 거절, 취소 |

**주문 상태 트리거.** 주문 표에 문장 단위 AFTER UPDATE 트리거(definer)를 단다.
- 잡지 않는 상태 → `pending`(또는 바로 `done`): 품목마다 `take`(−수량, `order_ref` = 주문)를 기록한다.
- `pending` → `done`: 기록 없음. 이미 잡은 것이 그대로 소비로 남는다.
- `pending` → `release`: 그 주문의 `take`마다 `give_back`(= `−take.amount`)을 쓴다. **지금 수량이 아니라 잡은 기록에서 계산하고, 잡기가 있을 때만 쓴다**(옮기기 전에 이미 잡혀 있던 주문, N7.3).
- 순서(N2): 관련 상품을 id 순서로 `FOR NO KEY UPDATE` 잠그고, 기록을 넣고, 건드린다. 모자라면 상품 트리거가 `out_of_stock`을 내고 확정 전체가 되돌려진다.

**주문 삭제 트리거(N4).** 주문 표에 문장 단위 `AFTER DELETE … REFERENCING OLD TABLE` 트리거(definer)를 단다. 지워진 주문 중 `old.status`가 `pending`이었던 것마다, `take`가 있고 `give_back`이 없는 품목에 `give_back`을 쓴다(`order_ref`로 찾음, 품목 행은 이미 없어도 됨).
- `done`이었던 주문은 아무것도 돌려주지 않는다. 픽업한 물건이 되살아나지 않는다(H3 유지).
- 계정을 지워 잡힌 재고를 묶어 두는 공격(N4)이 막힌다. 확정 → 계정 삭제를 하면 재고가 돌아온다.
- 이 트리거는 "통째 삭제"(3-0)에서도 돌아야 한다. 계정 삭제가 플랫폼 SERIALIZABLE 함수로만 일어나면(12절) 문제가 없다. 상품 행이 남아 있으므로 `is_serializable()`을 건너뛰지 않는다.

**INSERT(L-c).** 재고 부품 트리거가 `pending`/`done`/`release` 상태로 바로 들어오는 주문 INSERT를 거절한다(`stock_insert_in_hold`). 플랫폼 쪽(`uid()` null)도 예외가 없다. 클라이언트 INSERT는 이미 기본 상태로 강제된다(`compile.js:363`).

**검증기가 상태 기계를 강제한다(`stock_states`):**
- (a) `pending`에서 나가는 전환은 `pending`, `done`, `release`로만 간다.
- (b) `done`과 `release`에서는 나가는 전환이 없다.
- (c) 처음 상태는 세 묶음 어디에도 속하지 않는다.
- (d) 세 묶음은 겹치지 않는다.

그래서 품목 하나에 `take`는 많아야 한 번, `give_back`도 많아야 한 번이다. 고유 키가 DB에서도 보장한다. 취소를 두 번 해도 재고는 한 번만 돌아온다.

**품목 잠금.** 주문이 세 묶음 중 하나에 있으면 품목을 넣고, 고치고, 지울 수 없다(`order_locked`). 3-2의 자식 잠금 틀과 같다.

**삭제 정리:**

| 무엇이 지워지나 | 재고 |
|---|---|
| pending 주문(계정 삭제 포함) | 돌아온다 |
| done 주문 | 그대로(소비) |
| 열린 주문(아직 잡지 않음) | 영향 없음 |
| 직원 계정 | `actor`만 비워진다 |
| 상품 | 기록도 cascade로 지워진다 |

**재고 설정 RPC `public.P__<name>_set(p_row, p_count)`.**
- 플랫폼 고정 틀이고, 서버 동작 앞부분과 같은 보호를 둔다. 표시값은 `'P:#<name>_set'`, who는 `set.who`다.
- 순서: 상품을 `FOR NO KEY UPDATE` → `require(p_count >= 0)` → 차이가 0이 아니면 `restock` 기록 → 건드리기.

**동시성.** 마지막 1개를 두 사람이 동시에 확정하면, 둘 다 상품 행의 NO KEY UPDATE를 원하므로 하나는 기다리고, 앞쪽이 커밋한 뒤 40001로 다시 실행되어 `out_of_stock`을 받는다. 여러 상품은 id 순서로 잠근다.

### 3-5. refill (하트 사용), 크기 S (M4.1, N8)

- `time_refill` 보기(`compile.js:496-500`)에 `use: {by}`가 있으면, 플랫폼이 `P.<name>_use(p_n int)`(definer)를 만든다. `authenticated`에 EXECUTE를 주고, 표시값으로 지킨다(움직임 함수와 같음, N5).
- 본문 순서:
  1. 표시값, `in_app`/`app_writable`, `serializable` 확인
  2. `require(p_n between 1 and <max>)`(NULL 거절, N8)
  3. 부른 사람의 행을 `FOR NO KEY UPDATE`로 잠금
  4. 지금 하트(보기와 같은 식)를 계산하고 `p_n` 이상인지 확인(`no_hearts`)
  5. `stored := 지금 − p_n`, `at := now()`
  
  arcade `spend_heart`(`arcade.js:56`)와 같은 뜻이다. 쓰는 순간 차오르던 중간 시간은 버린다(지금과 같음).
- `trg_prt_<name>_bi`(definer, 모든 쓰는 사람): `stored := max`, `at := now()`(N8). 회원이 만든 지갑도 가득 찬 상태로 시작한다. 모델이 고른 기본값은 쓰이지 않는다.
- `stored`/`at` 칸은 부품 칸이 되어 서버 동작이 직접 쓸 수 없다.
- 이것으로 `running_number_needs_part`의 예외가 없어진다.

### 3-6. RLS, action_only, 전환과의 관계

- 부품 칸은 serverSet 칸이므로 클라이언트가 바꿀 수 없다(`compile.js:413`, `:433`). INSERT 값은 `trg_prt_*_bi`가 덮어쓴다.
- elevated 서버 동작은 RLS를 우회하지만 트리거는 우회하지 못한다.
- `freeze.column`, 재고의 상태 칸, 정원 `where`(`in`일 때) 칸에는 전환이 선언되어 있어야 한다(`part_state_not_governed`, `cap_where_not_governed`). 그 칸은 required와 기본값을 가진다(`validate.js:391-393`).
- 부품 그래프는 순환하지 않아야 한다(`part_cycle`). 예: holder 표가 같은 부품의 전환 표나 재고 원천이면 안 된다.
- 공유와 전용 두 대상 모두 같은 틀이다.

---

## 4. 검증기

### 4-1. 새 규칙 (모두 오류)

**두 가지 용어(N3).** 2차의 "회원 쓰기 길" 하나로는 규칙이 스스로를 꺼 버렸다. 예: `claim_bonus`의 `coins`는 회원 서버 동작이 쓰므로 "길이 있음"이 되어, `running_number_needs_part`의 대상에서 빠졌다. 그래서 둘로 나눈다.

| 용어 | 뜻 | 쓰는 곳 |
|---|---|---|
| **클라이언트 쓰기 칸** | (i) `who`가 `member` 또는 `anyone`인 create 줄(N10), 또는 그 칸을 포함하는 update 줄(`fields` 없으면 serverSet 아닌 모든 칸) + (iii) 그런 칸의 `copy`(몇 단계든) | `running_number_needs_part`, `server_number_from_argument`의 **예외** 범위. 클라이언트가 어차피 마음대로 쓰는 칸이라 막아도 소용이 없다 |
| **회원 손 닿는 칸** | 클라이언트 쓰기 칸 + (ii) `who`에 `member`나 `anyone`이 든 서버 동작(N10)의 흐름이 닿는 칸(인자, 클라이언트 칸, 계산, 알 수 없는 원천 무엇이든) + 그런 칸의 `copy` | 부품 입력 금지(`part_price_not_copied`, `fromref_member_reachable`, `part_where_member_written`, `ref_member_reachable`) |

- 이 절의 다른 규칙에서도 "회원"은 `member` 또는 `anyone`을 뜻한다(N10). `anyone` 줄과 서버 동작은 적어도 `member`만큼 클라이언트 손에 있다.
- N1 ③의 "역할 전용"은 `from: '*'` 전환을 포함하고, `by` 서버 동작은 `who`가 역할만일 때만 역할 전용이다.
- 역할 줄(`{role}`)은 둘 다에 넣지 않는다. 앱 안 역할이 쓰는 값은 만드는 사람의 선택이다.
- 흐름 고정점은 설계서의 **모든** 서버 동작에 걸쳐 돈다(`validate.js:540-551`의 `foreignFed`와 같은 방식). 그래서 "A는 `tmp = coins + 1`, B는 `coins = tmp`"도 잡는다.
- **알 수 없는 원천**(`unknown`)은 자기 자신을 읽는 것으로, 그리고 회원 손이 닿는 것으로 본다(기본 거절).
- 정의는 `validate.js:535-551`의 `cwDirect`/고정점을 넓혀서 만든다. B2 고침(4-2)과 같은 곳이다.

| 코드 | 조건 | 쉬운 말 |
|---|---|---|
| `part_column_written` | 서버 동작이 부품 칸(합계, 잔액, 재고, refill의 stored/at)에 넣음 | "합계는 플랫폼이 계산해요. 직접 넣을 수 없어요." |
| `part_price_not_copied` | 합계의 `price`가 `copy`가 아니거나, 그 원천이 회원 손 닿는 칸 | "단가를 손님이 정할 수 있어서 합계를 믿을 수 없어요. 단가는 사장님이 정한 메뉴 가격에서 가져와야 해요." |
| `part_where_member_written` | 합계 `where` 칸이 회원 손 닿는 칸. **`freeze`가 있어도 적용**(R2: 회원이 고른 값이 잠긴 채 남아, 부엌은 만들고 합계에는 빠짐). 허용 예외: `where` 칸이 전환이 선언된 상태 칸이고, 그 칸으로 가는 전환이 모두 역할 전용(또는 역할 전용 `by`) | "손님이 품목을 합계에서 뺄 수 있게 되어 있어요." |
| `fromref_member_reachable` | 움직임의 `fromRef` 칸이 부품 칸이 아니고 회원 손 닿는 칸이거나, `not_negative`가 없음(N1.3) | "돌려줄 금액을 손님이 정할 수 있게 되어 있어요." |
| `part_input_unbounded` | `qty`에 `range`(min ≥ 1, max)가 없음, 원천 가격에 `not_negative`가 없음 | "수량에 1개 이상, 최대 몇 개를 정해야 해요." |
| `part_input_not_integer` | 부품 입력이 int/money가 아님 | "금액과 수량은 정수만 돼요." |
| `part_overlap`, `part_cycle` | 한 칸을 두 부품이 가짐 / 부품끼리 순환 | 내부 오류 |
| `part_state_not_governed`, `cap_where_not_governed`, `stock_states`, `stock_insert_in_hold` | 3-1, 3-4, 3-6 | "주문 상태가 정해진 순서로만 바뀌어야 재고를 셀 수 있어요." |
| `part_holder_owner_written` | 서버 동작이 holder의 주인 칸에 넣음(INSERT의 `uid()` 말고) | "포인트 카드의 주인은 바꿀 수 없어요." |
| `holder_owner_not_cascade` | holder 주인 칸이 `userOnDelete: cascade`가 아님(L-a) | 내부 오류 |
| `balance_holder_deletable`, `balance_holder_not_creatable` | 3-3 | "포인트 줄은 지울 수 없어요." |
| `move_not_declared` | 서버 동작이 선언되지 않은 움직임을 부름. 움직임의 `by`에 그 서버 동작이 없음 | 내부 오류 |
| `once_needs_ref` | `once`에 `ref`/`transition`이 없음 | 내부 오류(모델 수정) |
| `member_plus_needs_once` | 회원이 부를 수 있는 `+` `by` 움직임에 `ref`가 있는데 `once`가 없음(N1.1) | "같은 주문으로 포인트를 여러 번 받을 수 있게 되어 있어요." |
| `ref_member_reachable` | 회원이 부를 수 있는 `+` 움직임의 근거 행이 회원 손 닿는 범위이고, `limit`도 없음. "손 닿지 않음"은 네 조건이 모두 참일 때다. ① `ref.user`가 `forOthers` 없는 `serverSet uid` ② `ref.in`과 `ref.column`이 있음 ③ `ref.in` 상태로 가는 전환이 모두 역할 전용(`who`가 역할만, `by`는 역할 전용 서버 동작만) ④ 회원 create 줄이 있으면 그 표의 처음 상태(기본값)가 `ref.in`에 없음(`compile.js:363`이 클라이언트 INSERT를 기본 상태로 강제) (N1.2) | "손님이 직접 만드는 기록(출석, 글)으로 포인트를 주게 되어 있어요. 하루 몇 번인지 정해야 해요." |
| `member_plus_unbounded` | 회원이 부를 수 있는 `+` 움직임에 근거 행이 없는데 `limit`가 없음. 전환에 묶인 `+` 움직임인데 그 전환을 회원이 할 수 있고 `limit`가 없음 | "포인트를 무한히 받을 수 있게 되어 있어요. 하루 몇 번인지 정해야 해요." |
| `holder_arg_needs_role` | `holder: 'arg'`인데 `by` 서버 동작 중 하나라도 `who`에 `member`가 있음(M6) | "다른 사람의 포인트를 회원이 바꿀 수 있게 되어 있어요. 회원끼리는 '보내기'만 돼요." |
| `amount_arg_needs_role` | `amount: 'arg'`인데 아래 허용 경우가 아님 | "금액을 사용자가 정하게 되어 있어요. 지금은 못 만들어요." |
| `paid_amount_from_argument` | `amount: 'arg'` 빼기 움직임을 부르는 서버 동작이, 그 움직임 말고 **다른 어떤 쓰기든**(holder 표 자신 포함) 함(M5) | "물건값을 사용자가 정할 수 있게 되어 있어요. 값은 상품 가격에서 가져와야 해요." |
| `running_number_needs_part` | **클라이언트 쓰기 칸이 아닌** 숫자 칸 X에 어떤 서버 동작이든 쓰는데, 모든 서버 동작에 걸친 흐름 고정점에서 X의 원천에 X 자신(다른 칸을 거쳐도), 집계, 같은 표의 다른 행, 알 수 없는 원천 중 하나가 있음. ON CONFLICT의 대상 칸·`excluded`, CTE, 부질의, 두 단계 거치기, `max()+1`을 포함한다(M4.2, N3) | "코인처럼 쌓이고 쓰이는 값은 플랫폼 잔액 부품으로 만들어야 해요. 개수를 세는 값이면 합계(개수) 부품을 쓰세요." |
| `server_number_from_argument` | `who`에 `member`가 든 서버 동작이 **클라이언트 쓰기 칸이 아닌** 숫자 칸을 인자에서(흐름 고정점으로 거쳐서라도) 채움(N3) | "금액을 앱 사용자가 정하게 되어 있어요. 지금은 못 만들어요." |

N3 뒤에 이 두 규칙이 무엇에 걸리나(옮기기 전의 예시 명세 기준):

| 서버 동작 | 칸 | 걸리는 규칙 |
|---|---|---|
| arcade `claim_bonus` | `coins = coins + 10` | `running_number_needs_part` |
| arcade `spend_coins` | `coins - p_cost` | 둘 다 |
| arcade `spend_heart` | `hearts_stored = least(…) - 1` | `running_number_needs_part`(refill로 옮김) |
| cafe `add_stamp` | `on conflict … stamp_count + 1` | `running_number_needs_part` |
| cafe `confirm_order` | `total = (select sum …)` | `running_number_needs_part`(집계), `equality_invariant_retired` |
| ledger `transfer` | `entries.amount = ±p_amt` | 걸리지 않음(`entries.amount`는 클라이언트 쓰기 칸) |

그래서 이 규칙들은 **7절의 옮기기와 함께 켠다**(14절).

`amount: 'arg'`가 허용되는 경우:
- (a) `by` 서버 동작이 모두 역할 전용(사장님 적립, 부분 환불)
- (b) `transfer`(부른 사람이 냄)
- (c) 부른 사람 자신의 `-`이면서 `paid_amount_from_argument`에 걸리지 않음(자기 손해뿐)

### 4-2. 같이 닫는 기계적 수정

- B1: `foreignFed` 씨앗에 모든 `copy` 칸을 넣는다(`validate.js:540` 앞).
- B2: copy 칸은 원천 칸으로 판정한다(`validate.js:537`을 고침).

### 4-3. 바뀌는 것, 기대는 것

- `invariants`의 `op: '='`은 모델이 쓸 수 없다(`equality_invariant_retired`). 그래서 면제 세 곳(`validate.js:553`, `:608-609`, `action-validator.js:587`)이 모델 입력에서 사라진다. `<=`와 `value` 비교는 남는다.
- `computed_value_needs_invariant`(`validate.js:613`)의 안내는 합계(합 또는 개수) 부품을 가리키게 바꾼다. `computed_value_unguarded`(`:614`)는 그대로 "지금은 못 만들어요"다.
- 기대는 것:
  - `invariant_input_optional`(`validate.js:510`)
  - `check_column_optional`(`:228`)
  - 유한성(`compile.js:41,92,534`)
  - `state_change_not_declared`(`validate.js:592`)와 `by` 표시값(`compile.js:401`, 앱 이름 포함으로 바뀜)
  - `copy_column_written`(`validate.js:595`)과 복사 다시 채우기(`compile.js:409`)
- 행렬 시작 값(`matrix.js:88-90`)에 "부품 칸은 0, 기록표는 비어 있음"을 더한다.

---

## 5. B1, B2, B4, B5, B6

| 항목 | 부품 뒤 | 근거 |
|---|---|---|
N3의 용어 나누기 뒤에 다시 따졌다. 각 줄은 **명시한 시험이 통과해야** 참이다.

| 항목 | 부품 뒤 | 무엇에 기대나 |
|---|---|---|
| B1 | **닫힘.** 부품 칸에 서버 동작이 쓰면 `part_column_written`. 클라이언트 쓰기 칸이 아닌 숫자 칸에 다른 표 값으로 누적하면 `running_number_needs_part`(이제 회원 서버 동작에도 걸림). 숫자가 아닌 칸은 4-2의 복사 씨앗 | 모든 서버 동작에 걸친 흐름 고정점, 알 수 없는 원천은 기본 거절. T8 |
| B2 | **닫힘.** 합계 칸은 쓸 수 없다. 가격은 회원 손 닿지 않는 원천의 copy만 된다. 그 밖의 서버 전용 칸은 4-2(복사 칸을 원천으로 판정) | T7, 4-2 단위 시험 |
| B4 | **닫힘.** `=` 불변식은 모델이 못 쓴다. `price`와 `where`는 회원 손 닿지 않는 칸만 된다(`where`는 잠금이 있어도, R2). 회원 서버 동작이 인자로 단가를 넣는 모양도 손 닿는 칸이라 거절된다 | T7, T27 |
| B5 | **부품 칸에서 닫힘.** 금액과 근거 행은 플랫폼이 정하거나 확인한다(H1, N1). **남는 것:** 서버 동작이 회원이 쓴 값(점수)을 보고 선언된 움직임을 "부를지 말지" 정하는 것. 손 닿는 근거 행 위의 보상은 `limit` 필수 + 알림 | 알림(8절). T1 확장 |
| B6 | **부품 칸과 클라이언트 쓰기 칸이 아닌 숫자 칸에서 닫힘**(`server_number_from_argument`가 이제 회원 서버 동작에 걸림, N3). **남는 것:** (c) 자기 잔액을 자기가 정한 만큼 빼기(남 손해 없음), 역할이 정한 금액(만드는 사람의 선택), 서버 동작을 둘로 나눈 "쓴 적이 있으면 보상"(M5, 막을 수 없음), 여러 계정으로 받아 보내기로 모으기(L-d, 합 0) | 알림. T8 확장 |
| 클라이언트 쓰기 칸 | **닫는 대상이 아님.** 표 API로 회원이 직접 쓰는 숫자(판매글 가격, 가계부 금액)는 원래 그 회원이 정하는 값이다. 그런 칸을 합계나 잔액처럼 쓰면 부품 입력 규칙에 걸린다 | — |

---

## 6. 시험

### 6-1. 반드시 있어야 하는 하네스 시험

모두 두 대상에서, 재시도 흉내와 함께 돌린다. 각 시험의 변이(6-2)가 죽어야 한다. T1~T15는 `review-calc-parts-1.md:121-138`의 시험이다.

| 시험 | 내용 |
|---|---|
| T1 (H1, N1 확장) | `once` 움직임에 무작위 ref 두 개 → 0건, `bad_ref`. 남의 주문 id로 `fromRef` 환불 → `bad_ref`, 적립 없음. 허락 안 된 상태의 자기 주문 → `bad_ref`. 검증: `once` 없는 회원 `+` ref 움직임 → `member_plus_needs_once`. 회원이 만드는 근거 행에 `limit` 없는 `once` 움직임 → `ref_member_reachable`. 회원이 쓰는 칸의 `fromRef` → `fromref_member_reachable` |
| T2 (cascade, M2.3) | 잠긴 주문 삭제(owner 역할, 계정 삭제 cascade) → 품목이 지워지고 `total_frozen` 없음. 주문을 읽을 수 없는 역할이 잠긴 주문의 품목을 고침 → `total_frozen` |
| T3 (H2) | 서버 동작, 표 API, `on conflict do update`, `update … from`으로 holder 주인을 바꿈 → `holder_owner_fixed` |
| T4 (H3) | 주문 → 픽업 → 손님 계정 삭제 → 재고 그대로. 직원 입고 → 직원 계정 삭제 → 재고 그대로, 이후 취소 성공 |
| T5 (M1, N2) | 200회씩: 상품 두 개를 반대 순서로 담은 확정 50개 동시, 같은 상품 확정 동시, 같은 장바구니에 품목 동시 추가(기기 두 대), A→B / B→A 보내기 동시 → **40P01 0건**(하네스가 40P01을 따로 셈), 결과는 하나씩 했을 때와 같음 |
| T6 (M2.1, N5) | `authenticated`로 직접 SQL을 열어 `prt_*`를 부름 → 권한 없음. 움직임 함수와 refill `use`를 표시값 없이 부름 → `move_not_allowed` |
| T7 (M3, M6) | 회원 서버 동작이 인자로 `unit_price`를 씀, 회원 서버 동작에서 `holder: 'arg'` `-` 움직임 → 둘 다 검증에서 거절 |
| T8 (M4, N3 확장) | 가짜 time_refill, `on conflict … t.c + excluded.c`, `max()+1`, 두 단계 거치기(서버 동작 두 개에 걸친 `tmp` 중계 포함), 부질의 `x.c + 1`, serverSet 없는 숫자 칸 → 모두 `running_number_needs_part`. `who: member` 서버 동작의 `coins = coins + 10`(`claim_bonus` 모양) → `running_number_needs_part`. `coins - p_cost`(`spend_coins` 모양) → `server_number_from_argument`. 클라이언트 쓰기 칸(`entries.amount`)에 인자 → 걸리지 않음 |
| T9 (M7) | 데이터가 있는 arcade·카페를 옮김 → 잔액 그대로, 불변식 성립, 옮기기 전후로 보너스 두 번 못 받음 |
| T10 (M8) | 자기 예약만 보이는 회원이 남은 자리 보기를 읽음 → 정원 − 전체 예약 수. 못 읽는 부모의 도우미 직접 호출 → null |
| T11 | 확정 ‖ 품목 추가 200회 → 합계에 들어갔거나 `total_frozen`. 불일치와 사라진 품목은 0 |
| T12 (N2) | 잔액 25에서 10씩 동시 사용 10개, 200회 → 매번 정확히 2개 성공, 40P01 0건. 동시 `claim_bonus` → 하루 1번 |
| T13 | owner 역할의 `total = 1` / `coins = 999` / `stock = 999` → 다시 계산된 값. 동결된 앱에서 움직임 → 거절 |
| T14 (M10) | 전환 움직임을 만든 직원 계정 삭제 → 삭제 성공, 잔액 변화 없음 |
| T15 | 새 객체(움직임 함수 본문, 부품 트리거, 기록표 정책, 열 권한)를 하나씩 바꾸거나 지운 뒤 `verify_app`/`verify_dedicated` → 모두 잡힘 |
| T16 (N2) | 재고 상태 기계: 확정 → 거절 → (전환 없음) / 확정 → 거절 두 번 시도 → 재고는 한 번만 돌아옴. 마지막 1개 동시 확정, 200회 → 매번 1명 성공, `out_of_stock` 1명, 40P01 0건 |
| T17 | 서버 동작 표시값: 다른 앱의 같은 이름 서버 동작 표시값(`Q:use_coupon`)으로는 움직임 불가(설정을 슈퍼유저로 심어 확인). 설계서 이름으로 `'#stock_set'` 흉내 → 검증 거절 |
| T18 | `transfer`: 같은 holder → `same_holder`. 모자란 잔액 → `balance_below_floor`. 받는 사람 holder 없음 → 거절 |
| T19 | `now_on_update` 칸은 품목 추가(건드리기)로 바뀌지 않음 |
| T20 (R14-cond-9, 확장) | READ COMMITTED로 `auth.users` 한 줄을 지움. 그 사람은 카페 주문, 정원 있는 예약, 잔액 holder를 가짐. **지금 코드: 거절됨(`not_serializable`)을 기록. 고친 코드: 플랫폼 삭제 함수로 성공, 보조 장치로는 정원·부모 없음 경우 성공.** 지운 뒤 합계·개수·잔액이 맞음. 공유 DB에서 다른 앱의 행 때문에 막히지 않음 |
| T21 (N4) | 가입 → 주문 → 확정 → 계정 삭제, 50회 → pending이면 재고가 돌아옴. 픽업(done) 뒤 삭제면 돌아오지 않음. 잡기 없이 들어온 주문(옮기기 전 주문)을 지우거나 거절해도 돌려주기 없음 |
| T22 (CTE) | 서버 동작의 데이터 변경 CTE로 주문과 품목을 한 문장에 넣음 → 일관되게 거절(`parent_missing`)되거나 일관되게 성공. 틀린 합계는 0 |
| T23 (N6) | 허락된 전환으로 `to` 상태(픽업)에 다시 들어감 → 상태 변경 성공, 두 번째 적립 없음 |
| T24 (N7) | 옮기기를 두 번 실행 → holder당 `opening` 한 줄. 옮기는 동안의 회원 쓰기 → 거절(앱 동결)되거나 40001로 다시 실행되며, 잃거나 두 번 들어가지 않음. 옮기기 전 잡힌 주문의 거절 → 돌려주기 없음 |
| T25 (N8) | `use(-3)`, `use(0)`, `use(null)`, `use(max+1)` → 모두 거절. 회원이 만든 지갑은 max에서 시작 |
| T26 (트리거 이름) | 변이 `part_trigger_before_bu`(`trg_prt_*` 이름을 `trg_bu` 앞에 오게 바꿈) → "owner 역할의 `total = 1`이 남지 않음" 또는 "클라이언트의 다른 칸 수정이 실패하지 않음"이 실패하여 죽음. 컴파일 때 이름 순서 확인도 멈춤 |
| T27 (R2) | 회원이 쓰는 합계 `where` 칸 + `freeze` → 검증에서 `part_where_member_written` |
| T28 (N9, R14-cond-10) | `authenticated`로 한 트랜잭션에서 (a) 서버 동작(`claim_bonus`)을 부른 뒤 그 움직임 함수를 직접 부름, (b) `by` 서버 동작(`confirm_order`)을 부른 뒤 그 `by`가 지키는 상태 칸을 표 API로 바꿈(상태 칸을 포함하는 update 줄이 있는 시험 명세로). 고친 뒤 둘 다 거절. 하네스에서는 한 트랜잭션 두 호출로, 호스팅에서는 `pg_graphql`을 출시 상태 그대로 둔 채 한 GraphQL 요청의 mutation 두 개로 기록. **지금 코드에서 (b)의 결과를 먼저 기록**(R14-cond-10). `verify_app`/`verify_dedicated`가 앱 역할의 `graphql` 사용 권한을 알림 |

1차의 시나리오(가격 변경, 수량 0·음수·넘침, 환불 두 번, 동시 사용, 정원 마지막 자리)도 그대로 둔다.

### 6-2. 반드시 죽어야 하는 변이

SQL 수준(`mutants.js`, 부품 틀을 `parts.triggers`·`parts.helpers`로 넘김):
- `part_recompute_dropped[<part>]`
- `part_recompute_owner_only[<part>]`(클라이언트 쓰기에서 안 돎)
- `part_recompute_invoker[<part>]`(트리거를 invoker로 바꾸고 도우미에 권한을 줌 → T6)
- `part_freeze_always_open` / `part_freeze_never_open`
- `part_child_guard_dropped`
- `part_child_guard_invoker`(→ T2 뒷부분)
- `part_touch_dropped`(안전망 불변식이 잡아야 함)
- 이중 변이 `part_touch_dropped+part_invariant_dropped`
- `part_touch_unordered`(정렬·잠금 제거 → T5)
- `part_lock_for_update`(잠금 세기를 `FOR UPDATE`로 → T5, T12, T16의 40P01), `move_lock_after_insert`(움직임 함수에서 잠금을 기록 넣기 뒤로 → T12)
- `part_trigger_before_bu`(→ T26)
- `stock_delete_give_back_dropped`(→ T21), `stock_give_back_from_qty`(잡은 기록 대신 지금 수량으로 → T21, T24), `stock_done_gives_back`(→ T21, T4)
- `transition_once_raises`(on conflict do nothing 제거 → T23), `transition_once_untargeted`(충돌 대상 제거 → 다른 고유 색인 충돌을 삼키는지 보는 시험이 잡음, N11)
- `action_marker_not_cleared`(void 서버 동작 끝의 표시값 지우기 제거 → T28 (a))
- `refill_n_bound_removed`(→ T25), `refill_bi_removed`(→ T25)
- `balance_floor_removed`, `stock_floor_removed`
- `balance_once_index_dropped`
- `move_ref_check_removed`, `move_ref_state_removed`, `move_ref_user_removed`(→ T1)
- `move_marker_check_removed`, `move_marker_unqualified`(→ T17)
- `move_in_app_removed`(→ T13 동결)
- `move_holder_caller_check_removed`
- `holder_owner_fixed_removed`(→ T3)
- `move_limit_counts_actor`(→ 전환 움직임 제한 시험)
- `stock_take_unique_dropped`, `stock_give_back_on_hold_entry`
- `stock_status_trigger_dropped`
- `stock_set_who_open`
- `moves_actor_cascade`(→ T4, T14)
- `cap_left_counts_visible_only`(→ T10), `cap_left_no_read_check`
- `refill_use_check_removed`

DDL 수준(`ddl-mutants.js`). 행렬이 기록표를 저절로 시험하므로 대부분 `behaviour: true`다.
- 기록표에 insert/update/delete 권한 부여
- 정책 `using true`
- `actor` 열 SELECT 부여
- 부품 트리거 disable
- 움직임 함수 EXECUTE를 authenticated·anon에 부여
- `prt_*` 본문 상수화
- 고유 색인 drop

명세 수준(`specMutants`):
- `freeze` 제거, `open` 넓히기
- `pending`/`done`/`release` 바꾸기(픽업을 pending으로 옮김 등)
- `once`, `limit`, `ref.in` 제거
- `floor` → null
- `by` 서버 동작의 who를 member로 넓힘
- `holder` caller → arg

원래 명세의 기대값으로 판정한다. 검증기가 거절하는 변이는 "invalid"로 세지 않고, 검증기 시험(T7, T8)으로 따로 센다.

---

## 7. 예시 명세 옮기기

| 명세 | 지금 손으로 쓴 산술 | 부품 뒤 |
|---|---|---|
| cafe | `confirm_order`의 합계(`cafe.js:81`), 불변식 `total_matches`(`:74`) | total(`freeze open ['접수']`). `confirm_order`는 확인 + 상태 변경 + 합계 반환만 남는다. 합계는 `접수` 동안에도 실시간으로 보인다(지금은 확정 전까지 비어 있음) |
| cafe | `add_stamp`의 `stamp_count + 1`, `stamped` 깃발(`cafe.js:84-91`, `:32`, `:45`) | balance `pickup`(전환 `픽업`, `once`). 서버 동작과 깃발 칸이 필요 없다. 직원이 빠뜨릴 수 없다 |
| arcade | `claim_bonus`(`arcade.js:48-52`) | balance `coins`, 움직임 `bonus`(`+10`, `limit 1/day`, `by claim_bonus`, holder caller). `bonus_at` 칸은 없어지고, 마지막 시각은 `limit_log`로 옮긴다(7-1) |
| arcade | `spend_coins(p_cost)`(`arcade.js:58-63`) | 움직임 `spend`(`-`, `'arg'`, 허용 경우 (c)). 오류가 `not_enough_coins`/`bad_cost`에서 `balance_below_floor`/`bad_amount`로 바뀐다. `schema.ts`의 오류 목록이 함께 바뀐다 |
| arcade | `spend_heart`(`arcade.js:53-57`) | refill `use`. `spend_heart`는 `P.hearts_now_use(1)`만 부른다 |
| ledger | `transfer`(`ledger.js:72-79`), 잔액 보기(`:62`) | 바꾸지 않는다. 회원이 적는 기록의 합계 보기이고, 음수도 정상이다. `entries.amount`는 클라이언트 쓰기 칸이라 `running_number_needs_part`, `server_number_from_argument`에 걸리지 않는다 |
| bazaar, lockbox, club-board | 산술 없음 | 바꾸지 않는다 |

골든 파일(`specs/*.shared.sql`, `*.dedicated.sql`, `*.snapshot.json`)은 옮길 때 다시 만든다.

### 7-1. 이미 데이터가 있는 앱 옮기기 (M7)

설계서 차이(`data-spec-design.md` D절)에서 "보통 칸 → 부품 칸"을 **자료 이전**으로 분류한다. 아래 2단계는 **이 차이일 때만** 돈다. 이미 부품인 칸에는 다시 돌지 않는다(N7.1).

**0. 미리 보여 주고 고르게 함(N7.4).** 옮길 칸은 대개 회원이 손댈 수 있던 칸이다. 그래서 옮기기 때문에 고치는 것이고, 회원이 미리 자기 포인트를 10억으로 바꿔 두었다면 그 값이 플랫폼이 보장하는 잔액이 된다. 적용 전에 만드는 사람에게 다음을 보여 준다.
- 옮겨 올 합계, 사람 수
- 튀는 값: 상위 몇 명, 평균의 몇 배 넘는 값
- 선택지 셋: "그대로 옮기기" / "0부터 시작" / "튀는 값만 0으로"

고른 것은 설계서 판에 기록한다(질문 2).

**1~5. 한 SERIALIZABLE 트랜잭션, 플랫폼 관리 연결, 앱을 쓰기 동결한 상태로 한다**(`app_writable = false`, N7.2). 동결은 트랜잭션 앞에서 걸고 끝난 뒤 푼다. 동결 중 회원 쓰기는 `app_builder_frozen_*` 정책이 거절한다(`compile.js:315-318`).
1. 기록표를 만든다. 고유 키 `unique (holder) where move = 'opening'`(재고는 `unique (product) where kind = 'opening'`)을 둔다. 다시 실행되어도 두 줄이 되지 않는다(N7.1).
2. 0단계에서 고른 대로 holder마다 `opening` 기록을 남긴다(금액 = 옛 값, 0이면 없음, actor 없음). 재고는 상품마다 옛 재고를 `opening`으로 남긴다. 합계는 비어 있는 행만 Σ로 채우고, 이미 값이 있는 잠긴 주문은 그대로 둔다.
   - 이미 잡는 상태(pending/done)에 있는 주문에는 `take`를 만들지 **않는다**. 옛 재고 숫자에 이미 반영되어 있기 때문이다. 이 주문이 나중에 거절되거나 지워져도 잡기가 없으므로 돌려주지 않는다(N4 규칙, N7.3).
3. 시각 칸을 제한 기록으로 옮긴다. 예: `bonus_at`이 지금 기간 안이면 `limit_log`에 `('coins.bonus', 주인, bonus_at)`을 넣는다.
4. 확인: 모든 holder에서 `col = Σ moves`이고, 모든 잠긴 주문에서 `total = Σ`인가. 하나라도 다르면 이전 전체를 되돌리고, 만드는 사람에게 다른 줄의 수를 보여 준다(D절의 "제약 추가 실패" 처리와 같음).
5. 그 뒤에 부품 트리거와 엄격한 불변식을 건다. 40001이면 전체를 다시 한다.

`opening` 기록은 설계서에 "이전 잔액"으로 보인다. 움직임 함수로는 만들 수 없다. 옮기기는 플랫폼 파이프라인만 한다(N7.5).

---

## 8. 설계서에 보이는 문장

- cap: "한 수업의 예약은 정원을 넘을 수 없어요. 확정과 대기 예약을 함께 세요. 남은 자리 수는 회원에게 보여요."
- total: "주문 합계는 플랫폼이 '단가 × 수량'을 모두 더해 계산하고, 주문이 접수를 벗어나면 더 바뀌지 않아요."
- balance: "스탬프는 플랫폼이 적립·사용 기록을 더해 세고, 0개 아래로 내려가지 않아요. 픽업할 때마다 1개, 한 주문에 한 번만 쌓여요."
- stock: "재고는 플랫폼이 세요. 주문이 확정되면 줄고, 거절되거나 넘겨주기 전에 지워지면 돌아오며, 0개 아래로는 팔리지 않아요. 픽업한 주문은 지워도 재고가 돌아오지 않아요."
- refill: "하트는 30분마다 1개씩 다시 차고, 쓰는 것도 플랫폼이 계산해요."
- 남은 틈 알림:
  - "이 적립은 앱 사용자가 올린 점수를 그대로 믿어요."
  - "쓰는 코인 수는 사용자가 정해요."
  - "코인을 쓴 적이 있으면 주는 보상은 사용자가 정한 금액을 믿어요."
  - "포인트 기록에는 무엇을 근거로 쌓였는지(주문 번호)가 보여요."
  - "손님이 직접 만드는 기록(출석, 글)으로 쌓이는 포인트는 계정마다 하루 ○번까지예요. 한 사람이 계정을 여러 개 만들면 그만큼 더 받을 수 있어요."(N1, `limit`가 있는 경우. 제한은 사람이 아니라 계정마다다)
  - 같은 잔액에 보내기 움직임도 있으면 위 문장 끝에 붙인다: "여러 계정으로 받아 한 계정에 모을 수 있어요."(L-d, 3차 검토)
  - "한 사람이 여러 계정으로 받은 포인트를 한 계정으로 모을 수 있어요."(L-d, 보내기만 있고 손 닿는 적립은 없는 경우)
  - "회원이 스스로 대기에서 확정으로 옮길 수 있어요."(정원 `where` 전환에 member가 있는 경우)

---

## 9. 부품으로 만들지 않는 것(아직)

다음은 지금 만들지 않는다. "못 만든다"가 뜨는 빈도를 보고 정한다.
- 할인율과 쿠폰 조합
- 세금
- 배송비 규칙
- 여러 통화와 환율
- 부분 환불(역할의 `'arg'` 금액으로는 가능, 상한 검사 없음)
- 분할·할부 결제, 더치페이
- 경매 최고가
- 이자·시간 적립
- 점수 순위
- 시간대가 겹치는 예약(다음 후보 1순위)
- 실제 결제 연동
- 장바구니 단계의 재고 잡기
- `limits`의 `scope`와 표당 하나 제한(`compile.js:69`, `validate.js:421`)

---

## 10. 크기

| 일 | 크기 |
|---|---|
| 계정 삭제 결함 고침(12절 R14-cond-9) | S |
| 검증기 수정(4-2)과 두 용어(4-1) | S |
| cap | S |
| 공통 틀(3-0) + total | M |
| balance | L |
| refill | S |
| 옮기기(7-1) | M |
| stock | M |

순서와 문턱은 14절에 있다.

---

## 11. 위험

1. **뜨거운 행.** 인기 상품 하나, holder 하나에 쓰기가 몰리면 기다림과 재시도가 쌓인다. 호스팅 재시도는 **[미확인, R6-3]**이다.
2. **트리거 연쇄.** 자식 → 부모 → 불변식 → 재고 상품. 이름 순서와 재귀 없음을 T11, T16, T19로 고정한다.
3. **표시값 의존(N5 뒤 더 커짐).** 움직임 함수와 refill `use`는 `authenticated`가 부를 수 있다. 그래서 "선언된 서버 동작 안에서만"은 앱 이름이 붙은 표시값이 지킨다. 위조 불가는 호스팅 조건 3에 달려 있고, 스키마 P 비노출(확인 9)이 겹을 하나 더한다. 한 요청 두 호출(N9)은 `graphql` 권한 회수(확인 18)와 표시값 지우기로 막는다. 이 중 하나라도 깨지면 움직임 함수는 "어느 서버 동작에서든 부를 수 있는" 상태가 된다. 그래도 근거 행, 받는 사람, 금액 확인은 남는다.
4. **"못 만든다" 증가.** 새 거절 규칙이 많다. 규칙 측정 뒤에 켠다.
5. **허용 목록 넓히기.** 컴파일러가 만든 정확한 이름 목록으로만 대조한다.
6. **삭제와 재고(N4 뒤).** pending 주문을 지우면 돌아오고, done은 돌아오지 않는다. 이 구분은 만드는 사람이 상태를 어느 묶음에 넣느냐에 달려 있다. 설계서에 묶음을 쉬운 말로 보인다.
7. **열 단위 권한.** 행렬과 `verify_app`이 지금은 표 단위 권한만 본다. 확인 15와 T15가 덮어야 한다. 읽기는 보기로 한다(L-b).
8. **골든·변이 비용.** 변이 수가 크게 늘어 긴 실행 시간이 늘어난다.
9. **클라이언트 재시도(N2).** 40P01 재시도는 `db.ts`에 있다. 모델이 만든 화면 코드가 `db.ts`를 거치지 않으면 재시도가 없다. `supabase.from(` 금지 규칙(`data-spec-design.md:571`)이 이것을 막는다.
10. **cascade의 문장 트리거(L-e).** RI cascade가 지워진 부모 행마다 자식의 문장 트리거를 한 번씩 부른다. 큰 삭제는 느려지지만 결과는 맞다.

---

## 12. 적용 전 확인 (호스팅과 하네스)

`review-spec-14.md:56-64`의 1~8은 그대로다. 아래를 더한다.

| 번호 | 확인할 것 | 어디서 |
|---|---|---|
| 9 | 스키마 P가 PostgREST의 `db-schemas`·`db-extra-search-path`에 없고, RPC 길이 없다(N5 뒤 움직임 함수는 `authenticated`가 부를 수 있으므로 더 중요해짐) | 호스팅 |
| 10 | PostgREST가 `40001`을 몇 번 다시 시도하는가, `40P01`은 다시 시도하지 않는가(그렇다고 보고 `db.ts`가 다시 보냄), `23505`(once 색인)와 `40P01`을 어떤 HTTP 응답으로 돌려주는가 → `db.ts`의 재시도, `already_done`, `busy` 대응 | 호스팅 |
| 11 | `verify_app`/`verify_dedicated`와 `assert_function`(`function_deps`)이 새 객체(기록표, 움직임 함수, 설정 RPC, 부품 트리거, 열 권한)를 알고 바뀜을 잡는다 | 하네스(T15) 후 호스팅 |
| 12 | Supabase 계정 삭제(`auth.users` delete)를 GoTrue가 어떤 역할(`supabase_auth_admin`)과 격리 수준으로 하는가. 플랫폼 삭제 함수가 `alter role supabase_auth_admin` 없이 되는가. 아래 R14-cond-9 | 호스팅, 소유자 결정 |
| 13 | 전이 표 트리거의 제약(열 목록 불가, 이벤트 하나) **[가정]** | PostgreSQL 17 문서와 하네스 |
| 14 | cascade의 RI 질의에서 부모 행이 보이지 않는다 **[가정]** | 하네스(T2) |
| 15 | 열 단위 SELECT 권한과 행렬·`verify_app`, 기록 보기 `P__<name>_history`의 `select=*` | 하네스 |
| 16 | `FOR NO KEY UPDATE`가 FK의 KEY SHARE와 충돌하지 않아, 부품끼리의 동시 실행에서 40P01이 0번이다(N2) | 하네스(T5, T12, T16) |
| 17 | 데이터 변경 CTE 안에서 자식 잠금이 같은 문장의 부모를 보는가(T22) | 하네스 |
| 18 | 앱 역할(`anon`, `authenticated`)에게 `graphql`, `graphql_public` 사용 권한이 없다(또는 `pg_graphql` 확장이 없다). 한 API 요청이 두 함수 호출을 한 트랜잭션에서 하지 못한다(`review-spec-14.md`의 확인 3을 구체화). `verify_app`/`verify_dedicated`가 이를 본다. T28을 `pg_graphql` 출시 상태 그대로 기록 (N9, R14-cond-10) | 호스팅 |

### R14-cond-9. 계정 삭제가 막히는 결함 (MEDIUM, **지금 코드의 결함, 부품과 무관**)

`review-calc-parts-2.md:152-173`을 옮겨 적는다. 클래스 A 구멍은 아니다(닫힌 쪽으로 실패한다). 하지만 실제로 닿을 수 있는 가용성·법규 결함이다. 사용자가 계정을 지울 수 없으면 지울 권리와 앱 스토어의 계정 삭제 규칙에 걸린다.

- **지금 동작(검토자가 읽은 것):**
  - `anon`, `authenticated`만 SERIALIZABLE이 기본이다(`dedicated/base.sql:406-407`). `supabase_auth_admin`, `service_role`, `postgres`는 아니다.
  - 모든 불변식의 자식 쪽 지연 제약 트리거가 DELETE에서도 먼저 `is_serializable()`을 확인한다(`compile.js:475-476`).
  - 앱 표의 `user` 칸은 기본이 `on delete cascade`다(`compile.js:95`).
- **어떻게 닿나:**
  1. 카페 손님이 계정을 지운다. 경로는 앱의 삭제 버튼, 대시보드 "Delete user", GoTrue 관리 API, 익명 사용자 정리 무엇이든 된다.
  2. GoTrue가 `supabase_auth_admin`으로 READ COMMITTED에서 `auth.users`를 지운다.
  3. cascade가 `cafe__orders` → `cafe__order_items`로 이어진다.
  4. 커밋 때 `trg_inv_total_matches_c`가 `not_serializable`을 내서 **계정 삭제 전체가 되돌려진다.**
  5. 정원 예약도 같다. **공유 DB에서는 어느 앱이든 그런 행이 하나만 있어도 그 사람의 삭제가 모든 곳에서 막힌다.**
  6. 플랫폼 관리 연결은 SERIALIZABLE이라(`dedicated/base.sql:123`) 그 연결로 지우는 경우는 괜찮다.
- **고침(제안, 부품보다 먼저, 14절 0단계):**
  1. **주된 고침.** 모든 앱 사용자 계정 삭제를 플랫폼 함수로만 한다. 이 함수는 SERIALIZABLE 관리 연결에서 한 트랜잭션으로 `delete from auth.users where id = $1`을 하고, 40001이면 다시 한다. 그러면 cascade도 SERIALIZABLE로 돌고 모든 검사가 살아 있다.
     - GoTrue의 직접 삭제 길은 앱 사용자에게 쓰지 않는다. 대시보드 삭제는 운영자 절차로 하고, 그 절차는 플랫폼 함수를 쓴다.
     - GoTrue가 꼭 지워야 하는 경우에는, 먼저 그 사람의 앱 행을 SERIALIZABLE 트랜잭션으로 지운 뒤 GoTrue를 부른다. 그 사이 새 행이 생기면 둘을 다시 한다.
  2. **보조 장치.** 자식 쪽 불변식 트리거는 DELETE에서 다음 경우에 `is_serializable()` 확인 **전에** 돌아간다.
     - (a) 부모 행이 owner 역할에게도 이미 없을 때(검사할 것이 없음)
     - (b) `<=` 불변식이고 집계가 `count`이거나 `not_negative` 칸의 합일 때(삭제는 왼쪽을 줄이기만 함)
     
     `=` 불변식(부품의 엄격한 불변식 포함)은 부모가 남아 있는 동안 **절대 건너뛰지 않는다.** 부품 트리거의 같은 예외는 3-0에 있다.
  3. 호스팅 확인 12로 GoTrue의 역할과 격리 수준을 확인한다.
  4. 시험: T20(확장).

### R14-cond-10. 한 트랜잭션 두 호출로 `by` 전환을 건너뜀 (MEDIUM, **지금 코드, 미확인**)

`review-calc-parts-3.md:33-45`를 옮겨 적는다. **[가정]** 하네스나 호스팅 확인(T28, 확인 18) 전까지 미확인이다.

- **지금 동작:**
  - 서버 동작 앞머리가 `set_config('app_builder.action', name, true)`로 표시값을 놓는다(`compile.js:535`). 지우는 문장은 없어서 커밋까지 남는다.
  - `by` 전환 검사는 이 표시값만 비교한다(`compile.js:401`).
  - 클라이언트는 `set_config`를 부를 수 없다(PostgREST는 `public`, `graphql_public`만 보임, `harness.js:30`; 모델 본문의 허용 목록에도 없음, `action-validator.js:193-206`).
- **어떻게 닿나(추정):** `pg_graphql`은 한 GraphQL 요청의 mutation 여러 개를 한 `graphql.resolve` 호출, 곧 한 트랜잭션에서 돌린다. Supabase는 기본으로 켜 둔다. 회원이 한 요청에서 `confirm_order`를 부르고 이어서 표 API로 `status`를 바꾸면, 표시값이 맞아 `by` 검사를 통과한다. 상태 칸을 포함하는 회원 update 줄이 있어야 하며 카페에는 없다. `pg_graphql` 노출은 `data-spec-design.md:584,654,679`에도 미확인으로 남아 있다.
- **고침(제안, 부품과 무관, 14절 0단계):**
  1. 앱 역할에서 `graphql`, `graphql_public` 사용 권한을 거두거나 확장을 뺀다. `verify_app`/`verify_dedicated`가 권한이 남으면 알린다. 확인 18.
  2. 겹 방어: `returns void` 서버 동작 끝에서 표시값을 지운다(3-3).
  3. 시험: T28 (b). 지금 코드의 결과를 먼저 기록한다.

---

## 13. 소유자에게 묻는 것 (한 줄로 답할 수 있게)

1. 앱 사용자 계정 삭제는 **플랫폼의 삭제 기능으로만**(추천: 지금 막히는 결함도 함께 고쳐짐) 하고, Supabase 대시보드 삭제는 운영자 절차로 둘까요?
2. 데이터가 있는 앱의 포인트·재고를 부품으로 옮길 때, **만드는 사람이 합계와 튀는 값을 보고 고르게**(추천) 할까요, 아니면 언제나 그대로 옮길까요?
3. 손님이 직접 만드는 기록(출석, 글)에 포인트를 주는 기능을 **계정마다 하루 몇 번 제한 + 설계서 알림으로 허용**(추천)할까요, 아니면 막을까요? 제한은 계정마다라서, 여러 계정을 만들고 포인트 보내기로 한 계정에 모을 수 있습니다. 포인트가 돈처럼 쓰이는 앱이면 막는 쪽이 맞을 수 있습니다.
4. 장바구니에 담은 뒤 가격이 바뀌면, 주문은 **담을 때 가격**(지금, 추천)과 **확정할 때 가격** 중 무엇으로 계산할까요?
5. 정원이 있는 예약에서 "남은 자리 수"(= 다른 사람이 몇 명 예약했는지)를 회원에게 기본으로 보여 줄까요?

2차 목록에서 바뀐 것:
- "끝난 주문을 계정 삭제 때 남길까"는 뺐다. 재고는 어느 쪽이든 맞게 되었고(N4), 매출 기록 문제는 부품 밖이다.
- "쓸 코인 수를 사용자가 정함"과 "전액 환불만"은 설계의 기본값으로 정했다. 앞의 것은 허용하고 알린다(4-1 (c)). 뒤의 것은 전액만 하고, 부분 환불은 역할의 `'arg'`로 한다. 소유자가 다르게 원하면 바꾼다.
- "확정 전 주문을 지울 때 재고를 돌려줄까"(검토자 질문 1)는 돌려주는 것(N4)으로 정했다. 검토자 추천과 같다.
- "대기→확정을 역할만"(검토자 질문 5)은 앱마다 전환 `who`로 정하고 알린다(3-1).

---

## 14. 구현 순서

원칙:
- 각 단계는 표의 **문턱 시험이 두 대상(공유, 전용)에서 녹색**이고, 그 단계의 변이가 모두 죽어야 끝난다.
- 앞 단계가 끝나기 전에 뒤 단계를 합치지 않는다.
- 호스팅 확인(12절)은 실제 앱에 쓰기 전에 필요하다. 로컬 구현은 막지 않는다.
- **3~5단계는 6단계(옮기기)가 끝나기 전에는 데이터가 있는 앱에 쓰지 않는다.** 합계의 NOT NULL과 엄격한 불변식이 기존 행에서 실패하고, 잔액이 0에서 다시 시작하기 때문이다. 그 전에는 새 앱과 시험 앱에만 쓴다.
- 7단계(재고)는 0단계에 기댄다. 주문 삭제 트리거가 SERIALIZABLE로 돌아야 한다.

| 단계 | 내용 | 기대는 것 | 문턱 시험·변이 | 지금 시작? |
|---|---|---|---|---|
| **0** | **지금 코드의 결함 고침**: 계정 삭제(R14-cond-9: 플랫폼 삭제 함수, 불변식 자식 트리거의 DELETE 보조 장치), 한 트랜잭션 두 호출(R14-cond-10: 앱 역할의 `graphql` 권한 회수와 `verify_app` 검사, void 서버 동작 끝의 표시값 지우기) | 없음(지금 코드) | T20(확장: 지금 코드에서 거절됨을 먼저 기록, 고친 뒤 성공), T28 (b)(지금 결과를 먼저 기록), 변이 `action_marker_not_cleared`. 지금의 매트릭스·변이 회귀 전체 | **예** |
| **1** | **검증기 수정**: 4-2(B1 복사 씨앗, B2 복사 원천 판정), 4-1의 두 용어(클라이언트 쓰기 칸 / 회원 손 닿는 칸)를 **함수로만** 추가. 거절 규칙은 아직 켜지 않음 | 없음 | 검증기 단위 시험(B1, B2 모양 거절, 지금 예시 명세 여섯 개는 그대로 통과), 두 용어의 표(4-1 N3 표)를 단위 시험으로 고정 | **예** |
| **2** | **cap**: `where.in`, `cap_left` 도우미와 보기, `full:<name>`, `cap_where_not_governed` | 1(용어 함수는 안 써도 됨) | T10, 정원 마지막 자리 동시 예약, 변이 `cap_left_counts_visible_only`, `cap_left_no_read_check` | **예** |
| **3** | **공통 틀 + total**: `trg_prt_*` definer 트리거와 이름 순서 확인, 문장 단위 건드리기(`FOR NO KEY UPDATE`, 정렬), 자식 잠금, 엄격한 `=` 불변식, `count`, `part_price_not_copied`·`part_where_member_written`, `equality_invariant_retired`(이 단계에서 켬, 카페를 같이 옮김), 하네스 재시도에 40P01 추가, `db.ts`의 40P01 재시도, `now_on_update` 조건 | 1(회원 손 닿는 칸) | T2, T5(장바구니·확정 부분), T11, T13(합계), T19, T22, T26, T27, 6-2의 `part_*` 변이 전부 | 1 뒤 |
| **4** | **balance**: 기록표와 보기, holder 트리거(주인 고정, 하한), 움직임 함수(근거 행, 받는 사람, 표시값 `'P:name'`, 먼저 잠금), 전환 움직임(`on conflict do nothing`), 움직임 `limit`, 4-1의 움직임 규칙(N1 포함), 허용 목록·`assert_function` 확장, 카페 스탬프 옮기기 | 3(공통 틀), 0(R14-cond-10 고침) | **N9 문턱: T28 (a)가 거절되고, 앱 역할의 `graphql` 권한이 없음을 `verify_app`이 확인해야 움직임 함수를 `authenticated`에 줄 수 있다.** 값을 돌려주는 서버 동작의 움직임은 확인 18 전까지 역할 전용(`move_from_returning_action`). 그 밖에 T1(확장), T3, T6, T7, T12, T14, T17, T18, T23, 6-2의 `move_*`·`balance_*`·`holder_*`·`transition_once_untargeted` 변이 | 3 뒤 |
| **5** | **refill** + **두 거절 규칙 켜기**: refill `use`와 BI, 그 다음 `running_number_needs_part`·`server_number_from_argument`를 켜고 arcade를 옮김 | 4(움직임 틀, 표시값), 1(클라이언트 쓰기 칸) | T8(확장), T25, 변이 `refill_*`. 켜기 전에 규칙 측정(`rules-measure`)으로 무거운 시험 앱의 거절 수 기록 | 4 뒤 |
| **6** | **옮기기(7-1)**: 차이 분류, 미리 보기와 선택, 동결, `opening`, `limit_log` 시드, 확인 후 트리거 설치 | 4, 5 | T9, T24 | 5 뒤 |
| **7** | **stock**: 기록표(`order_ref` 포함), pending/done/release 상태 기계 검증, 상태 트리거(먼저 잠금), 주문 삭제 트리거, `stock_insert_in_hold`, 설정 RPC | 3(자식 잠금, 건드리기), 4(기록표 틀) | T4, T5(같은 상품 확정), T16, T21, T15(새 객체), 6-2의 `stock_*` 변이 | 4 뒤(5·6과 나란히 가능) |
| **8** | **실제 적용 전**: 12절 확인 9~17과 `review-spec-14.md:56-64`의 1~8, T15 전체 | 0~7 | 호스팅 확인표 전부 기록 | 소유자 승인 뒤 |

생성기 프롬프트에 부품을 알려 주는 일(모델이 부품을 고르게 하기)은 3단계부터 따로 한다. 유료 호출이라 승인이 필요하다. 골든 파일은 각 단계에서 옮긴 명세만 다시 만든다.
