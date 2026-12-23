/**
 * 백그라운드 스케줄러 통합 관제 API
 * 마운트 경로: /api/admin/schedulers
 * 엄격한 Allowlist 기반으로 허용된 작업만 수동 즉시 실행 지원
 */
const express = require('express');
const http = require('http');
const router = express.Router();

const { checkPm2Health, checkDiskHealth } = require('../../services/scheduler/systemHealth.scheduler');
const { getLiveWeatherData } = require('../../services/weather.service');
const { generateDailyBriefing } = require('../../services/dailyBriefing.service');
const { runScheduledOrManualSeedCrawl, getWebBotAdminSnapshot } = require('../../services/search/webBotScheduler.service');
const { checkAndDispatchAssetEvents } = require('../../services/scheduler/assetCalendar.scheduler');
const { checkAndDispatchChildVaccines } = require('../../services/scheduler/childVaccine.scheduler');
const { db: healthDb } = require('../../services/db');

const runningJobs = new Set();
const jobRunHistory = {};

function nowKst() {
    return new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
}

function triggerLocalNewsCollect() {
    return new Promise((resolve, reject) => {
        const internalSecret = process.env.INTERNAL_API_SECRET || process.env.JWT_SECRET || '';
        const req = http.request({
            hostname: '127.0.0.1',
            port: 5050,
            path: '/api/internal/collect',
            method: 'POST',
            timeout: 15000,
            headers: {
                'Content-Type': 'application/json',
                'X-Internal-Secret': internalSecret
            }
        }, (res) => {
            let body = '';
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve('뉴스룸 수집 트리거 정상 응답');
                } else {
                    reject(new Error(`HTTP_${res.statusCode}`));
                }
            });
        });
        req.on('timeout', () => {
            req.destroy(new Error('TIMEOUT'));
        });
        req.on('error', (err) => reject(err));
        req.end('{}');
    });
}

