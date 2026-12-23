const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { JWT_SECRET, INTERNAL_API_SECRET, ADMIN_USERS } = require('../config/constants');
const { db, newsDb, albumDb } = require('../services/db');
const { authenticateToken } = require('../middleware/auth');
const { getLiveWeatherData, CITY_LIST, normalizeCityCode, getDefaultWeatherCity } = require('../services/weather.service');
const { findNearestCityByCoords } = require('../services/weather.coords');
const { getPortalSummary, invalidateSummaryCache } = require('../services/portalSummary.service');
const { getTickerData, invalidateTickerCache } = require('../services/portalTicker.service');
const { getModuleById, isServiceAllowed } = require('../services/moduleRegistry.service');

// 1. 요약 데이터 조회 API (메인 대시보드 카드용, SWR 60초 캐시 및 백그라운드 무기다림 갱신)
router.get('/api/summary', authenticateToken, async (req, res) => {
    try {
        const responseData = await getPortalSummary(req.user);
        res.json(responseData);
    } catch (err) {
        console.error('요약 데이터 조회 오류:', err);
        res.status(500).json({ success: false, message: '요약 데이터 조회 실패' });
    }
});

// 1-1. 메인 대시보드용 최근 가족 앨범 사진 12선 조회 API (개별 슬라이드 사진 단위 전개)
router.get('/api/portal/recent-photos', authenticateToken, (req, res) => {
    if (!isServiceAllowed(req.user, 'album')) {
        return res.status(403).json({ success: false, message: '앨범 접근 권한이 없습니다.', photos: [] });
    }
    if (!albumDb) {
        return res.json({ success: true, photos: [] });
    }
    // 1) 슬라이드 개별 사진(photo_images) 우선 조회
    const query = `
        SELECT 
            pi.id as image_id,
            p.id as photo_id,
            p.caption,
            pi.thumbnail_filename,
            pi.storage_filename,
            COALESCE(pi.created_at, p.created_at) as created_at,
            COALESCE(m.nickname, '가족') as author_nickname,
            COALESCE(m.avatar_emoji, '😊') as author_emoji,
            (SELECT COUNT(*) FROM photo_comments c WHERE c.photo_id = p.id) as comment_count,
            (SELECT COUNT(*) FROM photo_reactions r WHERE r.photo_id = p.id) as reaction_count
        FROM photo_images pi
        JOIN photos p ON pi.photo_id = p.id
        LEFT JOIN family_members m ON p.member_id = m.id
        ORDER BY pi.id DESC
        LIMIT 12
    `;
    const albumThumbBase = 'https://album.j-jg.cc';

    albumDb.all(query, [], (err, rows) => {
        if (!err && Array.isArray(rows) && rows.length > 0) {
            const photos = rows.map(r => ({
                id: r.photo_id,
                imageId: r.image_id,
                caption: r.caption || '',
                thumbnailUrl: `/album-uploads/thumbnails/${r.thumbnail_filename}`,
                externalThumbnailUrl: `${albumThumbBase}/uploads/thumbnails/${r.thumbnail_filename}`,
                author: r.author_nickname,
                emoji: r.author_emoji,
                createdAt: r.created_at,
                commentCount: r.comment_count || 0,
                reactionCount: r.reaction_count || 0
            }));
            return res.json({ success: true, photos });
        }

        // 2) 폴백: photos 테이블 직접 조회 (과거 단일 사진)
        const fallbackQuery = `
            SELECT 
                p.id as photo_id, p.caption, p.thumbnail_filename, p.storage_filename, p.created_at,
                COALESCE(m.nickname, '가족') as author_nickname,
                COALESCE(m.avatar_emoji, '😊') as author_emoji,
                (SELECT COUNT(*) FROM photo_comments c WHERE c.photo_id = p.id) as comment_count,
                (SELECT COUNT(*) FROM photo_reactions r WHERE r.photo_id = p.id) as reaction_count
            FROM photos p
            LEFT JOIN family_members m ON p.member_id = m.id
            ORDER BY p.id DESC
            LIMIT 12
        `;
        albumDb.all(fallbackQuery, [], (fErr, fRows) => {
            if (fErr) {
                console.error('포털 최근 사진 조회 오류:', fErr.message);
                return res.json({ success: false, photos: [] });
            }
            const photos = (fRows || []).map(r => ({
                id: r.photo_id,
                caption: r.caption || '',
                thumbnailUrl: `/album-uploads/thumbnails/${r.thumbnail_filename}`,
                externalThumbnailUrl: `${albumThumbBase}/uploads/thumbnails/${r.thumbnail_filename}`,
                author: r.author_nickname,
                emoji: r.author_emoji,
                createdAt: r.created_at,
                commentCount: r.comment_count || 0,
                reactionCount: r.reaction_count || 0
            }));
            res.json({ success: true, photos });
        });
    });
});

