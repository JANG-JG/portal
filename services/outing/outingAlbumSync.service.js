/**
 * 📸 가족 사진첩(album.db) GPS·날짜 자동 회고 연동 서비스 (outingAlbumSync.service.js)
 * - album.db를 읽기 전용으로 조회하여 outing_places 좌표(반경 500m) 또는 장소명과 매칭
 * - 날짜별로 묶어 방문 기록(outing_visits)에 사진 ID 배열(album_photo_ids_json) 연결
 */
const { albumDb } = require('../db');
const { dbAll, dbGet, dbRun, writeOutingLog } = require('./outingDb.service');

const MATCH_RADIUS_METERS = 500;

function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function queryAlbumPhotos(limit = 400) {
    return new Promise((resolve) => {
        if (!albumDb) return resolve([]);
        const sql = `
            SELECT id, caption, location, latitude, longitude,
                   COALESCE(taken_at, created_at) AS shot_at
            FROM photos
            WHERE (latitude IS NOT NULL AND longitude IS NOT NULL)
               OR (location IS NOT NULL AND TRIM(location) != '')
            ORDER BY COALESCE(taken_at, created_at) DESC
            LIMIT ?
        `;
        albumDb.all(sql, [limit], (err, rows) => {
            if (err || !Array.isArray(rows)) return resolve([]);
            resolve(rows);
        });
    });
}

function parseJsonArray(str) {
    try {
        const arr = JSON.parse(str || '[]');
        return Array.isArray(arr) ? arr : [];
    } catch (_) {
        return [];
    }
}

/**
 * 가족 사진첩과 나들이 장소를 GPS(500m) 또는 장소명 일치 기준으로 매칭 미리보기
 */
