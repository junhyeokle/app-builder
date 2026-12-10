# 토스페이먼츠 결제 연동 조사 (2026-12-02 기준)

> **기록 문서 (2026-12-11 표시)** — 2026-12-02 조사다. 결제는 아직 만들어지지 않았다 (⬜). 요청하면 대화에서 "아직 안 돼요"라고 말한다 (`generator/lib/payment-policy.js`).

조사 방법: 아래 URL을 직접 열어 본문을 읽었다. 검색 결과 요약만 보고 본문을 열지 못한 항목은 "(검색 요약만 확인)"으로 표시했고, 끝의 "확인하지 못한 것"에 모았다. 법률 해석이 걸린 부분은 원문 인용까지만 했으며 법률 자문이 아니다.

## 먼저, 들으신 두 가지에 대한 답

1. **"토스페이먼츠를 붙이면 카카오페이 등 간편결제가 같이 온다" → 부분적으로 참.** 카카오페이와 따로 계약할 필요는 없고 토스페이먼츠 한 번의 연동(주문서형·결제창형, 옛 이름 결제위젯)으로 카드·계좌이체·가상계좌·휴대폰·간편결제가 함께 붙는다. 단, 자동으로 켜지는 것은 아니고 토스페이먼츠 계약 때 결제수단으로 **신청**해야 한다. https://www.tosspayments.com/about/service
2. **카카오페이는 계약 전에는 테스트조차 안 된다.** 토스페이·네이버페이·애플페이 등은 가입만으로 받는 테스트 키로 시험할 수 있지만 "카카오페이는 계약 이후에 MID로 발급받는 상점용 테스트 키로만 연동할 수 있습니다." https://docs.tosspayments.com/guides/v2/get-started/environment
3. **"사업자등록 없이 결제를 받을 수 있다" → 토스페이먼츠 직접 계약 기준으로는 거짓에 가깝다.** 계약 신청서는 사업자등록번호 입력으로 시작하고, 정산 계좌는 사업자 명의만 가능하며, 카드사 심사는 앱/사이트 하단의 사업자등록번호 표기를 요구한다. "비사업자 불가"라고 쓴 문장은 찾지 못했지만 비사업자가 통과할 경로도 문서에 없다. https://www.tosspayments.com/blog/articles/34303 , https://www.tosspayments.com/blog/articles/53711
4. **사업자등록 없이 되는 것은 두 가지뿐이다.** (a) 테스트 모드: 가입만으로 전체 결제 흐름을 시험할 수 있으나 돈은 움직이지 않는다. (b) 다른 사업자(플랫폼) 밑의 "셀러"로 정산받는 구조: 토스페이먼츠 지급대행은 개인(비사업자) 셀러를 휴대폰 본인인증으로 받는다. https://docs.tosspayments.com/blog/how-to-test-toss-payments , https://docs.tosspayments.com/guides/v2/payouts
5. **결제 도구와 무관하게 법은 따로 적용된다.** 국세청은 계속·반복 판매라면 "통신판매업 신고 여부와 관계없이 사업자등록은 반드시 하여야 합니다"라고 안내한다. 쿠키를 꾸준히 파는 홈베이커는 어떤 결제 수단을 쓰든 사업자등록 대상이다. https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2483&cntntsId=7804

---

## 1. 한 번의 연동이 포함하는 결제수단

제품 이름이 바뀌었다. 문서 색인은 "결제위젯은 주문서형 결제·결제창형 결제로 이름이 바뀌었고, 카드/간편결제 통합결제창은 결제창(구버전)에 속합니다"라고 적는다. https://docs.tosspayments.com/llms.txt

| 제품 | 무엇인가 | 포함 결제수단 | 출처 |
|---|---|---|---|
| 주문서형·결제창형 (옛 결제위젯) | 토스가 주문서의 결제 UI를 그려 주는 방식. "모든 결제수단을 한 번에 연동", 이후 결제수단 추가·디자인은 어드민에서 노코드 | 국내 일반결제(카드·계좌이체·가상계좌·휴대폰·상품권·간편결제) + 브랜드페이 + 해외 간편결제(PayPal)를 한 UI에 추가 가능 | https://docs.tosspayments.com/guides/v2/payment-widget/integration , https://docs.tosspayments.com/guides/v2/payment-widget/admin |
| 결제창(구버전) | 주문서 UI는 직접 만들고 결제수단별 결제창만 띄움 | 카드/간편결제 통합결제창, 퀵계좌이체, 가상계좌, 해외 간편결제 등 개별 연동 | https://docs.tosspayments.com/llms.txt |
| 브랜드페이 | 내 상점 전용 "OO페이"(카드·계좌를 등록해 두고 비밀번호로 결제) | 별도 계약·별도 MID. 계약 전에는 테스트도 불가("전자결제 계약이 필요합니다") | https://docs.tosspayments.com/guides/v2/payment-widget/integration-brandpay |
| 링크페이 | 코드 없이 결제 링크를 만들어 문자·SNS로 전달. "웹사이트나 앱이 없어도" 사용 | 카드·계좌이체·간편결제·가상계좌. "추가 계약 후 사용" | https://docs.tosspayments.com/guides/v2/linkpay |

