/**
 * 🤖 JG 통합 검색 - 웹봇 HTML/XML/robots.txt 파서 유틸 (webBotParser.util.js)
 * - webBotFetcher.service.js에서 분리된 순수 파싱·디코딩·URL 변환 헬퍼
 */

const eucKrDecoder = new TextDecoder('euc-kr', { fatal: false });

/**
 * 네이버 블로그 등 데스크톱 iframe URL을 모바일 본문 URL로 변환
 */
function rewriteKoreanFetchUrl(rawUrl) {
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (host === 'blog.naver.com') {
            const blogId = u.searchParams.get('blogId');
            const logNo = u.searchParams.get('logNo');
            if (blogId && logNo) {
                return `https://m.blog.naver.com/${encodeURIComponent(blogId)}/${encodeURIComponent(logNo)}`;
            }
            const segs = u.pathname.split('/').filter(Boolean);
            if (segs.length >= 2 && /^[a-zA-Z0-9_-]+$/.test(segs[0]) && /^\d+$/.test(segs[1])) {
                return `https://m.blog.naver.com/${segs[0]}/${segs[1]}`;
            }
        }
    } catch (_) {}
    return rawUrl;
}

function parseRobotsTxt(text) {
    const lines = String(text || '').split(/\r?\n/);
    const rules = [];
    let applicable = false;

    for (const rawLine of lines) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        const idx = line.indexOf(':');
        if (idx < 0) continue;
        const field = line.slice(0, idx).trim().toLowerCase();
        const val = line.slice(idx + 1).trim();

        if (field === 'user-agent') {
            const ua = val.toLowerCase();
            applicable = ua === '*' || ua.includes('jg-portal-bot');
        } else if (applicable && (field === 'disallow' || field === 'allow')) {
            if (val) rules.push({ allow: field === 'allow', prefix: val });
        }
    }
    return rules;
}

function decodeHtmlBuffer(buffer, contentTypeHeader = '') {
    const ct = String(contentTypeHeader || '').toLowerCase();
    const headAscii = buffer.subarray(0, 2048).toString('latin1').toLowerCase();
    const isEucKr =
        /euc-kr|cp949|ks_c_5601/i.test(ct) ||
        /charset\s*=\s*["']?\s*(euc-kr|cp949|ks_c_5601)/i.test(headAscii);
    return isEucKr ? eucKrDecoder.decode(buffer) : buffer.toString('utf8');
}

function decodeHtmlEntities(str) {
    if (!str) return '';
    return String(str)
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
        .replace(/&quot;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&#(\d+);/g, (_, n) => {
            const code = parseInt(n, 10);
            return code > 31 && code < 0x10ffff ? String.fromCodePoint(code) : '';
        });
}

function extractMetaContent(html, keys) {
    for (const key of keys) {
        const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']+)["']`, 'i');
        const m1 = html.match(re1);
        if (m1 && m1[1]) return decodeHtmlEntities(m1[1]).trim();

        const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${esc}["']`, 'i');
        const m2 = html.match(re2);
        if (m2 && m2[1]) return decodeHtmlEntities(m2[1]).trim();
    }
    return '';
}

function resolveSafeImageUrl(rawImg, baseUrl) {
    if (!rawImg) return null;
    try {
        const resolved = new URL(rawImg.trim(), baseUrl);
        if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
        if (/(1x1|pixel|spacer|blank\.gif|logo_default)/i.test(resolved.pathname)) return null;
        return resolved.toString();
    } catch (_) {
        return null;
    }
}

function extractPageImages(html, baseUrl, ogImage = null, maxImages = 6) {
    const out = [];
    const seen = new Set();
    const pushUrl = (raw) => {
        if (out.length >= maxImages) return;
        const safe = resolveSafeImageUrl(raw, baseUrl);
        if (!safe || seen.has(safe)) return;
        if (/(favicon|icon|logo|badge|sprite|emoji|avatar|profile_default|btn_|button|arrow|spinner|loading|\.svg(?:\?|$))/i.test(safe)) {
            return;
        }
        seen.add(safe);
        out.push(safe);
    };

    if (ogImage) pushUrl(ogImage);

    const metaMatches = String(html || '').matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image|twitter:image:src)["'][^>]+content=["']([^"']+)["']/gi);
    for (const m of metaMatches) {
        if (out.length >= maxImages) break;
        pushUrl(decodeHtmlEntities(m[1]));
    }

    const imgMatches = String(html || '').matchAll(/<img\b[^>]*\b(?:data-lazy-src|data-src|src)=["']([^"']+)["'][^>]*>/gi);
    for (const m of imgMatches) {
        if (out.length >= maxImages) break;
        const tag = m[0];
        if (/\b(?:width|height)=["']?(?:[1-9]|[1-3]\d)["']?\b/i.test(tag)) continue;
        pushUrl(decodeHtmlEntities(m[1]));
    }
    return out;
}

function extractReadableBody(html, maxChars = 4000) {
    const cleaned = String(html || '')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|svg|iframe|nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<(br|p|div|li|h[1-6]|tr|article|section)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
    return decodeHtmlEntities(cleaned)
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim()
        .slice(0, maxChars);
}

module.exports = {
    rewriteKoreanFetchUrl,
    parseRobotsTxt,
    decodeHtmlBuffer,
    decodeHtmlEntities,
    extractMetaContent,
    resolveSafeImageUrl,
    extractPageImages,
    extractReadableBody
};
