/**
 * 스마트 지식 카드 미디어(이미지) 및 신뢰 사이트 연결(공식 사이트·위키·지식백과) 추출 유틸
 */
const { promoteOfficialSite } = require('./officialSiteRanker.service');

function isSafeHttpUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function extractDisplayDomain(rawUrl) {
    if (!isSafeHttpUrl(rawUrl)) return '';
    try {
        const u = new URL(rawUrl.trim());
        return u.hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
        return '';
    }
}

function collectCardImages(external, maxRelated = 4) {
    const seen = new Set();
    const list = [];
    const pushImg = (thumb, full, alt = '', link = '') => {
        const t = isSafeHttpUrl(thumb) ? thumb.trim() : '';
        const f = isSafeHttpUrl(full) ? full.trim() : t;
        const key = (t || f).split('?')[0];
        if (!t || !key || seen.has(key)) return;
        seen.add(key);
        list.push({
            thumb: t,
            full: f,
            alt: String(alt || '').trim().slice(0, 60),
            link: isSafeHttpUrl(link) ? link.trim() : ''
        });
    };

    if (external?.wikipedia?.thumbnail) {
        pushImg(external.wikipedia.thumbnail, external.wikipedia.thumbnail, external.wikipedia.title, external.wikipedia.url);
    }
    (external?.naver?.encyc || []).forEach((e) => {
        if (e?.thumbnail) pushImg(e.thumbnail, e.thumbnail, e.title, e.link);
    });
    (external?.images?.items || []).forEach((img) => {
        if (img?.thumbnail || img?.imageUrl) {
            pushImg(img.thumbnail || img.imageUrl, img.imageUrl || img.thumbnail, img.title, img.docUrl);
        }
    });
    [...(external?.naver?.web || []), ...(external?.naver?.blog || [])].forEach((doc) => {
        if (doc?.thumbnail) pushImg(doc.thumbnail, doc.thumbnail, doc.title, doc.link);
    });

    const primary = list[0]?.thumb || null;
    const related = list.slice(1, 1 + maxRelated);
    return { thumbnail: primary, images: related };
}

function findOfficialCandidate(rawQuery, external) {
    const webItems = Array.isArray(external?.naver?.web) ? external.naver.web : [];
    const googleItems = Array.isArray(external?.google?.items) ? external.google.items : [];

    const existing = webItems.find((it) => it && it.isOfficial && isSafeHttpUrl(it.link))
        || googleItems.find((it) => it && it.isOfficial && isSafeHttpUrl(it.link));
    if (existing) return existing;

    if (!rawQuery) return null;
    const combined = [...webItems, ...googleItems].filter((it) => it && isSafeHttpUrl(it.link));
    if (combined.length === 0) return null;
    const promoted = promoteOfficialSite(rawQuery, combined, {});
    return promoted.find((it) => it && it.isOfficial && isSafeHttpUrl(it.link)) || null;
}

/**
 * 스마트 카드에 연결할 신뢰 사이트 목록 추출 (최대 3개)
 * - 1순위: 공식 사이트 (officialSiteRanker 검증 통과 항목)
 * - 2순위: 위키백과 문서
 * - 3순위: 네이버 지식백과 문서
 */
function collectCardLinks(rawQuery, external) {
    if (!external || typeof external !== 'object') return [];
    const links = [];
    const seenUrls = new Set();

    const pushLink = (kind, label, url, title = '') => {
        if (!isSafeHttpUrl(url)) return;
        const cleanUrl = url.trim();
        const normKey = cleanUrl.replace(/\/+$/, '').toLowerCase();
        if (seenUrls.has(normKey)) return;
        seenUrls.add(normKey);
        links.push({
            kind,
            label: String(label || '').trim().slice(0, 24),
            url: cleanUrl,
            domain: extractDisplayDomain(cleanUrl).slice(0, 60),
            title: String(title || '').trim().slice(0, 60)
        });
    };

    const official = findOfficialCandidate(rawQuery, external);
    if (official) {
        pushLink('official', '공식 사이트', official.link, official.title || official.siteName || '');
    }

    if (external.wikipedia?.url) {
        pushLink('wiki', '위키백과', external.wikipedia.url, external.wikipedia.title || '');
    }

    const encycFirst = Array.isArray(external.naver?.encyc)
        ? external.naver.encyc.find((e) => e && isSafeHttpUrl(e.link))
        : null;
    if (encycFirst) {
        pushLink('encyc', '지식백과', encycFirst.link, encycFirst.title || '');
    }

    return links.slice(0, 3);
}

module.exports = {
    isSafeHttpUrl,
    extractDisplayDomain,
    collectCardImages,
    collectCardLinks
};