// 2. 원터치 복약 등록 API
router.post('/api/blood/quick-med', authenticateToken, (req, res) => {
    // 🛡️ 혈압 및 복약 기능은 관리자 전용
    if (!req.user || (req.user.role !== 'admin' && !ADMIN_USERS.has(req.user.username))) {
        return res.status(403).json({ success: false, message: '혈압 및 복약 관리는 관리자 전용 기능입니다.' });
    }
    try {
        const now = new Date();
        const tzOffset = now.getTimezoneOffset() * 60000;
        const nowStr = (new Date(now.getTime() - tzOffset)).toISOString().slice(0, 16);

        db.run(
            `INSERT INTO records (systolic, diastolic, pulse, measured_at, medication_time) VALUES (NULL, NULL, NULL, ?, ?)`,
            [nowStr, nowStr],
            function(err) {
                if (err) {
                    console.error('원터치 복약 등록 실패:', err);
                    return res.status(500).json({ success: false, message: '복약 기록 저장 실패' });
                }
                invalidateSummaryCache(); // 복약 상태 즉시 반영을 위한 캐시 무효화
                res.json({
                    success: true,
                    message: '💊 오늘 혈압약 복용 기록이 성공적으로 등록되었습니다!',
                    id: this.lastID,
                    medication_time: nowStr
                });
            }
        );
    } catch (err) {
        console.error('원터치 복약 처리 오류:', err);
        res.status(500).json({ success: false, message: '서버 내부 오류' });
    }
});

// 3. 하단 실시간 뉴스/속보 티커 API (SWR 무기다림 캐시 패턴 적용: 직전 데이터 0ms 반환 + 백그라운드 비동기 갱신)
router.get('/api/ticker', async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=15');
    try {
        const payload = await getTickerData();
        res.json(payload);
    } catch (e) {
        console.error('티커 데이터 조회 오류:', e);
        res.status(500).json({ success: false, message: '티커 데이터 조회 실패' });
    }
});

// 4. OAuth 방식 SSO 게이트웨이 (15초 초단기 + jti 1회용 Nonce + 딥링크 지원 + RBAC 권한 검증)
router.get('/go/:service', authenticateToken, (req, res) => {
    if (req.user && req.user.role === 'kid') {
        return res.redirect('/study');
    }
    const service = req.params.service;
    const serviceKey = (service === 'economy' ? 'news' : service);
    let targetPath = (req.query.path || '').trim();
    // 🛡️ 오픈 리다이렉트 및 프로토콜 탈출 차단 가드
    if (targetPath) {
        if (/^\/\//.test(targetPath) || /^\/\\/.test(targetPath) || /^[a-zA-Z]+:/.test(targetPath) || targetPath.includes('\\')) {
            targetPath = '';
        }
    }

    const executeSso = (userNickname = '', allowedServices = ['all']) => {
        const jti = crypto.randomBytes(16).toString('hex');
        const ticket = jwt.sign(
            {
                username: req.user.username,
                role: req.user.role || 'family',
                nickname: userNickname || req.user.nickname || req.user.username,
                allowed_services: Array.isArray(allowedServices) ? allowedServices : [],
                tv: Number(req.user.tv || 1),
                aud: serviceKey,
                jti,
                purpose: 'sso_ticket'
            },
            JWT_SECRET,
            { expiresIn: '15s' }
        );

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');

        let baseUrl = '';
        if (service === 'news') baseUrl = 'https://news.j-jg.cc';
        else if (service === 'economy') baseUrl = 'https://news.j-jg.cc/economy';
        else if (service === 'asset') baseUrl = 'https://asset.j-jg.cc';
        else if (service === 'blood') baseUrl = 'https://blood.j-jg.cc';
        else if (service === 'album') baseUrl = 'https://album.j-jg.cc';
        else if (service === 'wiki') baseUrl = (targetPath && targetPath.startsWith('/wiki')) ? 'https://j-jg.cc' : 'https://j-jg.cc/wiki';
        else {
            const mod = getModuleById(service);
            if (mod && mod.baseUrl) baseUrl = mod.baseUrl;
        }

        if (baseUrl) {
            let destUrl = baseUrl;
            let hash = '';
            if (targetPath) {
                const hashIdx = targetPath.indexOf('#');
                let cleanPath = targetPath;
                if (hashIdx !== -1) {
                    hash = targetPath.slice(hashIdx);
                    cleanPath = targetPath.slice(0, hashIdx);
                }
                if (cleanPath && !cleanPath.startsWith('/') && !cleanPath.startsWith('?')) {
                    cleanPath = '/' + cleanPath;
                }
                destUrl = baseUrl.replace(/\/+$/, '') + cleanPath;
            }
            // 외부 도메인 오설정 시 SSO 티켓 유출 방지 (*.j-jg.cc HTTPS만 토큰 부여)
            let isTrustedTarget = false;
            try {
                const parsedDest = new URL(destUrl);
                isTrustedTarget = parsedDest.protocol === 'https:' && (parsedDest.hostname === 'j-jg.cc' || parsedDest.hostname.endsWith('.j-jg.cc'));
            } catch (_) {}
            if (!isTrustedTarget) {
                return res.redirect('/');
            }
            const sep = destUrl.includes('?') ? '&' : '?';
            return res.redirect(`${destUrl}${sep}token=${ticket}${hash}`);
        }
        res.redirect('/');
    };

    // 🛡️ 가족 계정 서비스별 접근 권한(RBAC) 검증
    if (req.user.role === 'family') {
        db.get('SELECT allowed_services, nickname FROM users WHERE username = ?', [req.user.username], (uErr, userRow) => {
            let allowed = ['album', 'news'];
            try {
                if (userRow && userRow.allowed_services) allowed = JSON.parse(userRow.allowed_services);
            } catch (e) {}

            if (!allowed.includes('all') && !allowed.includes(serviceKey)) {
                // 모듈 레지스트리 기반 접근 권한 검사 (신규 서비스 자동 연동)
                const isAllowed = isServiceAllowed({ role: req.user.role, allowed_services: userRow?.allowed_services }, serviceKey);
                if (!isAllowed) {
                    return res.redirect('/?notice=unauthorized_service');
                }
            }
            executeSso(userRow?.nickname, allowed);
        });
    } else {
        executeSso(req.user.nickname, ['all']);
    }
});

