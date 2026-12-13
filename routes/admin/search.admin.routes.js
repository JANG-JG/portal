const express = require('express');
const router = express.Router();
const {
    getSearchEngineStatus,
    setEngineToggle,
    setNaverSubApi,
    removeNaverSubApi,
    clearExternalCache
} = require('../../services/search/externalSearch.service');
const { clearExternalSuggestCache } = require('../../services/search/suggestExternal.service');

const {
    getWebBotAdminSnapshot,
    upsertSeed,
    deleteSeed,
    toggleSeedEnabled,
    runScheduledOrManualSeedCrawl,
    clearAllWebBotCaches,
    purgeBotDocuments,
    deleteBotDocumentById,
    pushCrawlLog
} = require('../../services/search/webBotScheduler.service');
const {
    toggleTopicPack,
    addTopicKeyword,
    toggleTopicKeyword,
    deleteTopicKeyword,
    runKeywordAutoCrawl,
    setAutoLearnEnabled
} = require('../../services/search/webBotTopics.service');
const { getStats: getMeiliStats, enforceAutoDocCap } = require('../../services/search/meiliClient.service');
const { syncAllSources, getSyncStatus } = require('../../services/search/meiliSync.service');

async function getWebBotWithMeili() {
    const [webBot, meiliStats] = await Promise.all([
        getWebBotAdminSnapshot(),
        getMeiliStats().catch(() => ({ configured: false, online: false, totalDocuments: 0, byType: {} }))
    ]);
    return {
        ...webBot,
        meili: {
            ...meiliStats,
            sync: getSyncStatus()
        }
    };
}

router.get('/status', async (req, res) => {
    try {
        const { getTrendingAdminStatus } = require('../../services/search/trendingIssues.service');
        const [status, webBot, trending] = await Promise.all([
            getSearchEngineStatus(),
            getWebBotWithMeili(),
            getTrendingAdminStatus().catch(() => null)
        ]);
        res.json({ success: true, ...status, webBot, trending });
    } catch (e) {
        console.error('[Admin search status err]:', e);
        res.status(500).json({ success: false, message: '검색 엔진 상태 조회 실패' });
    }
});

router.get('/webbot', async (req, res) => {
    try {
        const snapshot = await getWebBotWithMeili();
        res.json({ success: true, webBot: snapshot });
    } catch (_) {
        res.status(500).json({ success: false, message: '웹봇 상태 조회에 실패했습니다.' });
    }
});

router.post('/webbot/seeds', async (req, res) => {
    const body = req.body || {};
    try {
        const result = await upsertSeed({
            id: body.id || null,
            label: body.label,
            url: body.url,
            seedType: body.seedType || 'rss',
            category: body.category || '정보',
            enabled: body.enabled !== false,
            intervalMin: body.intervalMin || 240
        });
        if (!result.success) return res.status(400).json(result);
        res.json(result);
    } catch (_) {
        res.status(500).json({ success: false, message: '웹봇 시드 저장 중 오류가 발생했습니다.' });
    }
});

router.patch('/webbot/seeds/:id/toggle', async (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    try {
        const result = await toggleSeedEnabled(req.params.id, enabled);
        if (!result.success) return res.status(404).json({ success: false, message: '대상 시드를 찾지 못했습니다.' });
        res.json(result);
    } catch (_) {
        res.status(500).json({ success: false, message: '시드 활성 상태 변경 중 오류가 발생했습니다.' });
    }
});

