/**
 * 📈 JG 통합 검색 - 개별 주식·ETF·암호화폐 실시간 시세 + 내 자산 연동 스마트 카드
 * - 국내·미국 주요 종목 + 네이버 증권 자동완성 폴백 + 업비트 암호화폐 공개 API
 * - 관리자(asset 권한) 한정으로 asset.db 보유 수량·평가손익 자동 병합
 */

const axios = require('axios');
const { assetDb } = require('../db');
const { ADMIN_USERS } = require('../../config/constants');
const {
    fetchSingleQuote,
    getExchangeRate,
    KOREAN_STOCK_MAP,
    KNOWN_TICKER_MAP
} = require('../market.service');

const EXTRA_STOCK_MAP = {
    'lg에너지솔루션': '373220.KS',
    '삼성바이오로직스': '207940.KS',
    '기아': '000270.KS',
    '셀트리온': '068270.KS',
    '포스코홀딩스': '005490.KS',
    'posco홀딩스': '005490.KS',
    'kb금융': '105560.KS',
    '신한지주': '055550.KS',
    '삼성sdi': '006400.KS',
    'lg전자': '066570.KS',
    '한화에어로스페이스': '012450.KS',
    '두산에너빌리티': '034020.KS',
    '하이브': '352820.KS',
    '네이버': '035420.KS',
    '삼성전자우': '005935.KS',
    '에코프로': '086520.KQ',
    '에코프로비엠': '247540.KQ',
    '알테오젠': '196170.KQ',
    '넷플릭스': 'NFLX',
    '브로드컴': 'AVGO',
    'tsmc': 'TSM',
    '쿠팡': 'CPNG',
    '코스트코': 'COST',
    '일라이릴리': 'LLY',
    '버크셔해서웨이': 'BRK-B',
    '유나이티드헬스': 'UNH',
    '월마트': 'WMT',
    '나이키': 'NKE',
    '디즈니': 'DIS',
    '보잉': 'BA',
    '오라클': 'ORCL',
    '퀄컴': 'QCOM',
    '마이크론': 'MU',
    '아이온큐': 'IONQ',
    '아이온큐주가': 'IONQ'
};

const CRYPTO_MAP = {
    '비트코인': { market: 'KRW-BTC', symbol: 'BTC', name: '비트코인' },
    'btc': { market: 'KRW-BTC', symbol: 'BTC', name: '비트코인' },
    '이더리움': { market: 'KRW-ETH', symbol: 'ETH', name: '이더리움' },
    'eth': { market: 'KRW-ETH', symbol: 'ETH', name: '이더리움' },
    '리플': { market: 'KRW-XRP', symbol: 'XRP', name: '리플' },
    'xrp': { market: 'KRW-XRP', symbol: 'XRP', name: '리플' },
    '솔라나': { market: 'KRW-SOL', symbol: 'SOL', name: '솔라나' },
    'sol': { market: 'KRW-SOL', symbol: 'SOL', name: '솔라나' },
    '도지코인': { market: 'KRW-DOGE', symbol: 'DOGE', name: '도지코인' },
    '도지': { market: 'KRW-DOGE', symbol: 'DOGE', name: '도지코인' },
    'doge': { market: 'KRW-DOGE', symbol: 'DOGE', name: '도지코인' },
    '에이다': { market: 'KRW-ADA', symbol: 'ADA', name: '에이다' },
    'ada': { market: 'KRW-ADA', symbol: 'ADA', name: '에이다' },
    '테더': { market: 'KRW-USDT', symbol: 'USDT', name: '테더' },
    'usdt': { market: 'KRW-USDT', symbol: 'USDT', name: '테더' },
    '아발란체': { market: 'KRW-AVAX', symbol: 'AVAX', name: '아발란체' },
    '체인링크': { market: 'KRW-LINK', symbol: 'LINK', name: '체인링크' },
    '수이': { market: 'KRW-SUI', symbol: 'SUI', name: '수이' }
};

const cryptoCache = new Map();
const CRYPTO_CACHE_TTL_MS = 60 * 1000;
const stockSearchCache = new Map();
const STOCK_SEARCH_TTL_MS = 10 * 60 * 1000;

const STOCK_INTENT_RE = /(주가|주식|시세|종목|etf|배당|차트)/i;
const INDEX_ONLY_RE = /^(코스피|코스닥|나스닥|에스앤피|s&p\s*500?|다우존스|증시|주식|주가|시세|국내\s*증시|미국\s*증시)(\s*(지수|증시|시세|현황|주가))?$/i;

function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin' || ADMIN_USERS.includes(user.username);
}

