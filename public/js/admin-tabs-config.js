/**
 * JG Portal 통합 관리자 센터 - 대메뉴별 서브탭 구성 명세
 * admin-tabs-config.js (admin-core.js 전단 로드)
 */
window.ADMIN_SUBTABS_CONFIG = {
    'tab-overview': [
        { id: 'subpane-overview-home', label: '한눈 요약 & 이상징후', icon: '🚦' },
        { id: 'subpane-overview-processes', label: '듀얼 서버 & 프로세스', icon: '🚀' },
        { id: 'subpane-overview-logs', label: '실시간 통합 로그', icon: '💻' }
    ],
    'tab-blood': [
        { id: 'subpane-blood-backup', label: '데이터 백업 & CSV 복구', icon: '💾' },
        { id: 'subpane-blood-threshold', label: '위험 기준치 설정', icon: '⚙️' },
        { id: 'subpane-blood-records', label: '최근 혈압 측정 기록', icon: '🩸' },
        { id: 'subpane-blood-care', label: '약 챙겨먹기 · 병원 · 아이 체온', icon: '💊' },
        { id: 'subpane-blood-events', label: '사진 판독·알림 이력', icon: '📋' },
        { id: 'subpane-blood-logs', label: '런타임 로그 콘솔', icon: '💻' }
    ],
    'tab-asset': [
        { id: 'subpane-asset-summary', label: '포트폴리오 & 백업', icon: '📊' },
        { id: 'subpane-asset-accounts', label: '증권 계좌별 현황', icon: '📂' },
        { id: 'subpane-asset-holdings', label: '보유 종목 상세', icon: '💼' },
        { id: 'subpane-asset-events', label: '알림·OCR·배당 내역', icon: '📡' },
        { id: 'subpane-asset-logs', label: '런타임 로그 콘솔', icon: '💻' }
    ],
    'tab-news': [
        { id: 'subpane-news-collect', label: '즉시 수집 & DB현황', icon: '🚀' },
        { id: 'subpane-news-articles', label: '최근 수집 기사 (10선)', icon: '📑' },
        { id: 'subpane-news-weather', label: '날씨 캐시 · 포털 랭킹', icon: '🌤️' },
        { id: 'subpane-news-history', label: '수집 이력 & 로그 콘솔', icon: '📋' },
        { id: 'subpane-news-ai', label: 'AI 요약·속보 관제', icon: '🤖' }
    ],
    'tab-album': [
        { id: 'subpane-album-summary', label: '사진첩 통계 & 스토리지', icon: '📊' },
        { id: 'subpane-album-storage', label: '외장 SSD · 캐시 · HD 화질', icon: '💿' },
        { id: 'subpane-album-photos', label: '최근 업로드 사진 관리', icon: '🖼️' },
        { id: 'subpane-album-members', label: '가족 구성원 활동 현황', icon: '👥' },
        { id: 'subpane-album-ai-logs', label: 'AI 분석 이력 & 로그', icon: '🤖' },
        { id: 'subpane-album-logs', label: '서버 런타임 로그', icon: '💻' }
    ],
    'tab-wiki': [
        { id: 'subpane-wiki-overview', label: '위키 현황 & 퀵카드', icon: '📊' },
        { id: 'subpane-wiki-routines', label: '요일별 루틴 & 할 일', icon: '📅' },
        { id: 'subpane-wiki-ddays', label: 'D-Day & 소모품 주기', icon: '⏳' },
        { id: 'subpane-wiki-configs', label: 'Wi-Fi & 비상 의료', icon: '📶' },
        { id: 'subpane-wiki-pages', label: '위키 문서 보관함', icon: '📖' },
        { id: 'subpane-wiki-governance', label: '수정 이력·AI 로그', icon: '📜' },
        { id: 'subpane-wiki-logs', label: '런타임 로그 콘솔', icon: '💻' }
    ],
    'tab-study': [
        { id: 'subpane-study-overview', label: '기본 설정 · 태블릿', icon: '⚙️' },
        { id: 'subpane-study-profiles', label: '아이 프로필 · 도장 · 오답', icon: '🧒' },
        { id: 'subpane-study-missions', label: '미션 · 커리큘럼 · 사전', icon: '🧭' },
        { id: 'subpane-study-plaza', label: '포켓몬 · 광장 · 상점', icon: '🐾' },
        { id: 'subpane-study-creative', label: '색칠 작품 · AI 도안', icon: '🎨' },
        { id: 'subpane-study-kids', label: '아이 전용 계정 발급', icon: '📱' }
    ],
    'tab-life': [
        { id: 'subpane-life-calendar', label: '가족 캘린더 · 일정', icon: '📅' },
        { id: 'subpane-life-memo', label: '가족 메모 · 통계', icon: '📝' },
        { id: 'subpane-life-kindergarten', label: '유치원 사진 수집기', icon: '🏫' }
    ],
    'tab-backup': [
        { id: 'subpane-backup-status', label: '정기 백업 & 즉시 실행', icon: '📦' },
        { id: 'subpane-backup-logs', label: '실시간 백업 로그 콘솔', icon: '📋' }
    ],
    'tab-database': [
        { id: 'subpane-db-browse', label: '데이터 브라우징 & 관리', icon: '🗄️' },
        { id: 'subpane-db-query', label: 'SQL 쿼리 콘솔', icon: '⚡' },
        { id: 'subpane-db-schema', label: '테이블 구조 명세', icon: '📐' }
    ],
    'tab-security': [
        { id: 'subpane-security-family', label: '우리 가족 및 권한 관리', icon: '👨‍👩‍👧‍👦' },
        { id: 'subpane-security-logs', label: '최근 로그인 시도 이력', icon: '🔒' },
        { id: 'subpane-security-audit', label: '관리자 작업 감사 로그', icon: '📜' },
        { id: 'subpane-security-check', label: '원클릭 보안 자가점검', icon: '🔎' },
        { id: 'subpane-security-stack', label: 'SSO & 기술 스택 명세', icon: '🛡️' },
        { id: 'action-password-modal', label: '마스터 비밀번호 변경 (팝업)', icon: '🔑', isModal: true }
    ],
    'tab-modules': [
        { id: 'subpane-modules-list', label: '서비스 모듈 목록', icon: '📋' },
        { id: 'subpane-modules-widgets', label: '대시보드 위젯 배치', icon: '🍱' },
        { id: 'subpane-modules-notice', label: '가족 한 줄 공지 배너', icon: '📢' },
        { id: 'subpane-modules-guide', label: '모듈 개발 가이드', icon: '📖' }
    ],
    'tab-ai': [
        { id: 'subpane-ai-config', label: 'AI 비서 운영 설정', icon: '⚙️' },
        { id: 'subpane-ai-status', label: 'AI 엔진 상태 및 점검', icon: '🤖' },
        { id: 'subpane-ai-audit', label: '대화·라우팅 감사 이력', icon: '🛡️' },
        { id: 'subpane-ai-ops', label: '로컬 AI 자동화', icon: '⚡' },
        { id: 'subpane-modules-search', label: '통합 검색 · 웹봇 관제', icon: '🔍' }
    ],
    'tab-notify': [
        { id: 'subpane-security-push', label: '통합 알림 · 웹 푸시 기기', icon: '🔔' },
        { id: 'subpane-study-telegram', label: '텔레그램 봇 · 화이트리스트', icon: '✈️' },
        { id: 'subpane-notify-server-alerts', label: '서버 장애 알림 · 이력', icon: '🚨' },
        { id: 'subpane-notify-schedulers', label: '백그라운드 스케줄러', icon: '⏱️' }
    ]
};