const SCHEDULER_JOBS = [
    {
        id: 'system_health',
        name: '서버 헬스 · PM2 · 디스크 감시',
        category: '인프라 관제',
        schedule: '매 1분 (자동)',
        description: 'PM2 프로세스 다운/재시작과 루트 저장소(/) 사용률 90% 임계치를 즉시 점검합니다.',
        canRunNow: true,
        runner: async () => {
            const kst = nowKst();
            checkPm2Health(kst);
            checkDiskHealth(kst);
            return 'PM2 및 디스크 상태 점검 요청을 완료했습니다.';
        }
    },
    {
        id: 'weather_refresh',
        name: '실시간 날씨 캐시 갱신',
        category: '날씨 · 브리핑',
        schedule: '15분 캐시 / 요청 시',
        description: '서울 기준 기상청·Open-Meteo 실시간 날씨 캐시를 최신 데이터로 갱신합니다.',
        canRunNow: true,
        runner: async () => {
            const data = await getLiveWeatherData('Seoul', true);
            const temp = data && data.current && data.current.temp !== undefined ? `${data.current.temp}°C` : '확인';
            return `날씨 캐시 갱신 완료 (서울 ${temp})`;
        }
    },
    {
        id: 'daily_briefing',
        name: '스마트 데일리 브리핑 점검',
        category: '날씨 · 브리핑',
        schedule: '시간대별 자동 갱신',
        description: '포털 홈 상단의 아침/오후/저녁 가족 맞춤 브리핑 생성 파이프라인을 즉시 점검합니다.',
        canRunNow: true,
        runner: async (req) => {
            const user = req.user || { username: 'admin', role: 'admin' };
            const res = await generateDailyBriefing(user, { forceRefresh: true });
            const slot = res && res.timeSlotLabel ? res.timeSlotLabel : '현재 시간대';
            return `데일리 브리핑 생성 확인 (${slot})`;
        }
    },
    {
        id: 'webbot_crawl',
        name: '한국형 웹봇 관심 시드 크롤링',
        category: '통합 검색',
        schedule: '매 30분 (자동)',
        description: '등록된 관심 웹사이트 시드를 순회하며 최신 문서를 검색 색인에 반영합니다.',
        canRunNow: true,
        runner: async () => {
            const result = await runScheduledOrManualSeedCrawl(null, true);
            const crawled = result && typeof result.crawledCount === 'number' ? result.crawledCount : 0;
            return `웹봇 시드 순회 완료 (수집 ${crawled}건)`;
        }
    },
    {
        id: 'news_collect',
        name: '뉴스룸 기사 · 속보 즉시 수집',
        category: '뉴스 · 날씨',
        schedule: '정시 스케줄 (news-scheduler)',
        description: '로컬 뉴스룸 서비스(5050)에 최신 기사 수집 트리거를 전송합니다.',
        canRunNow: true,
        runner: async () => {
            return await triggerLocalNewsCollect();
        }
    },
    {
        id: 'nightly_clip_enrich',
        name: '새벽 스크랩 E4B 유의어·태그 보강',
        category: '로컬 AI 배치',
        schedule: '매일 04:40 (자동)',
        description: '미보강 개인 스크랩에 Gemma 4 E4B 모델로 검색용 유의어 태그와 3줄 요약을 정밀 보강합니다.',
        canRunNow: true,
        runner: async () => {
            const { runNightlyClipEnrichment } = require('../../services/knowledge/clipAiEnricher.service');
            const res = await runNightlyClipEnrichment(10);
            return res.message || '스크랩 E4B 보강 완료';
        }
    },
    {
        id: 'daily_e4b_report',
        name: '새벽 E4B 데일리 1분 브리핑 생성',
        category: '로컬 AI 배치',
        schedule: '매일 05:10 생성 / 07:30 텔레그램',
        description: '사용자별 뉴스·스크랩·일정·건강 데이터를 Gemma 4 E4B로 종합해 아침 브리핑을 생성합니다.',
        canRunNow: true,
        runner: async () => {
            const { runBatchReportGeneration } = require('../../services/knowledge/e4bReportGenerator.service');
            const res = await runBatchReportGeneration('daily', { force: true });
            return res.message || '데일리 E4B 리포트 생성 완료';
        }
    },
    {
        id: 'weekly_e4b_report',
        name: '주간 가족 종합 리포트 생성 (E4B)',
        category: '로컬 AI 배치',
        schedule: '매주 일 22:30 생성 / 월 08:00 텔레그램',
        description: '한 주간의 건강·복약·자산·나들이·일정·메모·스크랩·위키를 Gemma 4 E4B로 종합해 주간 리포트와 다음 주 체크리스트를 생성합니다.',
        canRunNow: true,
        runner: async () => {
            const { runBatchReportGeneration } = require('../../services/knowledge/e4bReportGenerator.service');
            const res = await runBatchReportGeneration('weekly', { force: true });
            return res.message || '주간 E4B 리포트 생성 완료';
        }
    },
    {
        id: 'semantic_index_sync',
        name: '개인 지식 시맨틱 벡터 색인 동기화',
        category: '로컬 AI 배치',
        schedule: '매일 04:20 (자동) / 저장 시 증분',
        description: '개인 메모·스크랩·가족 위키의 의미 기반 검색(RAG) 벡터 색인을 로컬 CPU 임베딩으로 증분 동기화합니다.',
        canRunNow: true,
        runner: async () => {
            const { syncAllSemanticEmbeddings } = require('../../services/knowledge/semanticIndex.service');
            const res = await syncAllSemanticEmbeddings({ force: false, maxUpdates: 250 });
            return res.message || '시맨틱 벡터 색인 동기화 완료';
        }
    },
    {
        id: 'asset_calendar_d1',
        name: '자산 배당락·실적발표 D-1 알림',
        category: '가족 알림',
        schedule: '매일 08:30 (자동)',
        description: '보유·관심 종목의 내일 예정된 배당락·실적발표 일정을 확인해 알림 허브로 발송합니다.',
        canRunNow: true,
        runner: async () => {
            const kst = nowKst();
            const count = await checkAndDispatchAssetEvents(kst.slice(0, 10), kst.slice(11, 16), new Set(), true);
            return `배당·실적 D-1 알림 점검 완료 (${count}건 발송)`;
        }
    },
    {
        id: 'child_vaccine_due',
        name: '아이 예방접종·영유아 검진 알림 (D-7·D-1)',
        category: '가족 알림',
        schedule: '매일 09:00 (자동)',
        description: '아이별 예방접종 및 영유아 건강검진 D-7·D-1 도래 여부를 확인해 알림 허브로 발송합니다.',
        canRunNow: true,
        runner: async () => {
            const kst = nowKst();
            const count = await checkAndDispatchChildVaccines(healthDb, kst.slice(0, 10), kst.slice(11, 16), new Set(), true);
            return `아이 접종·검진 알림 점검 완료 (${count}건 발송)`;
        }
    },
    {
        id: 'unified_notify_watch',
        name: '가족 통합 알림 워처 (복약·병원·일정·위키)',
        category: '가족 알림',
        schedule: '매 1분 + 10초 보강 워처 (상시)',
        description: '복약 시간, 병원 진료, 가족 일정, 위키 D-Day 도래 여부를 10초 보강 워처로 상시 감시합니다.',
        canRunNow: false,
        runner: null
    }
];

