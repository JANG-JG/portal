/**
 * 🧮 JG 통합 검색 - 분야 혼합 스트림 정렬·랭킹 유틸 (search-blended-ranker.js)
 * - search-blended-view.js에서 분리된 URL 정규화, 텍스트 매칭 점수, 다양성 가중 라운드로빈 랭커
 */
(function (global) {
    'use strict';

    function canonicalizeUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (trimmed.startsWith('/')) return trimmed;
        try {
            const u = new URL(trimmed);
            const host = u.hostname.replace(/^(www|m)\./i, '').toLowerCase();
            const path = u.pathname.replace(/\/+$/, '') || '/';
            return `${host}${path}${u.search || ''}`;
        } catch (_) {
            return trimmed.toLowerCase();
        }
    }

    function normText(s) {
        return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    }

    function extractHost(url) {
        if (!url || typeof url !== 'string' || url.startsWith('/')) return 'internal';
        try {
            return new URL(url).hostname.replace(/^(www|m|mobile)\./i, '').toLowerCase();
        } catch (_) {
            return 'other';
        }
    }

    function parseDateMs(rawDate) {
        if (!rawDate) return 0;
        const s = String(rawDate).trim().replace(/\./g, '-').replace(/\/+/g, '-');
        const m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
        if (m) {
            const hh = m[4] ? m[4].padStart(2, '0') : '00';
            const mm = m[5] ? m[5].padStart(2, '0') : '00';
            const ms = Date.parse(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T${hh}:${mm}:00+09:00`);
            return Number.isFinite(ms) ? ms : 0;
        }
        const ms = Date.parse(s);
        return Number.isFinite(ms) ? ms : 0;
    }

    function computeFallbackScore(item, query, idx) {
        const nq = normText(query);
        const cq = nq.replace(/\s+/g, '');
        const nt = normText(item.title);
        const ct = nt.replace(/\s+/g, '');
        const nd = normText(item.desc);
        const tokens = nq ? Array.from(new Set(nq.split(' ').filter((t) => t.length >= 1))).slice(0, 8) : [];
        let s = 32 / (8 + idx + 1);
        if (cq.length >= 2) {
            if (ct === cq) s += 38;
            else if (nt.includes(nq) || ct.includes(cq)) s += 24;
            if (nd.includes(nq)) s += 9;
        }
        if (tokens.length > 0) {
            let th = 0;
            let dh = 0;
            tokens.forEach((t) => {
                if (nt.includes(t)) th += 1;
                if (nd.includes(t)) dh += 1;
            });
            s += (th / tokens.length) * 26 + (dh / tokens.length) * 10;
        }
        return s;
    }

    function isStrongPersonalMatch(item, query) {
        const nq = normText(query);
        const cq = nq.replace(/\s+/g, '');
        const nt = normText(item.title);
        const ct = nt.replace(/\s+/g, '');
        if (!cq || !ct) return false;
        if (nt.includes(nq) || ct.includes(cq)) return true;
        const tokens = nq.split(' ').filter((t) => t.length >= 2);
        if (tokens.length === 0) return false;
        const hits = tokens.filter((t) => nt.includes(t)).length;
        return hits / tokens.length >= 0.7;
    }

    function rankBlendedStream(pools, query, sortMode = 'relevance', maxItems = 18) {
        const seen = new Set();
        const stream = [];
        const hostCount = new Map();

        const pushUnique = (item, ignoreHostCap = false) => {
            if (!item || !item.title || stream.length >= maxItems) return false;
            const key = canonicalizeUrl(item.url) || `${item.group}:${item.title}`;
            if (seen.has(key)) return false;
            const host = extractHost(item.url);
            if (!ignoreHostCap && host !== 'internal' && (hostCount.get(host) || 0) >= 2) return false;
            seen.add(key);
            stream.push(item);
            if (host !== 'internal') hostCount.set(host, (hostCount.get(host) || 0) + 1);
            return true;
        };

        // 0순위: 검색어와 일치하는 공식 사이트 최상단 고정 (정확도순일 때)
        if (sortMode !== 'date') {
            const officialItem = pools.webPool.find((it) => it && it.isOfficial)
                || pools.googlePool.find((it) => it && it.isOfficial);
            if (officialItem) pushUnique(officialItem, true);

            // 1순위: 내 보관함·내 기록 중 제목 일치 등 강한 관련도 항목만 최대 2건 상단 우선 고정
            const strongPersonal = [...pools.savedPool, ...pools.internalPool]
                .filter((it) => isStrongPersonalMatch(it, query))
                .slice(0, 2);
            strongPersonal.forEach((it) => pushUnique(it, true));
        }

        // 나머지 모든 후보를 통합 점수순(또는 최신순)으로 경쟁
        const allCandidates = [];
        const addPool = (arr, baseBoost = 0) => {
            (arr || []).forEach((it, idx) => {
                if (!it || !it.title) return;
                const baseScore = typeof it.relevanceScore === 'number'
                    ? it.relevanceScore
                    : computeFallbackScore(it, query, idx);
                allCandidates.push({
                    item: it,
                    score: baseScore + baseBoost,
                    dateMs: parseDateMs(it.date)
                });
            });
        };

        addPool(pools.webPool, 2);
        addPool(pools.encycPool, 3);
        addPool(pools.blogPool, 0);
        addPool(pools.newsPool, 0);
        addPool(pools.googlePool, 1);
        addPool(pools.savedPool, 4);
        addPool(pools.internalPool, -2);

        if (sortMode === 'date') {
            allCandidates.sort((a, b) => (b.dateMs - a.dateMs) || (b.score - a.score));
        } else {
            allCandidates.sort((a, b) => (b.score - a.score) || (b.dateMs - a.dateMs));
        }

        // 동일 호스트 연속 배치 방지 + 호스트당 최대 2건
        const deferred = [];
        for (const cand of allCandidates) {
            if (stream.length >= maxItems) break;
            const host = extractHost(cand.item.url);
            const prevHost = stream.length > 0 ? extractHost(stream[stream.length - 1].url) : '';
            if (host !== 'internal' && prevHost === host) {
                deferred.push(cand);
                continue;
            }
            pushUnique(cand.item);
        }
        for (const cand of deferred) {
            if (stream.length >= maxItems) break;
            pushUnique(cand.item);
        }

        return stream;
    }

    global.JGSearchBlendedRanker = {
        canonicalizeUrl,
        normText,
        extractHost,
        parseDateMs,
        computeFallbackScore,
        isStrongPersonalMatch,
        rankBlendedStream
    };
})(window);