async function previewAlbumSync() {
    const [places, photos, existingVisits] = await Promise.all([
        dbAll('SELECT id, name, category, status, region, lat, lng FROM outing_places ORDER BY id DESC'),
        queryAlbumPhotos(400),
        dbAll('SELECT id, place_id, visited_date, album_photo_ids_json FROM outing_visits')
    ]);

    if (places.length === 0 || photos.length === 0) {
        return {
            albumAvailable: Boolean(albumDb),
            totalPhotosChecked: photos.length,
            matches: []
        };
    }

    const visitMap = new Map();
    for (const v of existingVisits) {
        visitMap.set(`${v.place_id}:${v.visited_date}`, {
            visitId: v.id,
            photoIds: parseJsonArray(v.album_photo_ids_json).map(Number).filter(Number.isFinite)
        });
    }

    // (place_id:YYYY-MM-DD) 기준으로 사진 그룹핑
    const grouped = new Map();

    for (const photo of photos) {
        const dateStr = String(photo.shot_at || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

        const hasGps = Number.isFinite(Number(photo.latitude)) && Number.isFinite(Number(photo.longitude));
        const pLat = hasGps ? Number(photo.latitude) : null;
        const pLng = hasGps ? Number(photo.longitude) : null;
        const locLower = String(photo.location || '').trim().toLowerCase();

        let bestPlace = null;
        let bestDist = Infinity;
        let matchType = '';

        for (const place of places) {
            if (hasGps && Number.isFinite(place.lat) && Number.isFinite(place.lng)) {
                const dist = haversineMeters(pLat, pLng, place.lat, place.lng);
                if (dist <= MATCH_RADIUS_METERS && dist < bestDist) {
                    bestDist = dist;
                    bestPlace = place;
                    matchType = 'gps';
                }
            } else if (!bestPlace && locLower && place.name && place.name.length >= 2) {
                const nameLower = place.name.toLowerCase();
                if (locLower.includes(nameLower) || nameLower.includes(locLower)) {
                    bestPlace = place;
                    matchType = 'location_name';
                }
            }
        }

        if (!bestPlace) continue;

        const key = `${bestPlace.id}:${dateStr}`;
        if (!grouped.has(key)) {
            const existing = visitMap.get(key);
            grouped.set(key, {
                place_id: bestPlace.id,
                place_name: bestPlace.name,
                category: bestPlace.category,
                status: bestPlace.status,
                region: bestPlace.region || '',
                visited_date: dateStr,
                match_type: matchType,
                distance_m: Number.isFinite(bestDist) ? Math.round(bestDist) : null,
                photo_ids: [],
                sample_photos: [],
                existing_photo_ids: existing ? existing.photoIds : [],
                existing_visit_id: existing ? existing.visitId : null
            });
        }

        const bucket = grouped.get(key);
        const pid = Number(photo.id);
        if (!bucket.photo_ids.includes(pid)) {
            bucket.photo_ids.push(pid);
            if (bucket.sample_photos.length < 4) {
                bucket.sample_photos.push({
                    id: pid,
                    caption: String(photo.caption || '').slice(0, 60),
                    location: String(photo.location || '').slice(0, 40),
                    taken_at: dateStr,
                    url: `https://album.j-jg.cc/#photo-${pid}`
                });
            }
        }
    }

    const matches = Array.from(grouped.values())
        .map((m) => {
            const newCount = m.photo_ids.filter((id) => !m.existing_photo_ids.includes(id)).length;
            return {
                place_id: m.place_id,
                place_name: m.place_name,
                category: m.category,
                status: m.status,
                region: m.region,
                visited_date: m.visited_date,
                match_type: m.match_type,
                distance_m: m.distance_m,
                photo_count: m.photo_ids.length,
                new_photo_count: newCount,
                already_linked: newCount === 0,
                photo_ids: m.photo_ids.slice(0, 30),
                sample_photos: m.sample_photos
            };
        })
        .sort((a, b) => b.visited_date.localeCompare(a.visited_date))
        .slice(0, 30);

    return {
        albumAvailable: Boolean(albumDb),
        totalPhotosChecked: photos.length,
        matches
    };
}

/**
 * 선택된 사진첩 매칭 항목을 outing_visits에 연결 (기존 방문 기록 병합 또는 신규 생성)
 */
async function applyAlbumSync(items, username) {
    if (!Array.isArray(items) || items.length === 0) {
        return { linkedCount: 0, createdVisits: 0, updatedVisits: 0 };
    }

    let createdVisits = 0;
    let updatedVisits = 0;
    let linkedCount = 0;

    for (const raw of items.slice(0, 30)) {
        const placeId = parseInt(raw.place_id, 10);
        const visitedDate = String(raw.visited_date || '').trim();
        const photoIds = Array.isArray(raw.photo_ids)
            ? raw.photo_ids.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0).slice(0, 30)
            : [];

        if (!placeId || !/^\d{4}-\d{2}-\d{2}$/.test(visitedDate) || photoIds.length === 0) continue;

        const place = await dbGet('SELECT id, status FROM outing_places WHERE id = ?', [placeId]);
        if (!place) continue;

        const existingVisit = await dbGet(
            'SELECT id, album_photo_ids_json FROM outing_visits WHERE place_id = ? AND visited_date = ? ORDER BY id ASC LIMIT 1',
            [placeId, visitedDate]
        );

        if (existingVisit) {
            const prevIds = parseJsonArray(existingVisit.album_photo_ids_json).map(Number).filter(Number.isFinite);
            const merged = Array.from(new Set([...prevIds, ...photoIds])).slice(0, 40);
            await dbRun(
                'UPDATE outing_visits SET album_photo_ids_json = ? WHERE id = ?',
                [JSON.stringify(merged), existingVisit.id]
            );
            updatedVisits += 1;
        } else {
            await dbRun(
                `INSERT INTO outing_visits
                 (place_id, visited_date, rating, revisit_badge, comment, expense_amount, expense_memo, album_photo_ids_json, created_by)
                 VALUES (?, ?, 5, 0, ?, 0, '', ?, ?)`,
                [placeId, visitedDate, '📸 가족 사진첩 GPS 자동 회고로 연결된 추억이에요.', JSON.stringify(photoIds), username]
            );
            if (place.status === 'wishlist') {
                await dbRun(
                    `UPDATE outing_places SET status = 'visited', updated_at = datetime('now', 'localtime') WHERE id = ?`,
                    [placeId]
                );
            }
            createdVisits += 1;
        }
        linkedCount += photoIds.length;
    }

    if (createdVisits > 0 || updatedVisits > 0) {
        writeOutingLog(
            'album_sync',
            'ok',
            username,
            `신규 ${createdVisits}건 / 병합 ${updatedVisits}건 (사진 ${linkedCount}장)`
        );
    }

    return { linkedCount, createdVisits, updatedVisits };
}

module.exports = {
    previewAlbumSync,
    applyAlbumSync
};