결제수단별 사실:

| 결제수단 | 내용 | 출처 |
|---|---|---|
| 신용·체크카드 | "국내 모든 카드사와 VISA, MASTER 같은 해외 주요 카드사" 지원. 카드사 심사를 통과한 카드사만 결제 가능 | https://www.tosspayments.com/about/service , https://docs.tosspayments.com/guides/v2/deploy-checklist |
| 간편결제 | "토스페이, 네이버페이, 카카오페이, 애플페이, 삼성페이, 페이코, SSG페이, L.pay 등 … 각 간편결제사와 따로 계약을 하지 않고, 토스페이먼츠를 통해서 신청 후 이용" | https://www.tosspayments.com/about/service |
| 간편결제 추가 | 계약 신청 화면에서 결제수단을 선택한다. "신청하지 않은 간편결제 수단은 계약 이후 상점관리자에서 추가 신청이 가능" | https://www.tosspayments.com/blog/articles/34303 |
| 계좌이체 | 퀵계좌이체·뱅크페이. 퀵계좌이체는 "계약을 완료하면 주문서형, 결제창형으로 바로 사용" | https://docs.tosspayments.com/guides/v2/get-started/payment-methods |
| 가상계좌 | 입금 확인에 웹훅이 필수(7장 참조) | https://docs.tosspayments.com/guides/v2/payment-widget/integration |
| 휴대폰 결제 | 이동통신사 심사 별도 통과 필요 | https://docs.tosspayments.com/guides/v2/deploy-checklist |
| 상품권 | 상품권 종류별 심사 통과 필요 | https://docs.tosspayments.com/guides/v2/deploy-checklist |
| 애플페이 | iPhone의 앱·브라우저와 Mac Safari에서만 노출 | https://docs.tosspayments.com/guides/v2/get-started/payment-methods |
| 삼성페이 | 지원 갤럭시 모델, 모든 브라우저 | https://docs.tosspayments.com/guides/v2/get-started/payment-methods |
| 해외카드(USD/JPY 결제), PayPal | "추가 계약 후 사용" | https://docs.tosspayments.com/sdk/v2/widget-rn , https://www.tosspayments.com/about/fee |