const ALLOWED_JOB_MAP = new Map(SCHEDULER_JOBS.map((j) => [j.id, j]));

router.get('/', async (req, res) => {
    try {
        let webBotInfo = null;
        try {
            const snap = await getWebBotAdminSnapshot();
            if (snap) {
                webBotInfo = {
                    enabledSeeds: snap.enabledSeeds || 0,
                    totalDocs: snap.totalDocs || 0
                };
            }
        } catch (e) {}

        let reportStats = null;
        try {
            const { getReportAdminStats } = require('../../services/knowledge/knowledgeReportStore.service');
            reportStats = await getReportAdminStats();
        } catch (e) {}

        let semanticIndexStats = null;
        try {
            const { getSemanticIndexStats } = require('../../services/knowledge/semanticIndex.service');
            semanticIndexStats = await getSemanticIndexStats();
        } catch (e) {}

        const jobs = SCHEDULER_JOBS.map((job) => {
            const hist = jobRunHistory[job.id] || null;
            return {
                id: job.id,
                name: job.name,
                category: job.category,
                schedule: job.schedule,
                description: job.description,
                canRunNow: Boolean(job.canRunNow),
                running: runningJobs.has(job.id),
                lastManualRunAt: hist ? hist.ranAt : null,
                lastResult: hist ? hist.summary : null,
                lastStatus: hist ? hist.status : (job.canRunNow ? 'ready' : 'active'),
                lastDurationMs: hist ? hist.durationMs : null
            };
        });

        res.json({
            success: true,
            serverTime: nowKst(),
            webBotInfo,
            reportStats,
            semanticIndexStats,
            jobs
        });
    } catch (e) {
        console.error('[AdminSchedulers] 목록 조회 오류:', e.message);
        res.status(500).json({ success: false, message: '스케줄러 상태를 불러오지 못했습니다.' });
    }
});

router.post('/:jobId/run', async (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    const job = ALLOWED_JOB_MAP.get(jobId);

    if (!job || !job.canRunNow || typeof job.runner !== 'function') {
        return res.status(400).json({ success: false, message: '수동 실행이 지원되지 않는 작업 ID입니다.' });
    }
    if (runningJobs.has(jobId)) {
        return res.status(409).json({ success: false, message: '해당 작업이 이미 실행 중입니다. 잠시 후 다시 시도해 주세요.' });
    }

    runningJobs.add(jobId);
    const startedAt = Date.now();
    try {
        const summary = await job.runner(req);
        const durationMs = Date.now() - startedAt;
        jobRunHistory[jobId] = {
            ranAt: nowKst(),
            status: 'ok',
            summary: String(summary || '실행 완료').slice(0, 140),
            durationMs
        };
        res.json({
            success: true,
            message: jobRunHistory[jobId].summary,
            jobId,
            durationMs,
            ranAt: jobRunHistory[jobId].ranAt
        });
    } catch (e) {
        const durationMs = Date.now() - startedAt;
        console.error(`[AdminSchedulers] 작업(${jobId}) 실행 실패:`, e.message);
        jobRunHistory[jobId] = {
            ranAt: nowKst(),
            status: 'error',
            summary: '실행 중 오류가 발생했습니다. 서버 로그를 확인해 주세요.',
            durationMs
        };
        res.status(500).json({
            success: false,
            message: '작업 실행 중 오류가 발생했습니다. 서버 로그를 확인해 주세요.'
        });
    } finally {
        runningJobs.delete(jobId);
    }
});

module.exports = router;