router.delete('/webbot/seeds/:id', async (req, res) => {
    try {
        const result = await deleteSeed(req.params.id);
        if (!result.success) return res.status(404).json({ success: false, message: '삭제할 시드를 찾지 못했습니다.' });
        res.json(result);
    } catch (_) {
        res.status(500).json({ success: false, message: '웹봇 시드 삭제 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/crawl-now', async (req, res) => {
    const seedId = req.body?.seedId || null;
    try {
        const result = await runScheduledOrManualSeedCrawl(seedId, true);
        if (!result.success) return res.status(409).json(result);
        const totalTargets = (result.crawledSeeds || 0) + (result.crawledKeywords || 0);
        const message = totalTargets === 0
            ? '등록된 관심 분야·키워드·시드가 없어 수집을 건너뛰었습니다. 위에서 관심 분야 스위치를 켜거나 키워드를 추가해 주세요.'
            : `웹봇 수집 완료 (시드 ${result.crawledSeeds || 0}개 · 키워드 ${result.crawledKeywords || 0}개 · ${result.totalSaved || 0}건 색인)`;
        res.json({
            success: true,
            ...result,
            message
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '웹봇 즉시 수집 실행 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/topics/toggle', async (req, res) => {
    const topicId = String(req.body?.topicId || '').trim();
    const enabled = Boolean(req.body?.enabled);
    if (!topicId) return res.status(400).json({ success: false, message: '관심 분야 ID가 필요합니다.' });
    try {
        const result = await toggleTopicPack(topicId, enabled);
        if (!result.success) return res.status(400).json(result);
        const label = result.topic?.label || topicId;
        pushCrawlLog('관심 분야', 'ok', `${label} 자동 수집 ${enabled ? '켜짐' : '꺼짐'}`, 0);
        res.json({
            ...result,
            message: `${label} 분야 자동 수집을 ${enabled ? '켰습니다' : '껐습니다'}.`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '관심 분야 설정 변경 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/keywords', async (req, res) => {
    const body = req.body || {};
    try {
        const result = await addTopicKeyword({
            keyword: body.keyword,
            category: body.category || '관심주제',
            intervalMin: body.intervalMin || 360
        });
        if (!result.success) return res.status(400).json(result);
        pushCrawlLog('관심 키워드', 'ok', `'${result.keyword?.keyword}' 자동 수집 등록`, 0);
        res.json({ ...result, message: `'${result.keyword?.keyword}' 키워드를 등록했습니다.` });
    } catch (_) {
        res.status(500).json({ success: false, message: '관심 키워드 등록 중 오류가 발생했습니다.' });
    }
});

router.patch('/webbot/keywords/:id/toggle', async (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    try {
        const result = await toggleTopicKeyword(req.params.id, enabled);
        if (!result.success) return res.status(404).json({ success: false, message: '대상 키워드를 찾지 못했습니다.' });
        res.json({ ...result, message: `관심 키워드 수집을 ${enabled ? '켰습니다' : '껐습니다'}.` });
    } catch (_) {
        res.status(500).json({ success: false, message: '키워드 상태 변경 중 오류가 발생했습니다.' });
    }
});

router.delete('/webbot/keywords/:id', async (req, res) => {
    try {
        const result = await deleteTopicKeyword(req.params.id);
        if (!result.success) return res.status(404).json({ success: false, message: '삭제할 키워드를 찾지 못했습니다.' });
        res.json({ ...result, message: '관심 키워드를 삭제했습니다.' });
    } catch (_) {
        res.status(500).json({ success: false, message: '키워드 삭제 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/keywords/:id/crawl', async (req, res) => {
    try {
        const result = await runKeywordAutoCrawl(req.params.id, true, { pushLog: pushCrawlLog });
        res.json({
            success: true,
            ...result,
            message: `키워드 즉시 수집 완료 (${result.totalSaved || 0}건 색인)`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '키워드 즉시 수집 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/auto-learn', async (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    try {
        const saved = await setAutoLearnEnabled(enabled);
        pushCrawlLog('검색 자동 축적', 'ok', `검색 결과 백그라운드 자동 축적 ${saved ? '켜짐' : '꺼짐'}`, 0);
        res.json({
            success: true,
            enabled: saved,
            message: `검색 시 자동 축적 기능을 ${saved ? '켰습니다' : '껐습니다'}.`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '자동 축적 설정 변경 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/purge', async (req, res) => {
    const mode = req.body?.mode === 'all' ? 'all' : 'expired';
    try {
        const deleted = await purgeBotDocuments(mode);
        const label = mode === 'all' ? '전체 수집 문서 비우기' : '30일 경과 문서 정리';
        pushCrawlLog('스토리지 관리', 'ok', `${label} 완료 (${deleted}건 삭제 · 가족 보관함 보존)`, deleted);
        res.json({
            success: true,
            deleted,
            message: mode === 'all'
                ? `자동 수집 문서 ${deleted}건을 비웠습니다. (가족 개인 보관함은 안전하게 유지됩니다)`
                : `30일 이상 지난 수집 문서 ${deleted}건을 정리했습니다.`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '웹봇 문서 정리 중 오류가 발생했습니다.' });
    }
});

router.delete('/webbot/documents/:id', async (req, res) => {
    try {
        const ok = await deleteBotDocumentById(req.params.id);
        if (!ok) return res.status(404).json({ success: false, message: '삭제할 문서를 찾지 못했습니다.' });
        res.json({ success: true, message: '수집 문서를 삭제했습니다.' });
    } catch (_) {
        res.status(500).json({ success: false, message: '문서 삭제 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/meili/reindex', async (req, res) => {
    try {
        const result = await syncAllSources({ fullReindex: true });
        if (!result.ok) {
            return res.status(503).json({
                success: false,
                message: `보조서버 재색인을 시작할 수 없습니다 (${result.reason || result.error || '오프라인'})`
            });
        }
        const total = (result.botDocs || 0) + (result.newsArticles || 0) + (result.wikiPages || 0) + (result.savedClips || 0);
        pushCrawlLog('Meilisearch', 'ok', `전체 재색인 완료 (총 ${total}건 동기화)`, total);
        res.json({
            success: true,
            ...result,
            message: `보조서버 전체 재색인 완료 (웹 ${result.botDocs} · 뉴스 ${result.newsArticles} · 위키 ${result.wikiPages} · 보관함 ${result.savedClips})`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '보조서버 재색인 중 오류가 발생했습니다.' });
    }
});

router.post('/webbot/meili/cleanup', async (req, res) => {
    try {
        const [capRes, expiredDeleted] = await Promise.all([
            enforceAutoDocCap().catch(() => ({ deleted: 0 })),
            purgeBotDocuments('expired').catch(() => 0)
        ]);
        const capDeleted = Number(capRes?.deleted || 0);
        pushCrawlLog('스토리지 정리', 'ok', `10만건 상한·만료 정리 (보조 ${capDeleted}건 · 로컬 ${expiredDeleted}건)`, capDeleted + expiredDeleted);
        res.json({
            success: true,
            capDeleted,
            expiredDeleted,
            message: `정리 완료 (보조서버 상한 회전 ${capDeleted}건 · 로컬 만료 ${expiredDeleted}건 삭제)`
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '인덱스 정리 중 오류가 발생했습니다.' });
    }
});

router.post('/toggle', async (req, res) => {
    const { engineId, enabled } = req.body || {};
    if (!engineId || typeof enabled !== 'boolean') {
        return res.status(400).json({ success: false, message: '잘못된 요청 파라미터입니다.' });
    }
    try {
        const result = await setEngineToggle(engineId, enabled);
        if (!result.success) return res.status(400).json(result);
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, message: '검색 엔진 설정 변경 실패' });
    }
});

router.post('/naver-subapi', async (req, res) => {
    const { code, label, tab, enabled } = req.body || {};
    if (!code) {
        return res.status(400).json({ success: false, message: 'API 코드를 입력해 주세요.' });
    }
    try {
        const result = await setNaverSubApi({ code, label, tab, enabled: enabled !== false });
        if (!result.success) return res.status(400).json(result);
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, message: '네이버 세부 API 설정 실패' });
    }
});

router.delete('/naver-subapi/:code', async (req, res) => {
    try {
        const result = await removeNaverSubApi(req.params.code);
        if (!result.success) return res.status(400).json(result);
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, message: '네이버 세부 API 삭제 실패' });
    }
});

router.post('/trending/settings', async (req, res) => {
    try {
        const { updateTrendingSettings, getTrendingAdminStatus } = require('../../services/search/trendingIssues.service');
        const body = req.body || {};
        await updateTrendingSettings({
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            externalEnabled: typeof body.externalEnabled === 'boolean' ? body.externalEnabled : undefined,
            excludeKeywords: body.excludeKeywords,
            refreshMinutes: body.refreshMinutes
        });
        const trending = await getTrendingAdminStatus();
        res.json({ success: true, trending, message: '실시간 이슈 설정을 저장했습니다.' });
    } catch (e) {
        console.error('[Admin trending settings err]:', e);
        res.status(500).json({ success: false, message: '실시간 이슈 설정 저장에 실패했습니다.' });
    }
});

router.post('/trending/refresh', async (req, res) => {
    try {
        const {
            refreshTrendingIssues,
            clearTrendingBriefingCache,
            getTrendingAdminStatus
        } = require('../../services/search/trendingIssues.service');
        clearTrendingBriefingCache();
        await refreshTrendingIssues(true);
        const trending = await getTrendingAdminStatus();
        res.json({ success: true, trending, message: '실시간 이슈 TOP 10을 새로 수집했습니다.' });
    } catch (e) {
        console.error('[Admin trending refresh err]:', e);
        res.status(500).json({ success: false, message: '실시간 이슈 새로고침에 실패했습니다.' });
    }
});

router.post('/clear-cache', async (req, res) => {
    const clearedExt = clearExternalCache();
    const clearedSuggest = clearExternalSuggestCache();
    const { clearRelatedSearchCache } = require('../../services/search/relatedSearch.service');
    const clearedRelated = clearRelatedSearchCache();
    const { clearMapWidgetCache } = require('../../services/search/kakaoMapWidget.service');
    const { clearRegionCompositeCache } = require('../../services/search/regionComposite.service');
    const { clearAiSummaryCache } = require('../../services/search/searchAiBriefing.service');
    const { clearTrendingBriefingCache } = require('../../services/search/trendingIssues.service');
    const clearedMap = clearMapWidgetCache() + clearRegionCompositeCache();
    const clearedAi = clearAiSummaryCache() + clearTrendingBriefingCache();
    const clearedBot = await clearAllWebBotCaches().catch(() => 0);
    const cleared = clearedExt + clearedSuggest + clearedRelated + clearedMap + clearedAi + clearedBot;
    res.json({ success: true, cleared, message: `검색·추천·연관·지역·지도·AI·실시간이슈·웹봇 캐시 ${cleared}건을 비웠습니다.` });
});

module.exports = router;