카카오페이에 대한 결론: 카카오페이와의 **개별 계약은 필요 없다**. 토스페이먼츠 계약 안에서 결제수단으로 신청한다. 다만 간편결제 수수료에는 "일부 간편결제 서비스 추가 수수료 부과"가 붙는다(https://www.tosspayments.com/about/fee). 카카오페이가 가맹점마다 자체 심사를 하는지, 며칠 걸리는지는 공식 문서에서 찾지 못했다.

참고로 다른 PG인 페이앱은 "카카오페이는 사업자만 이용 가능합니다"라고 명시한다. 비사업자에게 카카오페이를 열어 주는 경로는 이번 조사에서 하나도 발견하지 못했다. https://www.payapp.kr/homepage/guide/guide1.html

## 2. 누가 가맹점이 될 수 있는가

| 항목 | 확인된 내용 | 출처 |
|---|---|---|
| 사업자등록 | 신청 2단계: "PG 신청을 희망하는 사업자등록번호를 입력해주세요." 개인사업자는 "대표자 본인만 신청 가능". 별도 글: "사업자등록과 쇼핑몰 제작을 완료한 사장님이라면 바로 신청 가능" | https://www.tosspayments.com/blog/articles/34303 , https://www.tosspayments.com/blog/articles/semo-60 |
| 정산 계좌 | "반드시 신청된 사업자 명의의 계좌 … 제 3자 정산 계좌는 등록이 불가", 개인사업자는 대표자 본인 명의 | https://www.tosspayments.com/blog/articles/34303 |
| 비사업자(개인) | 직접 계약 경로 없음(위 두 항목이 전제). 명시적 금지 문장은 미확인 | 위와 동일 |
| 간이과세자 | 계약 가능. 카드사 심사에서 "간이과세자, 비영리기관, 공공기관은 통신판매업 신고번호가 없어도 괜찮아요" | https://www.tosspayments.com/blog/articles/53711 |
| 통신판매업 신고 | 앱/사이트 하단에 신고번호 표기 필요. "없을 경우 국민카드 심사가 제외돼요"(간이과세자 등은 예외) | https://www.tosspayments.com/blog/articles/53711 |
| 카드사 심사 준비물 | 지금 구매 가능한 상품 1개 이상, 상품 금액=결제 금액, 상품 이미지, 배송·환불 정책, 하단에 사업자등록번호·상호·주소·대표자·고객센터 연락처·이메일, 결제 연동 완료(실제 앱/사이트 기준). 앱이면 "앱스토어 다운로드 링크"를 제출 | https://www.tosspayments.com/blog/articles/53711 , https://www.tosspayments.com/blog/articles/34303 |
| 제출 서류 | 사업자등록증. 법인은 법인등기부등본·법인인감증명서·주주명부(3개월 이내). 대리인 신청 시 위임장. 개인사업자 전체 서류 목록은 페이지에서 확인 못 함 | https://www.tosspayments.com/blog/articles/34303 |
| 소요 기간 | 신청서 심사 안내 "1~3 영업일", 토스 소개 페이지 "평균 가입승인 3일 이내", 카드사 심사 "계약 완료 후 최대 10~14 영업일" | https://www.tosspayments.com/blog/articles/34303 , https://toss.im/business/pg , https://www.tosspayments.com/blog/articles/53711 |
| 가입비·연관리비 | 가입비 220,000원(최초 1회), 연관리비 110,000원(연 1회). "계약형태에 따라 상이", 호스팅사 경유 가입은 호스팅사 정책 적용 | https://www.tosspayments.com/about/fee |
| 결제 수수료(VAT 별도) | 카드 일반 3.4%, 간편결제 3.4%(일부 추가 수수료), 계좌이체 2.0%(최저 200원), 가상계좌 건당 400원, 휴대폰 실물 3.5%, 상품권 9.0%, 브랜드페이 카드 4.3% | https://www.tosspayments.com/about/fee |
| 영세·중소 우대 | "신규 사업자는 가입 시 '일반' 등급으로 적용되고, 매년 상반기・하반기 국세청에서 명단을 받아 자동으로 반영, 환급" | https://www.tosspayments.com/about/fee |
| 보증보험 | "정산한도 1,000만원까지 보증보험 면제 혜택". 같은 페이지 그림에 "5,000,000원"도 표기되어 어느 쪽이 현행인지 불명 | https://www.tosspayments.com/about/fee |
| 정산 주기 | "평균 5일 이내 정산" | https://www.tosspayments.com/about/fee |
| 업종·금액 제한 | 등록유의업종 존재. 500만 원 이상 고가 상품은 심사 반려 또는 3~4영업일 추가 | https://www.tosspayments.com/blog/articles/53711 |

토스페이먼츠는 사업자등록·통신판매업 신고를 대신 접수해 주는 무료 "바로신청"을 운영한다. 대상은 "온라인 쇼핑몰이나 sns마켓 등 통신판매업을 준비 중인 개인사업자", 신청 후 약 3일. https://www.tosspayments.com/blog/articles/business-registration

## 3. 계약 없이 되는 것: 테스트 모드

| 질문 | 답 | 출처 |
|---|---|---|
| 누구나 받을 수 있나 | "이메일 주소만으로 토스페이먼츠에 회원가입", 가입하면 "개발 연동 체험 상점"의 테스트 키 발급. 블로그 제목 그대로 "회원가입, 사업자번호 없이 결제 테스트하기" | https://docs.tosspayments.com/reference/using-api/api-keys , https://docs.tosspayments.com/blog/how-to-test-toss-payments |
| 키 형태 | 테스트 키는 `test`, 라이브 키는 `live`로 시작. 주문서형·결제창형은 `test_gck`/`test_gsk`, API 개별 연동은 `test_ck`/`test_sk` | https://docs.tosspayments.com/reference/using-api/api-keys |
| 돈이 움직이나 | "결제가 승인되어도 실제 결제수단에서 돈이 출금되지 않아요." | https://docs.tosspayments.com/guides/v2/get-started/environment |
| 계약 전 테스트 가능한 간편결제 | 토스페이, 네이버페이, 애플페이, 삼성페이, SSG페이, 엘페이, 핀페이 | 위와 동일 |
| 카카오페이 | "계약 이후에 MID로 발급받는 상점용 테스트 키로만 연동" → 계약 전 불가 | 위와 동일 |
| 페이코 | "테스트 키로 연동할 수 없어요. 라이브 키로 테스트하세요." | 위와 동일 |
| 가상계좌 | 계좌번호 앞에 'X', 실제 입금 불가, 테스트 결제내역 메뉴에서 모의 입금 처리. 단 연동 가이드는 "가상계좌는 문서용 테스트 키로 테스트할 수 없습니다"라고 적어, 로그인해서 받은 체험 상점 키가 필요함 | 위와 동일 , https://docs.tosspayments.com/guides/v2/payment-widget/integration |
| 기타 제한 | API 분당 100건, 영수증 URL은 생기나 데이터 없음, 정산 기록 없음, 가상계좌 안내 문자 미발송 | https://docs.tosspayments.com/guides/v2/get-started/environment |
| 체험 상점에서 되는 것 | API 로그·테스트 내역 확인, 웹훅 설정, 가상계좌 모의 입금 | https://docs.tosspayments.com/blog/how-to-test-toss-payments |
| 실제 배포 앱에 테스트 키를 넣으면 | 결제는 "가상으로 승인"되어 구매자 돈이 빠지지 않고 크리에이터도 돈을 받지 못한다. 구매자 화면에는 성공으로 보이므로 실서비스에 넣으면 무료 주문이 발생한다. 약관상 금지 여부는 약관을 열지 못해 미확인 | https://docs.tosspayments.com/reference/using-api/api-keys |

즉 테스트 모드는 "미리보기에서 결제 흐름이 돌아가는 것을 보여 주는 용도"로만 쓸 수 있다. 카카오페이 버튼이 실제로 동작하는 모습은 계약 전에는 보여 줄 수 없다.

## 4. 사업자등록이 없는 사람을 위한 대안

법이 먼저다. 아래 두 의무는 결제 도구와 무관하다.

| 의무 | 기준 | 출처 |
|---|---|---|
| 사업자등록 (부가가치세법) | "일회성이 아닌 계속적, 반복적으로 … 판매 및 중개행위를 하는 경우 사업자 등록을 하여야 합니다." "사업을 시작한 날로부터 20일 이내". "통신판매업 신고 여부와 관계없이 사업자등록은 반드시" | https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2483&cntntsId=7804 , https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2443&cntntsId=7776 |
| 통신판매업 신고 (전자상거래법) | 면제: "직전년도 동안 통신판매업의 거래횟수가 50회 미만인 경우 및 … 간이과세자인 경우". 근거 고시는 「통신판매업 신고 면제 기준에 대한 고시」[시행 2022. 4. 5., 공정위 고시 제2022-4호] | https://news.seoul.go.kr/economy/archives/95 , https://www.law.go.kr/행정규칙/통신판매업신고면제기준에대한고시 |
| 신고의 전제 | 통신판매업 신고 구비서류에 사업자등록증 사본이 포함 → 신고하려면 사업자등록이 먼저 | https://news.seoul.go.kr/economy/archives/95 |
| 간이과세자 납부면제 | 연 공급대가 4,800만 원 미만이면 부가세 납부의무 면제(신고 의무는 별개) | https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2480&cntntsId=7802 |

주의: 토스페이먼츠 블로그(2025-03)는 면제 기준을 "6개월간 거래 횟수 20회 미만 또는 거래 금액 1,200만 원 미만"으로 적고 있는데, 이는 서울시 안내와 고시 시행일(2022-04-05)에 비추어 옛 기준으로 보인다. https://www.tosspayments.com/blog/articles/34665

정리하면 홈베이커는 간이과세자로 사업자등록만 하면 통신판매업 신고는 면제되고, 토스페이먼츠 카드사 심사에서도 신고번호 없이 통과할 수 있다(2장). 사업자등록 자체를 피할 합법적 방법은 "일회성 판매"뿐이다. 식품은 별도로 영업신고(즉석판매제조·가공업 등) 문제가 있으나 이번 조사 범위 밖이다.

서비스별:

| 서비스 | 비사업자가 카드결제를 받을 수 있나 | 수수료·한도 | 비고 | 출처 |
|---|---|---|---|---|
| 페이앱(PayApp) | 가능. "사업자 없는 개인도 사용 OK". 개인판매자 서류: 계약서, 신분증 사본, 통장사본 | 비사업자 개인: 카드·간편결제 4.0%, 휴대폰 4.0%, 계좌이체 2.3%, 가상계좌 220원(VAT 별도). 초기등록비 0원(이벤트), 유지비 0원. 정산 D+3. 건당 50만 원 이상 또는 월 500만 원 이상이면 보증보험 요청 가능 | "카카오페이는 사업자만 이용 가능". API 연동 제공. 비사업자 전용 결제 한도는 공식 페이지에서 찾지 못함 | https://www.payapp.kr/ , https://www.payapp.kr/homepage/guide/guide1.html , https://www.payapp.kr/homepage/guide/guide3.html , https://www.payapp.kr/homepage/guide/guide4.html , https://www.payapp.kr/homepage/guide/guide5.html |
| 네이버 스마트스토어 | 개인 판매자 유형이 존재함(공식 도움말에 "[개인 판매자 전용] 사업자 전환을 꼭 해야 하나요?" 등 FAQ가 있음). 결제는 네이버가 처리 | 본문 미확인 | 자체 앱이 아니라 네이버 안의 상점이므로 "내 앱에서 결제"가 아님 | https://help.sell.smartstore.naver.com/faq/search.help?searchKeyword=%EA%B0%9C%EC%9D%B8%20%ED%8C%90%EB%A7%A4%EC%9E%90 |
| 토스페이먼츠 링크페이 | 불가(토스페이먼츠 가맹점의 추가 계약 상품) | 결제수단별 기본 수수료 | 앱 없이 링크로 결제받는 용도 | https://docs.tosspayments.com/guides/v2/linkpay |
| 토스 송금 링크·토스아이디, 카카오페이 송금 코드 | 카드결제가 아니라 개인 간 계좌 송금 | 약관상 상업적 이용 제한 여부 미확인 | 구매안전(에스크로)·카드 취소·영수증이 없음. 반복 판매면 사업자등록 의무는 그대로 | 미확인 |
| 유니크로 | 미확인 | 미확인 | | 미확인 |
| 포트원(PortOne) | 포트원은 PG가 아니라 PG 계약을 중개·연동한다. 신청서에 "사업자 정보"를 입력하고 서류 FAQ도 개인사업자/법인사업자만 다룸. 비사업자 가능 여부는 명시 문장 미확인 | 추천 패키지 이용 시 "평균 22만 원의 가입비가 면제" | 가입만으로 테스트 채널 사용 가능. "PG 제휴 간편결제는 실제 출금까지 이루어지므로 직접 환불해야" 함 | https://blog.portone.io/pg_onboarding_process/ |

## 5. 플랫폼 모델

### 5.1 법: 플랫폼이 돈을 받아 재정산하면 PG 등록 대상

- 토스페이먼츠 설명: "간편결제사로부터 정산금을 받은 뒤 다시 입점업체나 파트너사에 재정산하는 과정이 수반되는 업이라면 모두 전자지급결제대행업(PG) 의무 등록 대상", 크리에이터 대상 정산 플랫폼도 예시에 포함. 미등록 재정산은 "3년 이하의 징역 또는 2천만 원 이하의 벌금". 등록 요건은 자본금 10억 원 이상, 부채비율 200% 이내, 전산 전문인력 5인 이상 등. https://www.tosspayments.com/blog/articles/amendment
- 2025-11-27 국회 통과 개정 전자금융거래법: PG 정산자금 전액 외부관리 의무, PG업 정의를 "자기 사업이 아닌 제3자 간 거래에서 대가를 수수하고 정산을 대행하는 것으로 명확화", 공포 1년 후 시행. https://www.fsc.go.kr/po010101/85751
- 법률신문 기고(2026-10-26): 주요 규정은 2026-12-17 시행 예정. 2026-10-01부터 상위 PG는 하위 PG를 정기 위험평가해야 하며, "통신판매중개 등 다른 업무를 하면서 부수적으로 정산을 대행하는 하위 사업자"에는 등록 요건 항목을 적용하지 않는다(감독규정 부칙). https://www.lawtimes.co.kr/news/articleView.html?idxno=228374
- 개정법 제3조 제4항이 전자상거래법 등에 따른 업무 과정의 부수적 정산 대행을 적용 범위에서 제외한다는 내용은 검색 요약으로만 확인했다(원문 미확인). 이 플랫폼이 그 예외에 해당하는지는 법률 검토가 필요하다.

### 5.2 토스페이먼츠 지급대행

| 항목 | 내용 | 출처 |
|---|---|---|
| 정의 | "오픈마켓에서 발생한 매출을 토스페이먼츠가 오픈마켓을 대신하여 셀러(입점 판매자)에게 지급하는 서비스" | https://docs.tosspayments.com/guides/v2/payouts |
| 토스의 주장 | "PG 사인 토스페이먼츠 정산계좌에서 돈이 빠져나가는 형태가 되기에 전자지급결제대행업(PG) 등록 없이도 합법적으로 정산을 진행할 수 있어요." (토스페이먼츠 자사 블로그의 주장) | https://www.tosspayments.com/blog/articles/amendment |
| 개인 셀러 | 가능. "개인 및 개인사업자 셀러는 본인인증이 필요" → 문자 본인인증 후 "일주일에 1천만원 미만의 정산금을 지급대행". 1천만 원 이상이면 KYC 심사(서류 제출, 최대 2영업일) | https://docs.tosspayments.com/guides/v2/payouts , https://www.tosspayments.com/blog/articles/34469 , https://www.tosspayments.com/blog/articles/30357 |
| 계약 | 별도 서비스 이용 신청. API로 요청하려면 이메일·디스코드로 API 사용 신청 | https://docs.tosspayments.com/guides/v2/payouts |
| 연동 | 셀러 등록·지급 요청은 보안 키로 Request Body를 JWE 암호화. 기본으로 요청자·승인자 권한 분리 적용(승인자가 본인인증 후 승인해야 이체) | 위와 동일 |
| 지급 | 바로지급은 영업일 08:00~15:00, 예약지급은 익일부터. 1회 100건, 건당 10억 미만. KRW만 | 위와 동일 |
| 책임 | "지급한 정산 금액은 회수하기 어렵습니다. 토스페이먼츠는 지급 관련 책임이 없기 때문에" | 위와 동일 |
| 테스트 | 테스트 환경에서는 법인사업자 셀러만 등록 가능 → 개인 셀러 흐름은 테스트 불가 | https://docs.tosspayments.com/guides/v2/get-started/environment |
| 수수료 | 공개 페이지에서 찾지 못함("라이브 환경에서 테스트하면 수수료가 부과") | https://docs.tosspayments.com/guides/v2/payouts |

이 구조에서 가맹점(카드 매출전표상 판매자)은 플랫폼이다. 플랫폼이 사업자등록·통신판매업(중개) 신고·카드사 심사·환불/CS의 1차 창구가 된다.

### 5.3 플랫폼이 돈을 만지지 않는 가장 가벼운 구조

각 크리에이터가 토스페이먼츠와 직접 계약하고 플랫폼은 키만 받아 연결하는 방식이다.

- 토스페이먼츠 제휴 파트너 프로그램: 대상에 "솔루션을 공급하는 기업 (예시: 쇼핑몰 솔루션 · ERP · 예약 · 배달 · SaaS)" 포함. 절차는 신청폼 → 약 30분 상담 → 파트너 계약, "내부 심사에 따라 선정된 기업에 세부 조건을 개별 안내". "고객사의 결제가 시작되면 거래액에 따라 정산이 진행"(유치 수수료). https://www.tosspayments.com/blog/articles/53129
- 하위가맹점은 파트너 전용 "바로신청 URL"로 각자 전자계약을 한다. 사업자등록번호 입력, 본인인증, 결제수단 선택, 사업자 명의 계좌가 필요하다. 계약 후 "토스페이먼츠 신청정보를 필요 시 파트너사로 전달 부탁드려요. MID API 연동 키 등"이라고 적혀 있어 키 전달은 수동이다. https://www.tosspayments.com/blog/articles/34303
- 가맹점 온보딩용 OAuth나 키 발급 API는 공개 문서에서 찾지 못했다. 문서에 나오는 OAuth는 브랜드페이 구매자 인증용이다. https://docs.tosspayments.com/llms.txt
- 카페24·아임웹이 토스페이먼츠와 어떤 방식으로 자동 연동하는지는 확인하지 못했다. 토스 측 설명은 "호스팅 서비스 내에서 원하는 PG사를 선택해 신청서를 작성"까지다. https://www.tosspayments.com/blog/articles/semo-60

### 5.4 포트원

- 파트너 정산 자동화: 정산금 계산, 세금계산서, "지급대행을 통한 이체 자동화"를 제공하는 소프트웨어다. https://developers.portone.io/platform/ko/readme.md
- 포트원이 자금을 보관하는지, 개인(비사업자) 파트너 지급이 되는지는 공식 문서 본문에서 확인하지 못했다. 관련 블로그 글 3건은 404였다.

## 6. 모바일(React Native / Expo)

| 항목 | 내용 | 출처 |
|---|---|---|
| 공식 SDK | `@tosspayments/widget-sdk-react-native`. 최신 1.5.5(2026-12-02 게시). peer: `react-native-webview >=13.3.0 <14.0.0` | https://registry.npmjs.org/@tosspayments/widget-sdk-react-native , https://docs.tosspayments.com/sdk/v2/widget-rn |
| 요구 사항 | Node 18+, React Native 권장 0.76+, iOS 15.1+, Android 7.0(API 24)+, Kotlin 1.9.25+ | https://docs.tosspayments.com/sdk/v2/widget-rn |
| 앱 전환 | "카드사 앱은 SDK가 앱 스킴으로 열고, 결제 화면은 https로 열려요." Android 추가 설정 없음. `appScheme`을 넘기면 "외부 앱(페이북/ISP)에서 상점 앱으로 돌아올 수 있습니다" | 위와 동일 |
| WebView 직접 구현 시 | Android는 Intent URL을 앱스킴 URL로 변환해야 카드사 앱으로 이동(`ConvertUrl`). 네이티브 가이드는 AndroidManifest에 카드·은행 앱 패키지 등록, iOS는 Info.plist `LSApplicationQueriesSchemes`에 스킴 등록을 요구. iOS 27부터 등록 가능 스킴이 50개→25개로 줄고, `open(_:options:completionHandler:)`는 등록 없이 호출 가능 | https://docs.tosspayments.com/guides/v2/webview |
| Expo | 공식 문서에 Expo 언급 없음. 패키지에 `android/`, `ios/`, podspec이 들어 있어 네이티브 모듈이다. 따라서 Expo Go에서는 동작하지 않고 dev build(prebuild)가 필요하다고 **추론**한다. 앱 복귀용 스킴도 앱 설정에 등록해야 한다 | https://unpkg.com/@tosspayments/widget-sdk-react-native@1.5.5/?meta |
| 샘플 | 공식 React Native 샘플 저장소 링크 제공(v1 샘플 경로) | https://docs.tosspayments.com/sdk/v2/widget-rn |
| 웹 미리보기 | JavaScript SDK로 같은 주문서형 UI를 띄움. 단 "iframe을 사용하고 있다면 요청 결과 페이지(successUrl, failUrl)로 이동할 수가 없어요" → iframe 미리보기 안에서는 결제 완료 리다이렉트가 막힌다 | https://docs.tosspayments.com/guides/v2/payment-widget/integration |

스토어 정책:

- Apple 3.1.3(e): "If your app enables people to purchase physical goods or services that will be consumed outside of the app, you must use purchase methods other than in-app purchase". 3.1.1: 앱 안의 기능·콘텐츠 잠금 해제는 "you must use in-app purchase". https://developer.apple.com/app-store/review/guidelines/
- Google Play: "Google Play's billing system must not be used" for "purchase or rental of physical goods", "physical services". 디지털 콘텐츠·앱 기능은 Play 결제 필수. https://support.google.com/googleplay/android-developer/answer/9858738

쿠키 주문·예약·배달 같은 실물/현실 서비스 앱은 PG 결제가 맞고(인앱결제는 오히려 금지), 강의 영상·프리미엄 기능 같은 디지털 상품 앱에 PG를 넣으면 심사에서 거절된다. 생성기가 상품 유형을 구분해야 한다.

## 7. 모든 연동에 필요한 서버 측

| 요구 | 문서 문장 | 출처 |
|---|---|---|
| 승인은 서버에서 | "successUrl로 전달된 결제 정보를 서버에서 검증하고 결제 승인 API를 호출하면 결제가 완료돼요." 승인 API를 호출해야 실제로 금액이 차감됨 | https://docs.tosspayments.com/guides/v2/payment-widget/integration |
| 시크릿 키 보관 | "시크릿 키는 외부에 노출되면 안 돼요. GitHub, 클라이언트 코드 등 외부에 보이는 곳에 추가하지 마세요." SDK에 넣으면 `INSECURE_KEY_USAGE` 에러 | https://docs.tosspayments.com/reference/using-api/api-keys |
| 인증 방식 | 시크릿 키 + `:`를 base64 인코딩한 Basic 인증 헤더 | https://docs.tosspayments.com/guides/v2/payment-widget/integration |
| 금액 검증 | 결제 요청 전 `orderId`와 `amount`를 서버에 저장하고, 리다이렉트로 돌아온 `amount`가 같은지 "반드시 확인"(클라이언트 금액 조작 방지) | 위와 동일 |
| 시간 제한 | "결제 요청이 완료된 이후 10분 이내에 결제를 승인해야 됩니다." | 위와 동일 |
| 저장 | `paymentKey`, `orderId`는 서버에 필수 저장(조회·취소용) | 위와 동일 |
| 웹훅 | `PAYMENT_STATUS_CHANGED`(모든 결제수단), `DEPOSIT_CALLBACK`(가상계좌 입금), `CANCEL_STATUS_CHANGED`, `payout.changed`, `seller.changed` 등. 가상계좌는 "반드시 웹훅을 연동해야 최종 입금 알림" | https://docs.tosspayments.com/guides/v2/webhook , https://docs.tosspayments.com/guides/v2/payment-widget/integration |
| 웹훅 검증 | 보안 키로 `tosspayments-webhook-signature` 헤더 서명 검증 | https://docs.tosspayments.com/reference/using-api/api-keys |
| 키 일치 | 클라이언트 키와 시크릿 키는 세트. 섞으면 `INVALID_API_KEY` | 위와 동일 |

생성되는 앱마다 시크릿 키를 쥔 서버 엔드포인트(승인, 취소, 웹훅 수신)와 주문 테이블이 있어야 한다. 앱 번들이나 웹 미리보기 코드에 시크릿 키를 넣는 설계는 불가하다.

---

## 플랫폼이 할 수 있는 구조 3가지 (크리에이터가 할 일이 적은 순)

### 구조 A. 플랫폼이 가맹점, 크리에이터는 "셀러" (토스페이먼츠 지급대행)

- **크리에이터가 할 일**: 휴대폰 본인인증, 정산 계좌 입력. 주 1천만 원 이상 받게 되면 KYC 서류 제출. 사업자등록 없이 시작 가능. 카카오페이도 플랫폼 계약으로 사용 가능.
- **플랫폼이 만들 것**: 플랫폼 명의 토스페이먼츠 계약 + 지급대행 계약 + API 사용 신청. 셀러 등록/지급 요청(JWE 암호화), 주문·정산 원장, 수수료 계산, 지급 승인자 운영, 환불·분쟁 처리, 셀러 상태 웹훅. 플랫폼의 사업자등록·통신판매(중개)업 신고, 카드사 심사.
- **법적 위험**: 셋 중 가장 크다. 플랫폼이 통신판매중개자이자 카드 가맹점이 되어 소비자 분쟁·환불의 1차 책임을 진다. PG 등록 면제는 토스페이먼츠의 설명에 기대는 것이며 개정법이 2026-12-17에 시행된다. 지급한 돈은 회수가 어렵다. 반복 판매하는 크리에이터의 사업자등록 의무는 그대로여서, 미등록 판매를 플랫폼이 구조적으로 돕는 모양이 될 수 있다. 크리에이터마다 별도 앱으로 배포되는 형태를 토스페이먼츠와 카드사가 하나의 오픈마켓으로 승인할지는 문의가 필요하다.

### 구조 B. 크리에이터가 개인 판매자용 PG에 직접 가입 (예: 페이앱)

- **크리에이터가 할 일**: 페이앱 가입, 계약서·신분증·통장사본 제출(첫 정산 전). 사업자등록 없이 카드결제 수취 가능.
- **플랫폼이 만들 것**: 페이앱 API 연동 템플릿(결제 요청, 서버 측 결과 수신), 크리에이터별 연동 정보 보관, 가입 안내 화면. 자금은 플랫폼을 거치지 않는다.
- **법적 위험**: 플랫폼의 자금 관련 위험은 낮다. 크리에이터는 수수료 4.0%를 내고 카카오페이를 쓸 수 없으며, 반복 판매면 사업자등록 의무가 있다. 비사업자 한도, API의 React Native 지원 수준, 개인 판매자 계정을 제3자 앱에 연동해도 되는지는 미확인이다.

### 구조 C. 크리에이터가 토스페이먼츠와 직접 계약, 플랫폼은 연결만 (제휴 파트너)

- **크리에이터가 할 일**: 사업자등록(간이과세자면 통신판매업 신고 면제), 전용 URL로 전자계약, 사업자 명의 계좌, 앱 하단 사업자 정보 표기, 카드사 심사 대기(최대 10~14영업일), 가입비 22만 원·연관리비 11만 원(파트너 조건에 따라 다를 수 있음), 발급된 키를 플랫폼에 입력.
- **플랫폼이 만들 것**: 토스페이먼츠 제휴 파트너 계약, 단계별 신청 안내, 프로젝트별 시크릿 키 암호화 저장, 승인·취소·웹훅 서버 엔드포인트 자동 생성, 심사용 사업자 정보/환불정책 화면 자동 생성, 계약 전에는 테스트 키로 동작하다가 라이브 키로 전환하는 스위치.
- **법적 위험**: 가장 낮다. 플랫폼은 자금을 받지 않으므로 PG 등록 문제가 없고, 판매 책임은 가맹점인 크리에이터에게 있다. 남는 책임은 시크릿 키 보관 보안이다.

세 구조 모두 계약 전 단계에서는 테스트 키로 미리보기 결제를 보여 줄 수 있다(카카오페이 제외). 권고: 기본 경로는 C로 두고 "사업자등록 바로신청" 안내를 흐름에 넣는다. A는 토스페이먼츠 제휴 상담에서 승인 가능 여부와 수수료를 확인하고 법률 검토를 받은 뒤에 결정한다.

## 확인하지 못한 것

- 토스페이먼츠가 "비사업자는 계약 불가"라고 직접 쓴 공식 문장. 신청 절차가 사업자등록번호를 전제한다는 간접 근거만 있다. FAQ 페이지(https://www.tosspayments.com/faq)는 스크립트 렌더링이라 본문을 읽지 못했다.
- 카카오페이·네이버페이가 토스페이먼츠 가맹점에 대해 별도 심사를 하는지, 소요 기간, 간편결제별 추가 수수료율.
- 토스페이먼츠 약관상 테스트 키를 배포 앱에 넣는 것의 허용 여부(약관 미열람).
- 토스페이먼츠 영세·중소 우대 수수료율 구간(해당 글 미열람), 개인사업자 제출 서류 전체 목록, 보증보험 면제 한도가 1,000만 원인지 500만 원인지.
- 지급대행 수수료, 개인 셀러가 반복 판매할 때 토스페이먼츠가 사업자 전환을 요구하는지, 크리에이터별 개별 앱 구조를 오픈마켓으로 인정하는지.
- 가맹점 온보딩용 API/OAuth의 존재 여부(공개 문서에는 없음, 파트너 계약 시 비공개 제공 가능성은 미확인), 카페24·아임웹의 실제 연동 방식.
- 개정 전자금융거래법 조문 원문(제3조 제4항 예외 포함). 금융위 보도자료와 법률신문 기고만 읽었다.
- 「통신판매업 신고 면제 기준에 대한 고시」 본문. law.go.kr에서는 제목과 시행일만 확인했고 기준 문구는 서울시 안내에서 인용했다. 서울시 안내의 "간이과세자(직전년도 매출액 8,000만원 미만)" 괄호 금액이 현행인지 미확인.
- 사업자 미등록 가산세율.
- 네이버 스마트스토어 개인 판매자의 가입 서류·한도·사업자 전환 기준(공식 FAQ 제목만 확인).
- 페이앱 비사업자 결제 한도, "페이앱 라이트"(1회 50만 원·월 200만 원·수수료 4%라는 2020년경 기사, 검색 요약만 확인)의 현재 운영 여부, 혁신금융서비스 지정 근거.
- 유니크로 전체.
- 카카오페이 송금 코드·토스 송금 링크의 약관상 상업적 이용 제한. 카카오페이 개발자 문서(https://developers.kakaopay.com)는 스크립트 렌더링이라 읽지 못했다.
- 포트원: 비사업자 실연동 가능 여부, 파트너 정산의 자금 보관 주체와 개인 파트너 지급, 온보딩 API. "대부분의 PG사는 개인(비사업자) 파트너에 대한 정산을 지원하지 않습니다"라는 포트원 블로그 문장은 검색 요약으로만 확인했다.
- Expo Go 동작 여부는 패키지 구조에 근거한 추론이며 실제 실행으로 검증하지 않았다. 공식 SDK가 v2 주문서형 UI 전 기능을 지원하는지도 실행 검증하지 않았다.
- 식품 판매에 필요한 영업신고 등 업종별 인허가(조사 범위 밖).
