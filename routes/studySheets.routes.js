/**
 * 맞춤형 학습지 생성·조회·부분교체·신고·완료 서브 라우터 (studySheets.routes.js)
 */
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { safeErrorMessage } = require('../utils/safeErrorMessage');
const {
    normalizeChildId,
    normalizeSubject,
    markWorksheetCompletedOnly,
    getWorksheetById,
    updateWorksheetContent
} = require('../services/study/studyDb.service');
const { generateAndSaveWorksheet } = require('../services/study/geminiWorksheet.service');
const { regenerateSingleBlock } = require('../services/study/worksheetValidator.service');
const {
    consumePregeneratedWorksheet,
    scheduleReplenish,
    warmWorksheetTts
} = require('../services/study/studyPreGen.service');
const { findAndAssignCrossChildWorksheet } = require('../services/study/studySheetShare.service');
const { gradeAndSubmitWorksheet } = require('../services/study/studyWrongNote.service');
const { enrichWorksheetMedia } = require('../services/study/studyRichMediaApi.service');
const { reportBlock } = require('../services/study/studyBlockReport.service');

function createStudySheetsRouter({ checkStudyActionLimit, canAccessWorksheet }) {
    const router = express.Router();

    router.post('/api/study/sheets/generate', authenticateToken, async (req, res) => {
        try {
            const genKey = `gen:${req.user.username}`;
            if (!checkStudyActionLimit(genKey, 6, 60 * 1000)) {
                return res.status(429).json({
                    success: false,
                    message: '학습지 생성 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.'
                });
            }

            const { childId, subject, theme, includePlayBlock, coloringMode, customPrompt } = req.body || {};
            const cid = normalizeChildId(childId);
            const subj = normalizeSubject(subject);
            let resolvedTheme = typeof theme === 'string' ? theme.trim().slice(0, 24) : '';
            if (!resolvedTheme && subj !== 'coloring') {
                const { getSubjectDailyThemesState, getDailyThemeState } = require('../services/study/studyDailyTheme.service');
                const st = await getSubjectDailyThemesState(cid).catch(() => null);
                const subjRec = st?.bySubject?.[subj];
                if (subjRec?.theme) {
                    resolvedTheme = subjRec.theme;
                } else {
                    const dt = await getDailyThemeState(cid).catch(() => null);
                    resolvedTheme = dt?.theme || '동물 친구';
                }
            }
            const opts = {
                childId: cid,
                subject: subj,
                theme: resolvedTheme || '동물 친구',
                createdBy: req.user.username || 'web',
                includePlayBlock: includePlayBlock !== false,
                coloringMode: coloringMode || 'auto_3',
                customPrompt: typeof customPrompt === 'string' ? customPrompt.trim().slice(0, 48) : ''
            };

            let sheet = await findAndAssignCrossChildWorksheet(opts);
            if (sheet) {
                setImmediate(() => {
                    warmWorksheetTts(sheet.content).catch(() => {});
                });
            } else {
                sheet = await consumePregeneratedWorksheet(opts);
                if (!sheet) {
                    sheet = await generateAndSaveWorksheet(opts);
                    setImmediate(() => {
                        warmWorksheetTts(sheet.content).catch(() => {});
                        if (opts.subject !== 'coloring') scheduleReplenish(opts.childId, opts.subject);
                    });
                }
            }
            res.json({ success: true, sheet });
        } catch (err) {
            console.error('학습지 생성 오류:', err);
            const code = err?.statusCode === 403 ? 403 : 500;
            res.status(code).json({ success: false, message: code === 403 ? err.message : '학습지를 만드는 중 문제가 생겼어요.' });
        }
    });

    router.get('/api/study/sheets/:id', authenticateToken, async (req, res) => {
        try {
            const sheet = await getWorksheetById(req.params.id);
            if (!sheet) {
                return res.status(404).json({ success: false, message: '해당 학습지를 찾을 수 없습니다.' });
            }
            if (!(await canAccessWorksheet(sheet, req.user))) {
                return res.status(403).json({ success: false, message: '본인의 학습지만 열람할 수 있어요.' });
            }
            res.json({ success: true, sheet });
        } catch (err) {
            console.error('학습지 단건 조회 오류:', err);
            res.status(500).json({ success: false, message: '학습지를 불러오지 못했습니다.' });
        }
    });

    async function replaceAndEnrichSheetBlock(sheet, blockIndex) {
        const updatedContent = regenerateSingleBlock(sheet.content, blockIndex, {
            subject: sheet.subject,
            level: sheet.level,
            theme: sheet.theme
        });
        const swappedBlk = updatedContent?.blocks?.[blockIndex];
        if (swappedBlk) {
            await enrichWorksheetMedia({ blocks: [swappedBlk] }, sheet.subject).catch(() => {});
            setImmediate(() => { warmWorksheetTts({ blocks: [swappedBlk] }).catch(() => {}); });
        }
        await updateWorksheetContent(sheet.id, updatedContent);
        return updatedContent;
    }

    router.post('/api/study/sheets/:id/regenerate-block', authenticateToken, async (req, res) => {
        try {
            const sheet = await getWorksheetById(req.params.id);
            if (!sheet || !sheet.content) return res.status(404).json({ success: false, message: '학습지를 찾을 수 없습니다.' });
            if (!(await canAccessWorksheet(sheet, req.user))) return res.status(403).json({ success: false, message: '본인의 학습지만 수정할 수 있어요.' });
            const blockIndex = Number(req.body?.blockIndex);
            if (!Number.isInteger(blockIndex) || blockIndex < 0) return res.status(400).json({ success: false, message: '교체할 문제 번호가 올바르지 않습니다.' });
            const updatedContent = await replaceAndEnrichSheetBlock(sheet, blockIndex);
            res.json({ success: true, content: updatedContent });
        } catch (err) {
            console.error('학습지 문제 부분 교체 오류:', err);
            res.status(500).json({ success: false, message: '문제를 바꾸는 중 오류가 발생했습니다.' });
        }
    });

    router.post('/api/study/sheets/:id/report-block', authenticateToken, async (req, res) => {
        try {
            const sheet = await getWorksheetById(req.params.id);
            if (!sheet || !sheet.content) return res.status(404).json({ success: false, message: '학습지를 찾을 수 없습니다.' });
            if (!(await canAccessWorksheet(sheet, req.user))) return res.status(403).json({ success: false, message: '본인의 학습지만 신고할 수 있어요.' });
            const blockIndex = Number(req.body?.blockIndex);
            if (!Number.isInteger(blockIndex) || blockIndex < 0) return res.status(400).json({ success: false, message: '신고할 문제 번호가 올바르지 않습니다.' });
            await reportBlock({ sheet, blockIndex, reason: req.body?.reason });
            const updatedContent = await replaceAndEnrichSheetBlock(sheet, blockIndex);
            res.json({ success: true, reported: true, content: updatedContent });
        } catch (err) {
            console.error('학습지 문제 신고 오류:', err);
            res.status(500).json({ success: false, message: '문제를 신고하는 중 오류가 발생했습니다.' });
        }
    });

    router.post('/api/study/sheets/:id/complete', authenticateToken, async (req, res) => {
        try {
            const sheet = await getWorksheetById(req.params.id);
            if (!sheet) {
                return res.status(404).json({ success: false, message: '학습지를 찾을 수 없습니다.' });
            }
            if (!(await canAccessWorksheet(sheet, req.user))) {
                return res.status(403).json({ success: false, message: '본인의 학습지만 제출할 수 있어요.' });
            }
            if (sheet.subject === 'coloring') {
                const done = await markWorksheetCompletedOnly(sheet.id);
                const { markMissionProgressForSheet } = require('../services/study/studyMissions.service');
                const missionProgress = await markMissionProgressForSheet(sheet).catch(() => null);
                const { recordWorksheetCompletionPoints } = require('../services/study/studyPlazaRewards.service');
                const earnedPoints = await recordWorksheetCompletionPoints(sheet, { stampAwarded: false }, missionProgress).catch(() => null);
                return res.json({
                    success: true, noStampForColoring: true, stampAwarded: false, alreadyAwarded: false,
                    reachedTen: false, alreadyCompleted: done.alreadyCompleted, missionProgress, earnedPoints,
                    message: '알록달록 멋진 색칠놀이 완성! 🎨 (색칠놀이는 별·도장 없이 자유롭게 즐겨요)'
                });
            }
            const result = await gradeAndSubmitWorksheet({
                sheet,
                blockResults: req.body?.blockResults
            });
            let earnedSnacks = [];
            let missionProgress = null;
            if (result.stampAwarded) {
                if (!result.alreadyAwarded) {
                    const { grantStudySnacks } = require('../services/study/studyPokemonSocial.service');
                    earnedSnacks = await grantStudySnacks(sheet.child_id, 2).catch(() => []);
                }
                const { markMissionProgressForSheet } = require('../services/study/studyMissions.service');
                missionProgress = await markMissionProgressForSheet(sheet).catch(() => null);
                scheduleReplenish(sheet.child_id, sheet.subject);
                setImmediate(() => {
                    const { notifyWorksheetCompletedToParents } = require('../services/study/studyTelegramNotify.service');
                    notifyWorksheetCompletedToParents({
                        childId: sheet.child_id,
                        sheetTitle: sheet.title,
                        subject: sheet.subject,
                        level: sheet.level,
                        earnedCount: result.board?.earnedCount || 0,
                        alreadyAwarded: result.alreadyAwarded
                    }).catch(() => {});
                });
            }
            const { recordWorksheetCompletionPoints } = require('../services/study/studyPlazaRewards.service');
            const earnedPoints = await recordWorksheetCompletionPoints(sheet, result, missionProgress).catch(() => null);
            let levelPromotion = null;
            if (result.stampAwarded) {
                const { evaluateLevelPromotion } = require('../services/study/studyPromotion.service');
                levelPromotion = await evaluateLevelPromotion(sheet.child_id, sheet.subject).catch(() => null);
            }
            let dailyThemeBonus = null;
            const { markDailyThemeCompleted, markSubjectDailyThemeCompleted } = require('../services/study/studyDailyTheme.service');
            if (result.stampAwarded && !result.alreadyAwarded && sheet.subject !== 'coloring') {
                const subjRecRes = await markSubjectDailyThemeCompleted(sheet.child_id, sheet.subject, sheet.theme).catch(() => null);
                if (subjRecRes?.matchedRecommended && subjRecRes.firstTimeToday) {
                    dailyThemeBonus = {
                        awarded: true,
                        bonusXp: 15,
                        theme: sheet.theme,
                        subject: sheet.subject,
                        message: `⭐ 오늘추천 '${sheet.theme}' 완료 보너스! 단짝 포켓몬 경험치 +15 XP!`
                    };
                }
            }
            let pokemonXpGain = null;
            if (result.stampAwarded && !result.alreadyAwarded) {
                try {
                    const { portalDb } = require('../services/db');
                    const partnerRow = await new Promise((resolve) => {
                        portalDb.get(
                            'SELECT pokemon_id FROM study_pokemon_pokedex WHERE child_id = ? ORDER BY is_partner DESC, last_hatched_at DESC LIMIT 1',
                            [sheet.child_id],
                            (err, row) => resolve(err ? null : row)
                        );
                    });
                    if (partnerRow?.pokemon_id) {
                        const { getPokemonById } = require('../services/study/pokemonCatalog.data');
                        const { grantStudyPokemonXp } = require('../services/study/studyPokemonGrowth.service');
                        const pMeta = getPokemonById(partnerRow.pokemon_id);
                        const xpOpts = dailyThemeBonus?.awarded
                            ? { extraBonusXp: dailyThemeBonus.bonusXp, extraBonusLabel: '⭐ 오늘추천 보너스 +15 XP' }
                            : {};
                        pokemonXpGain = await grantStudyPokemonXp(
                            sheet.child_id,
                            partnerRow.pokemon_id,
                            pMeta?.typeKey || 'normal',
                            sheet.subject,
                            result.score || 0,
                            xpOpts
                        );
                    }
                } catch (_) {}
            }
            const dailyTheme = await markDailyThemeCompleted(sheet.child_id).catch(() => null);
            res.json({ success: true, earnedSnacks, missionProgress, earnedPoints, levelPromotion, pokemonXpGain, dailyTheme, dailyThemeBonus, ...result });
        } catch (err) {
            const status = err.statusCode || 500;
            console.error('학습지 완료 처리 오류:', err);
            res.status(status).json({
                success: false,
                message: status < 500 ? safeErrorMessage(err, '완료 처리 중 오류가 발생했습니다.') : '완료 처리 중 오류가 발생했습니다.'
            });
        }
    });

    return router;
}

module.exports = createStudySheetsRouter;