function cleanStockKeyword(rawQuery) {
    return String(rawQuery || '')
        .replace(/(주가|주식|시세|현재가|종목|차트|가격|얼마|어때|오늘)/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function findStaticStockMatch(rawQuery) {
    const cleaned = cleanStockKeyword(rawQuery);
    const lower = cleaned.toLowerCase();
    const rawLower = String(rawQuery || '').trim().toLowerCase();
    if (!lower) return null;

    // 1) EXTRA_STOCK_MAP 정확/포함 매칭
    if (EXTRA_STOCK_MAP[lower]) {
        return { symbol: EXTRA_STOCK_MAP[lower], displayName: cleaned };
    }

    // 2) KNOWN_TICKER_MAP (국내 주식/ETF)
    for (const [name, sym] of Object.entries(KNOWN_TICKER_MAP || {})) {
        const nl = name.toLowerCase();
        if (lower === nl || rawLower === nl || (STOCK_INTENT_RE.test(rawQuery) && lower.includes(nl))) {
            return { symbol: sym, displayName: name };
        }
    }

    // 3) KOREAN_STOCK_MAP (미국 주요 종목: 티커 또는 한글명)
    for (const [ticker, koName] of Object.entries(KOREAN_STOCK_MAP || {})) {
        const tl = ticker.toLowerCase();
        const kl = koName.toLowerCase();
        const shortKo = kl.replace(/\s*\([^)]*\)/g, '').trim();
        if (
            lower === tl ||
            lower === kl ||
            lower === shortKo ||
            (STOCK_INTENT_RE.test(rawQuery) && (lower.includes(shortKo) || lower === tl))
        ) {
            return { symbol: ticker, displayName: `${koName} (${ticker})` };
        }
    }

    // 4) 6자리 국내 종목코드 직접 입력 (예: 005930 주가)
    const codeMatch = cleaned.match(/^(\d{6})$/);
    if (codeMatch) {
        return { symbol: `${codeMatch[1]}.KS`, displayName: codeMatch[1] };
    }

    return null;
}

async function lookupStockViaNaverAc(keyword) {
    const key = keyword.toLowerCase();
    const cached = stockSearchCache.get(key);
    if (cached && Date.now() - cached.ts < STOCK_SEARCH_TTL_MS) {
        return cached.data;
    }

    try {
        const res = await axios.get('https://ac.stock.naver.com/ac', {
            params: { q: keyword, target: 'stock' },
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 2200
        });
        const items = Array.isArray(res.data?.items) ? res.data.items : [];
        const picked = items.find((it) => it && it.code && (it.nationCode === 'KOR' || it.nationCode === 'USA'));
        if (!picked) {
            stockSearchCache.set(key, { ts: Date.now(), data: null });
            return null;
        }
        let symbol = picked.code;
        if (picked.nationCode === 'KOR' && /^\d{6}$/.test(picked.code)) {
            const suffix = String(picked.typeCode || '').toUpperCase().includes('KOSDAQ') ? '.KQ' : '.KS';
            symbol = `${picked.code}${suffix}`;
        }
        const out = {
            symbol,
            displayName: picked.name || keyword,
            marketName: picked.typeName || picked.nationCode || ''
        };
        stockSearchCache.set(key, { ts: Date.now(), data: out });
        return out;
    } catch (_) {
        return null;
    }
}

async function findAdminHolding(user, resolvedSymbol, displayName) {
    if (!isAdminUser(user) || !assetDb) return null;
    const baseSym = String(resolvedSymbol || '').replace(/\.(KS|KQ)$/i, '').toUpperCase();
    const cleanName = String(displayName || '').replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();

    return new Promise((resolve) => {
        assetDb.all(
            'SELECT symbol, full_name, quantity, avg_price, currency FROM assets WHERE quantity > 0 LIMIT 120',
            (err, rows) => {
                if (err || !Array.isArray(rows)) return resolve(null);
                const matched = rows.filter((r) => {
                    const rs = String(r.symbol || '').replace(/\.(KS|KQ)$/i, '').toUpperCase();
                    const rn = String(r.full_name || '').toLowerCase();
                    return (
                        (baseSym && rs === baseSym) ||
                        (cleanName && cleanName.length >= 2 && (rn.includes(cleanName) || cleanName.includes(rn)))
                    );
                });
                if (!matched.length) return resolve(null);

                let totalQty = 0;
                let totalCost = 0;
                let currency = matched[0].currency || 'KRW';
                for (const m of matched) {
                    const q = Number(m.quantity || 0);
                    const avg = Number(m.avg_price || 0);
                    totalQty += q;
                    totalCost += q * avg;
                }
                if (totalQty <= 0) return resolve(null);
                resolve({
                    quantity: Number(totalQty.toFixed(4)),
                    avgPrice: Number((totalCost / totalQty).toFixed(2)),
                    currency
                });
            }
        );
    });
}

async function resolveCryptoWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    const cleaned = q.replace(/(시세|가격|얼마|코인|차트|현재가|원화|달러|오늘)/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const hit = CRYPTO_MAP[cleaned] || CRYPTO_MAP[q.toLowerCase()];
    if (!hit) return null;

    const cached = cryptoCache.get(hit.market);
    if (cached && Date.now() - cached.ts < CRYPTO_CACHE_TTL_MS) {
        return { type: 'cryptoQuote', data: cached.data };
    }

    try {
        const res = await axios.get('https://api.upbit.com/v1/ticker', {
            params: { markets: hit.market },
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
            timeout: 2500
        });
        const row = Array.isArray(res.data) ? res.data[0] : null;
        if (row && row.trade_price) {
            const data = {
                name: hit.name,
                symbol: hit.symbol,
                market: hit.market,
                price: Number(row.trade_price),
                changePrice: Number(row.signed_change_price || 0),
                changePercent: Number(((row.signed_change_rate || 0) * 100).toFixed(2)),
                highPrice: Number(row.high_price || 0),
                lowPrice: Number(row.low_price || 0),
                accTradePrice24h: Math.round(Number(row.acc_trade_price_24h || 0)),
                source: '업비트 KRW 마켓'
            };
            cryptoCache.set(hit.market, { ts: Date.now(), data });
            return { type: 'cryptoQuote', data };
        }
    } catch (_) {}

    // 폴백: 빗썸 공개 KRW 시세 API
    try {
        const res = await axios.get(`https://api.bithumb.com/public/ticker/${encodeURIComponent(hit.symbol)}_KRW`, {
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
            timeout: 2500
        });
        const d = res.data?.data;
        if (res.data?.status === '0000' && d && d.closing_price) {
            const price = Number(d.closing_price);
            const prev = Number(d.prev_closing_price || price);
            const changePrice = price - prev;
            const changePercent = Number(d.fluctate_rate_24H || (prev > 0 ? ((changePrice / prev) * 100) : 0));
            const data = {
                name: hit.name,
                symbol: hit.symbol,
                market: `${hit.symbol}-KRW`,
                price,
                changePrice: Math.round(changePrice),
                changePercent: Number(changePercent.toFixed(2)),
                highPrice: Number(d.max_price || 0),
                lowPrice: Number(d.min_price || 0),
                accTradePrice24h: Math.round(Number(d.acc_trade_value_24H || 0)),
                source: '빗썸 KRW 마켓'
            };
            cryptoCache.set(hit.market, { ts: Date.now(), data });
            return { type: 'cryptoQuote', data };
        }
    } catch (_) {}

    return { type: '__crypto_miss__' };
}

async function resolveStockCryptoWidget(rawQuery, user) {
    const q = String(rawQuery || '').trim();
    if (!q || q.length > 40) return null;

    // 1) 암호화폐 시세
    const crypto = await resolveCryptoWidget(q);
    if (crypto) {
        return crypto.type === '__crypto_miss__' ? null : crypto;
    }

    // 2) 지수 전용 질의("코스피 증시" 등)는 기존 market 지수 위젯에 위임
    if (INDEX_ONLY_RE.test(q)) return null;

    // 3) 개별 주식/ETF 시세
    let target = findStaticStockMatch(q);
    if (!target && STOCK_INTENT_RE.test(q)) {
        const cleaned = cleanStockKeyword(q);
        if (cleaned.length >= 2) {
            target = await lookupStockViaNaverAc(cleaned);
        }
    }
    if (!target) return null;

    const quote = await fetchSingleQuote(target.symbol).catch(() => null);
    if (!quote || !Number.isFinite(Number(quote.price))) return null;

    const isKrw = target.symbol.endsWith('.KS') || target.symbol.endsWith('.KQ') || quote.currency === 'KRW';
    const price = Number(quote.price);
    const prevClose = Number(quote.prevClose || quote.previousClose || 0);
    const change = Number.isFinite(Number(quote.change))
        ? Number(quote.change)
        : (prevClose > 0 ? Number((price - prevClose).toFixed(2)) : 0);
    const changePercent = Number.isFinite(Number(quote.changePercent))
        ? Number(Number(quote.changePercent).toFixed(2))
        : (prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : 0);

    // 관리자 보유 종목이면 내 자산 앱 평가손익 자동 결합
    let myHolding = null;
    const rawHolding = await findAdminHolding(user, target.symbol, target.displayName);
    if (rawHolding && rawHolding.quantity > 0) {
        const fx = isKrw ? 1 : await getExchangeRate().catch(() => 1380);
        const evalValue = price * rawHolding.quantity;
        const costValue = rawHolding.avgPrice * rawHolding.quantity;
        const profit = evalValue - costValue;
        const returnPct = costValue > 0 ? Number(((profit / costValue) * 100).toFixed(2)) : 0;
        myHolding = {
            quantity: rawHolding.quantity,
            avgPrice: rawHolding.avgPrice,
            currency: isKrw ? 'KRW' : 'USD',
            evalKrw: Math.round(evalValue * fx),
            profitKrw: Math.round(profit * fx),
            returnPercent: returnPct
        };
    }

    return {
        type: 'stockQuote',
        data: {
            name: target.displayName,
            symbol: target.symbol,
            marketLabel: target.marketName || (target.symbol.endsWith('.KQ') ? '코스닥' : target.symbol.endsWith('.KS') ? '코스피' : '미국 증시'),
            currency: isKrw ? 'KRW' : 'USD',
            price,
            change,
            changePercent,
            prevClose: prevClose || null,
            myHolding
        }
    };
}

module.exports = {
    resolveStockCryptoWidget
};