// 4-1. 과거 발송된 텔레그램 메시지 호환 리다이렉트 (해시 보존)
router.get('/asset', authenticateToken, (req, res) => res.redirect('/go/asset'));
router.get('/news', authenticateToken, (req, res) => res.redirect('/go/news'));
router.get('/weather', authenticateToken, (req, res) => res.redirect('/go/news?path=/weather'));

// 5. 사용자 날씨 지역 조회 API
router.get('/api/portal/user/weather-city', authenticateToken, async (req, res) => {
    try {
        const username = req.user ? req.user.username : 'admin';
        const defaultCity = await getDefaultWeatherCity();
        db.get("SELECT weather_city FROM users WHERE username = ?", [username], (err, row) => {
            const currentCity = (row && row.weather_city && row.weather_city.trim()) ? row.weather_city.trim() : defaultCity;
            res.json({
                success: true,
                current_city: currentCity,
                cities: CITY_LIST
            });
        });
    } catch (e) {
        res.json({ success: true, current_city: 'Seoul', cities: CITY_LIST });
    }
});

// 6. 사용자 날씨 지역 변경 저장 API (수동 도시 선택 및 현재 위치 위경도 메모리 매칭 지원 - 좌표 DB 미저장)
router.post('/api/portal/user/weather-city', authenticateToken, async (req, res) => {
    try {
        const username = req.user ? req.user.username : 'admin';
        let cityCode = 'Seoul';
        let isGps = false;

        if (req.body && req.body.lat !== undefined && req.body.lon !== undefined) {
            // 위경도는 서버 DB나 로그에 저장하지 않고 메모리에서만 가장 가까운 시·군·구 코드로 즉시 변환 후 폐기
            const nearest = findNearestCityByCoords(req.body.lat, req.body.lon);
            cityCode = nearest.cityCode;
            isGps = true;
        } else {
            const rawCity = (req.body && req.body.city) ? req.body.city : 'Seoul';
            cityCode = normalizeCityCode(rawCity);
        }

        // 1) health.db users 테이블에 일반 지역 코드만 저장
        db.run("UPDATE users SET weather_city = ? WHERE username = ?", [cityCode, username], async function(err) {
            if (err) {
                console.error('날씨 지역 변경 실패:', err);
                return res.status(500).json({ success: false, message: '지역 설정 저장에 실패했습니다.' });
            }

            // 2) briefing.db(newsDb) system_settings 테이블에도 즉시 동기화 저장 (관리자 계정일 때만 전역 동기화)
            const isAdminUser = req.user && (req.user.role === 'admin' || ADMIN_USERS.includes(req.user.username));
            if (newsDb && isAdminUser) {
                newsDb.run(
                    "INSERT INTO system_settings (key, value, updated_at) VALUES ('weather_city', ?, datetime('now', '+9 hours')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    [cityCode],
                    (dbErr) => {
                        if (dbErr) {
                            console.warn('newsDb system_settings 동기화 경고:', dbErr.message);
                        }
                    }
                );
            }

            // 3) 캐시 즉시 무효화 (하단 뉴스바 및 메인 화면 즉시 갱신)
            invalidateTickerCache();
            invalidateSummaryCache();

            const updatedWeather = await getLiveWeatherData(cityCode);
            res.json({
                success: true,
                message: '날씨 지역이 성공적으로 변경되었습니다.',
                current_city: cityCode,
                is_gps: isGps,
                weather: updatedWeather
            });
        });
    } catch (e) {
        console.error('날씨 지역 설정 오류:', e);
        res.status(500).json({ success: false, message: '서버 내부 오류' });
    }
});

