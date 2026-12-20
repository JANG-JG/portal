/**
 * 📸 가족 사진첩(album.db) GPS·날짜 자동 회고 연동 서비스 (outingAlbumSync.service.js)
 * - album.db를 읽기 전용으로 조회하여 outing_places 좌표(반경 500m) 또는 장소명과 매칭
 * - 날짜별로 묶어 방문 기록(outing_visits)에 사진 ID 배열(album_photo_ids_json) 연결
 */
const { albumDb } = require('../db');
const { dbAll, dbGet, dbRun, writeOutingLog } = require('./outingDb.service');

const MATCH_RADIUS_METERS = 500;
const VISIT_MATCH_RADIUS_METERS = 1500;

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
                    url: `https://album.j-jg.cc/?photo_id=${pid}`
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

function queryPhotosByDatesAndIds(dates = [], ids = []) {
    return new Promise((resolve) => {
        if (!albumDb) return resolve([]);
        const cleanDates = Array.from(new Set(
            (dates || []).map((d) => String(d || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        )).slice(0, 80);
        const cleanIds = Array.from(new Set(
            (ids || []).map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0)
        )).slice(0, 100);

        const whereParts = [];
        const params = [];
        if (cleanDates.length > 0) {
            whereParts.push(`substr(COALESCE(taken_at, created_at), 1, 10) IN (${cleanDates.map(() => '?').join(',')})`);
            params.push(...cleanDates);
        }
        if (cleanIds.length > 0) {
            whereParts.push(`id IN (${cleanIds.map(() => '?').join(',')})`);
            params.push(...cleanIds);
        }
        if (whereParts.length === 0) return resolve([]);

        const sql = `
            SELECT id, thumbnail_filename, caption, location, latitude, longitude,
                   COALESCE(taken_at, created_at) AS shot_at
            FROM photos
            WHERE ${whereParts.join(' OR ')}
            ORDER BY COALESCE(taken_at, created_at) DESC, id DESC
            LIMIT 300
        `;
        albumDb.all(sql, params, (err, rows) => {
            if (err || !Array.isArray(rows)) return resolve([]);
            resolve(rows);
        });
    });
}

function toMatchedPhotoItem(photo, matchReason, distanceM = null) {
    const pid = Number(photo.id);
    const thumbFile = String(photo.thumbnail_filename || '').trim();
    return {
        id: pid,
        thumbnail_url: thumbFile ? `/album-uploads/thumbnails/${encodeURIComponent(thumbFile)}` : '',
        caption: String(photo.caption || '').slice(0, 60),
        location: String(photo.location || '').slice(0, 40),
        taken_date: String(photo.shot_at || '').slice(0, 10),
        match_reason: matchReason,
        distance_m: Number.isFinite(distanceM) ? Math.round(distanceM) : null,
        album_url: `https://album.j-jg.cc/?photo_id=${pid}`
    };
}

function matchPhotosForVisit(place, visitedDate, linkedIds, photosById, photosByDate, maxCount = 8) {
    const matched = [];
    const seen = new Set();

    // 1. 명시적으로 연결된 사진 우선
    for (const pid of linkedIds) {
        const photo = photosById.get(pid);
        if (!photo || seen.has(pid)) continue;
        seen.add(pid);
        matched.push(toMatchedPhotoItem(photo, 'linked', null));
    }

    // 2. 당일 촬영 사진: GPS 1.5km 이내 우선 → 미포함/폴백
    const sameDayPhotos = photosByDate.get(visitedDate) || [];
    const placeHasGps = place && Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lng));
    const pLat = placeHasGps ? Number(place.lat) : null;
    const pLng = placeHasGps ? Number(place.lng) : null;

    const gpsHits = [];
    const noGpsHits = [];
    const allDateFallback = [];

    for (const photo of sameDayPhotos) {
        const pid = Number(photo.id);
        if (seen.has(pid)) continue;
        const hasGps = photo.latitude !== null && photo.latitude !== undefined
            && photo.longitude !== null && photo.longitude !== undefined
            && Number.isFinite(Number(photo.latitude)) && Number.isFinite(Number(photo.longitude));

        if (placeHasGps && hasGps) {
            const dist = haversineMeters(pLat, pLng, Number(photo.latitude), Number(photo.longitude));
            if (dist <= VISIT_MATCH_RADIUS_METERS) {
                gpsHits.push({ photo, dist });
            } else {
                allDateFallback.push({ photo, dist });
            }
        } else {
            noGpsHits.push(photo);
            allDateFallback.push({ photo, dist: null });
        }
    }

    gpsHits.sort((a, b) => a.dist - b.dist);
    for (const hit of gpsHits) {
        const pid = Number(hit.photo.id);
        if (seen.has(pid)) continue;
        seen.add(pid);
        matched.push(toMatchedPhotoItem(hit.photo, 'gps', hit.dist));
    }

    for (const photo of noGpsHits) {
        const pid = Number(photo.id);
        if (seen.has(pid)) continue;
        seen.add(pid);
        matched.push(toMatchedPhotoItem(photo, 'date', null));
    }

    if (gpsHits.length === 0 && noGpsHits.length === 0) {
        for (const fb of allDateFallback) {
            const pid = Number(fb.photo.id);
            if (seen.has(pid)) continue;
            seen.add(pid);
            matched.push(toMatchedPhotoItem(fb.photo, 'date', fb.dist));
        }
    }

    return {
        matched_photos: matched.slice(0, maxCount),
        matched_photo_total: matched.length
    };
}

