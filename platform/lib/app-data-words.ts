// Plain Korean names for the English names generated apps give their kinds
// of data and their fields, for the dashboard. Only common, unambiguous
// words; anything else is shown as the app named it (underscores as spaces),
// which is still the app's own word. Shared by the page and the routes'
// change history.

const KINDS: Record<string, string> = {
  orders: '주문', order_items: '주문 항목', menu: '메뉴', menus: '메뉴', menu_items: '메뉴', products: '상품', items: '항목',
  posts: '글', comments: '댓글', replies: '답글', notices: '공지', messages: '메시지', chats: '대화', likes: '좋아요',
  reviews: '리뷰', ratings: '평점', profiles: '프로필', members: '회원', users: '사용자', friends: '친구', follows: '팔로우',
  todos: '할 일', tasks: '할 일', notes: '메모', memos: '메모', diaries: '일기', diary: '일기', entries: '기록', logs: '기록', records: '기록',
  events: '일정', schedules: '일정', reservations: '예약', bookings: '예약', appointments: '예약', categories: '분류', tags: '태그',
  carts: '장바구니', cart_items: '장바구니 항목', payments: '결제', stamps: '도장', points: '포인트', coupons: '쿠폰',
  scores: '점수', high_scores: '최고 점수', games: '게임', game_sessions: '게임 기록', achievements: '업적', levels: '레벨',
  habits: '습관', habit_logs: '습관 기록', workouts: '운동', meals: '식사', expenses: '지출', incomes: '수입', transactions: '거래',
  budgets: '예산', goals: '목표', photos: '사진', images: '사진', files: '파일', bookmarks: '북마크', favorites: '즐겨찾기',
  questions: '질문', answers: '답변', votes: '투표', polls: '투표', rooms: '방', groups: '모임', settings: '설정',
};

const FIELDS: Record<string, string> = {
  id: '번호', user_id: '사용자', author_id: '쓴 사람', owner_id: '주인', created_at: '만든 때', updated_at: '고친 때', inserted_at: '만든 때',
  name: '이름', title: '제목', content: '내용', body: '내용', text: '내용', description: '설명', note: '메모', notes: '메모', memo: '메모',
  price: '가격', amount: '금액', total: '합계', quantity: '수량', qty: '수량', count: '개수', status: '상태', state: '상태',
  category: '분류', type: '종류', kind: '종류', date: '날짜', time: '시간', due_date: '마감일', start_at: '시작', end_at: '끝',
  done: '완료', completed: '완료', is_done: '완료', is_completed: '완료', checked: '확인', pinned: '고정', is_public: '공개', hidden: '가림',
  score: '점수', points: '포인트', level: '레벨', rating: '평점', stars: '별점', likes: '좋아요 수', views: '조회수',
  image_url: '사진 주소', photo_url: '사진 주소', url: '주소', link: '링크', email: '이메일', phone: '전화번호', address: '주소',
  nickname: '별명', username: '아이디', display_name: '보이는 이름', bio: '소개', avatar_url: '프로필 사진', color: '색', emoji: '이모지',
  sort_order: '순서', position: '순서', order_index: '순서', duration: '시간', minutes: '분', calories: '칼로리', weight: '무게',
  stock: '재고', sold_out: '품절', available: '판매 중', is_available: '판매 중', post_id: '글', order_id: '주문', menu_id: '메뉴',
};

function plain(name: string) {
  return name.replace(/_/g, ' ').trim();
}

export function kindName(key: string): string {
  return KINDS[key] ?? plain(key);
}

export function fieldName(name: string): string {
  return FIELDS[name] ?? plain(name);
}