// 7. 포털 메인 대시보드 - 오늘의 아이들 학습 단짝 포켓몬 미니 현황 API
router.get('/api/portal/study-buddies', authenticateToken, async (req, res) => {
    try {
        const { getProfiles, getActiveStampBoard, getSystemConfig } = require('../services/study/studyDb.service');
        const { getPokemonStateForBoard } = require('../services/study/studyPokemon.service');

        const widgetEnabled = (await getSystemConfig('portal_study_buddy_widget_enabled', '1')) !== '0';
        if (!widgetEnabled) {
            return res.json({ success: true, enabled: false, buddies: [] });
        }

        const profiles = await getProfiles();
        const buddies = [];
        for (const p of profiles.slice(0, 4)) {
            const board = await getActiveStampBoard(p.id);
            const pokeState = await getPokemonStateForBoard(p.id, board);
            if (!pokeState || pokeState.enabled === false) {
                return res.json({ success: true, enabled: false, buddies: [] });
            }
            buddies.push({
                childId: p.id,
                displayName: p.display_name,
                avatarEmoji: p.avatar_emoji || '🌟',
                steps: Number(pokeState.activeEgg?.steps ?? board.earnedCount ?? 0),
                hatched: Boolean(pokeState.activeEgg?.hatched),
                stageLabel: pokeState.activeEgg?.stageLabel || '',
                collectedCount: Number(pokeState.collectedCount || 0),
                partner: pokeState.partnerPokemon
                    ? {
                        id: pokeState.partnerPokemon.id,
                        nameKo: pokeState.partnerPokemon.nameKo,
                        animatedUrl: pokeState.partnerPokemon.animatedUrl,
                        artworkUrl: pokeState.partnerPokemon.artworkUrl
                    }
                    : null,
                collectedBuddies: (Array.isArray(pokeState.collected) ? pokeState.collected : [])
                    .slice(0, 4)
                    .map((c) => ({
                        id: c.id,
                        nameKo: c.nameKo,
                        isPartner: Boolean(c.isPartner),
                        animatedUrl: c.animatedUrl,
                        artworkUrl: c.artworkUrl
                    }))
            });
        }
        res.json({ success: true, enabled: true, buddies });
    } catch (err) {
        console.warn('포털 학습 단짝 위젯 조회 오류:', err.message);
        res.json({ success: true, enabled: false, buddies: [] });
    }
});

// 내부 서비스용 사용자 별명 맵 조회 API (X-Internal-Secret 인증)
router.get('/api/internal/user-nicknames', (req, res) => {
    const internalSecret = req.headers['x-internal-secret'];
    const isInternalValid =
        typeof INTERNAL_API_SECRET === 'string' &&
        INTERNAL_API_SECRET.length > 0 &&
        typeof internalSecret === 'string' &&
        internalSecret.length === INTERNAL_API_SECRET.length &&
        crypto.timingSafeEqual(Buffer.from(internalSecret), Buffer.from(INTERNAL_API_SECRET));

    if (!isInternalValid) {
        return res.status(401).json({ success: false, message: '내부 인증이 필요합니다.' });
    }

    db.all('SELECT username, nickname FROM users', [], (err, rows) => {
        if (err) {
            return res.status(500).json({ success: false, message: '사용자 별명 조회 실패' });
        }
        const nicknames = {};
        (rows || []).forEach((r) => {
            if (!r || !r.username) return;
            const nick = String(r.nickname || '').trim();
            if (nick) nicknames[r.username] = nick;
        });
        res.json({ success: true, nicknames });
    });
});

// 가족 한 줄 공지 / 점검 안내 배너 조회 API (로그인 사용자 전용)
router.get('/api/portal/notice', authenticateToken, (req, res) => {
    try {
        const { getActiveNotice } = require('../services/noticeConfig.service');
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        res.json({ success: true, notice: getActiveNotice() });
    } catch (e) {
        res.json({ success: true, notice: null });
    }
});

module.exports = router;
