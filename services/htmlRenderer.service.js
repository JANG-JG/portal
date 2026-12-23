/**
 * HTML SSR 컴포넌트 결합·자산 버전 자동 주입·에러 페이지 렌더러 (htmlRenderer.service.js)
 */
const fs = require('fs');
const path = require('path');
const { STATIC_ASSET_VERSION } = require('../config/constants');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// 🚀 중앙 UI 로더 스마트 캐싱 헬퍼 (Cloudflare 엣지 고착 차단 + 브라우저 SWR)
const jgUiFileCache = { mtimeMs: 0, body: '' };
function getJgUiBodyCached(jgUiPath) {
    try {
        const stat = fs.statSync(jgUiPath);
        if (!jgUiFileCache.body || stat.mtimeMs !== jgUiFileCache.mtimeMs) {
            jgUiFileCache.body = fs.readFileSync(jgUiPath, 'utf8');
            jgUiFileCache.mtimeMs = stat.mtimeMs;
        }
        return jgUiFileCache.body;
    } catch (_) {
        return null;
    }
}

// 🧩 관리자 센터 탭 컴포넌트(views/tab-*.html) SSR 결합 엔진 (파일당 500줄 이하 모듈화)
function assembleAdminHtml() {
    const adminIndex = path.join(PUBLIC_DIR, 'admin', 'index.html');
    let shell = fs.readFileSync(adminIndex, 'utf8');
    const viewsDir = path.join(PUBLIC_DIR, 'admin', 'views');
    const tabFiles = [
        'tab-overview.html',
        'tab-ai.html',
        'tab-notify.html',
        'tab-blood.html',
        'tab-asset.html',
        'tab-news.html',
        'tab-album.html',
        'tab-wiki.html',
        'tab-study.html',
        'tab-life.html',
        'tab-modules.html',
        'tab-backup.html',
        'tab-database.html',
        'tab-security.html'
    ];

    const panes = tabFiles.map(file => {
        const filePath = path.join(viewsDir, file);
        return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    }).join('\n');

    shell = shell.replace('<!-- @@ADMIN_TAB_PANES@@ -->', panes);
    const overviewHomeSubPath = path.join(viewsDir, 'tab-overview-home.html');
    if (fs.existsSync(overviewHomeSubPath)) {
        shell = shell.replace('<!-- @@ADMIN_OVERVIEW_HOME_SUBPANE@@ -->', fs.readFileSync(overviewHomeSubPath, 'utf8'));
    }
    const searchSubPath = path.join(viewsDir, 'tab-modules-search.html');
    if (fs.existsSync(searchSubPath)) {
        shell = shell.replace('<!-- @@ADMIN_SEARCH_SUBPANE@@ -->', fs.readFileSync(searchSubPath, 'utf8'));
    }
    const aiOpsSubPath = path.join(viewsDir, 'tab-ai-ops.html');
    if (fs.existsSync(aiOpsSubPath)) {
        shell = shell.replace('<!-- @@ADMIN_AI_OPS_SUBPANE@@ -->', fs.readFileSync(aiOpsSubPath, 'utf8'));
    }

    const modalsPath = path.join(viewsDir, 'admin-modals.html');
    if (fs.existsSync(modalsPath)) {
        shell = shell.replace('<!-- @@ADMIN_MODALS@@ -->', fs.readFileSync(modalsPath, 'utf8'));
    }

    return shell;
}

// 🧩 메인 포털 홈(views/header-navbar.html, views/modal-*.html) SSR 결합 엔진 (파일당 500줄 이하 모듈화)
function assemblePortalHtml() {
    const portalIndex = path.join(PUBLIC_DIR, 'index.html');
    let shell = fs.readFileSync(portalIndex, 'utf8');
    const viewsDir = path.join(PUBLIC_DIR, 'views');
    const components = {
        '<!-- @@PORTAL_NAVBAR@@ -->': 'header-navbar.html',
        '<!-- @@MODAL_BPGUIDE@@ -->': 'modal-bpguide.html',
        '<!-- @@MODAL_LOGOUT@@ -->': 'modal-logout.html',
        '<!-- @@MODAL_NOTIFICATION@@ -->': 'modal-notification.html',
        '<!-- @@MODAL_QUICKSEARCH@@ -->': 'modal-quicksearch.html',
        '<!-- @@MODAL_WEATHER@@ -->': 'modal-weather.html'
    };

    for (const [placeholder, file] of Object.entries(components)) {
        const filePath = path.join(viewsDir, file);
        if (fs.existsSync(filePath)) {
            shell = shell.replace(placeholder, fs.readFileSync(filePath, 'utf8'));
        }
    }
    return shell;
}

// 정적 자원(/css/, /js/, 파비콘, 로고 아이콘) 링크에 서버 동적 버전 자동 주입 (규칙 4 준수)
function injectAssetVersions(rawHtml) {
    if (!rawHtml) return rawHtml;
    return rawHtml
        .replace(/(href="\/css\/[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`)
        .replace(/(src="\/js\/[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`)
        .replace(/(href="\/favicon[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`)
        .replace(/(href="\/icon-[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`)
        .replace(/(src="(?:\/|https?:\/\/j-jg\.cc\/)favicon[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`)
        .replace(/(src="(?:\/|https?:\/\/j-jg\.cc\/)icon-[^"?]+)(\?v=[^"']*)?"/g, `$1?v=${STATIC_ASSET_VERSION}"`);
}

function sendHtml(res, fileName) {
    const filePath = path.join(PUBLIC_DIR, fileName);
    try {
        let html;
        if (fileName === 'admin.html' || fileName === 'admin/index.html') {
            html = assembleAdminHtml();
        } else if (fileName === 'index.html') {
            html = assemblePortalHtml();
        } else {
            html = fs.readFileSync(filePath, 'utf8');
        }
        html = injectAssetVersions(html);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.type('html').send(html);
    } catch (e) {
        res.sendFile(filePath);
    }
}

function escapeInlineJsString(val) {
    return JSON.stringify(typeof val === 'string' ? val.slice(0, 300) : '').slice(1, -1)
        .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function sendErrorPage(res, statusCode = 404, reqPath = '', customMessage = '') {
    const filePath = path.join(PUBLIC_DIR, 'error.html');
    const codeNum = parseInt(statusCode, 10) || 404;
    try {
        let html = injectAssetVersions(fs.readFileSync(filePath, 'utf8'));
        html = html.replace('__INITIAL_CODE__', () => String(codeNum))
                   .replace('__INITIAL_PATH__', () => escapeInlineJsString(reqPath))
                   .replace('__INITIAL_MSG__', () => escapeInlineJsString(customMessage));

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.status(codeNum).type('html').send(html);
    } catch (e) {
        console.error('에러 페이지 렌더링 실패:', e);
        res.status(codeNum).type('text/plain').send(`오류가 발생했습니다 (${codeNum})`);
    }
}

module.exports = {
    getJgUiBodyCached,
    assembleAdminHtml,
    assemblePortalHtml,
    injectAssetVersions,
    sendHtml,
    escapeInlineJsString,
    sendErrorPage
};