function indexPhotos(photos) {
    const photosById = new Map();
    const photosByDate = new Map();
    for (const p of photos) {
        const pid = Number(p.id);
        if (!Number.isFinite(pid)) continue;
        photosById.set(pid, p);
        const dateStr = String(p.shot_at || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            if (!photosByDate.has(dateStr)) photosByDate.set(dateStr, []);
            photosByDate.get(dateStr).push(p);
        }
    }
    return { photosById, photosByDate };
}

/**
 * 방문 기록 목록에 가족 사진첩 썸네일 자동 매칭 결과 부착
 */
async function attachMatchedPhotosToVisits(place, visits, { maxPerVisit = 8 } = {}) {
    if (!Array.isArray(visits) || visits.length === 0) return [];
    const dates = [];
    const ids = [];
    const normalizedVisits = visits.map((v) => {
        const linkedIds = Array.isArray(v.album_photo_ids)
            ? v.album_photo_ids.map(Number).filter((n) => Number.isFinite(n) && n > 0)
            : parseJsonArray(v.album_photo_ids_json).map(Number).filter((n) => Number.isFinite(n) && n > 0);
        if (v.visited_date) dates.push(String(v.visited_date).slice(0, 10));
        ids.push(...linkedIds);
        return { ...v, album_photo_ids: linkedIds };
    });

    const photos = await queryPhotosByDatesAndIds(dates, ids);
    const { photosById, photosByDate } = indexPhotos(photos);

    return normalizedVisits.map((v) => {
        const { matched_photos, matched_photo_total } = matchPhotosForVisit(
            place,
            String(v.visited_date || '').slice(0, 10),
            v.album_photo_ids,
            photosById,
            photosByDate,
            maxPerVisit
        );
        return { ...v, matched_photos, matched_photo_total };
    });
}

/**
 * 나들이 장소 카드 목록에 대표 매칭 썸네일(최대 3장) 일괄 부착
 */
async function attachPreviewPhotosToPlaces(places, visitsByPlaceMap, { maxPerPlace = 3 } = {}) {
    if (!Array.isArray(places) || places.length === 0) return [];
    const dates = [];
    const ids = [];
    for (const p of places) {
        const pVisits = visitsByPlaceMap.get(p.id) || [];
        for (const v of pVisits) {
            if (v.visited_date) dates.push(String(v.visited_date).slice(0, 10));
            const linkedIds = parseJsonArray(v.album_photo_ids_json).map(Number).filter((n) => Number.isFinite(n) && n > 0);
            ids.push(...linkedIds);
        }
    }
    if (dates.length === 0 && ids.length === 0) {
        return places.map((p) => ({ ...p, preview_photos: [], matched_photo_count: 0 }));
    }

    const photos = await queryPhotosByDatesAndIds(dates.slice(0, 60), ids.slice(0, 100));
    const { photosById, photosByDate } = indexPhotos(photos);

    return places.map((p) => {
        const pVisits = visitsByPlaceMap.get(p.id) || [];
        if (pVisits.length === 0) {
            return { ...p, preview_photos: [], matched_photo_count: 0 };
        }
        const collected = [];
        const seen = new Set();
        for (const v of pVisits) {
            const linkedIds = parseJsonArray(v.album_photo_ids_json).map(Number).filter((n) => Number.isFinite(n) && n > 0);
            const { matched_photos } = matchPhotosForVisit(
                p,
                String(v.visited_date || '').slice(0, 10),
                linkedIds,
                photosById,
                photosByDate,
                maxPerPlace + 2
            );
            for (const mp of matched_photos) {
                if (seen.has(mp.id)) continue;
                seen.add(mp.id);
                collected.push(mp);
            }
        }
        return {
            ...p,
            preview_photos: collected.slice(0, maxPerPlace),
            matched_photo_count: collected.length
        };
    });
}

module.exports = {
    previewAlbumSync,
    applyAlbumSync,
    attachMatchedPhotosToVisits,
    attachPreviewPhotosToPlaces,
    matchPhotosForVisit,
    indexPhotos
};
