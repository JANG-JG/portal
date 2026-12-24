/**
 * ==============================================================================
 * 어린이 학습실 대시보드 섹션 렌더러 (study-dashboard-views.js)
 * - study-dashboard.js에서 분리된 레벨, 오답 요약, 보관함, 오늘의 주제 렌더러
 * ==============================================================================
 */
(function () {
    'use strict';

    async function handleLevelAdjust(subject, delta, deps) {
        const { state, SUBJECT_LABELS, showToast, loadDashboard } = deps;
        try {
            const res = await fetch('/api/study/levels/adjust', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    childId: state.childId,
                    subject,
                    delta,
                    parentPin: state.parentPinValue,
                    longPressVerified: state.parentUnlocked
                })
            });
            const data = await res.json();
            if (!data.success) {
                showToast(data.message || '레벨을 변경할 수 없어요.');
                return;
            }
            showToast(`${SUBJECT_LABELS[subject]} 레벨이 Lv.${data.level}로 변경되었어요!`);
            loadDashboard();
        } catch (err) {
            showToast('레벨 변경 중 오류가 발생했어요.');
        }
    }

    function renderLevels(levels, deps) {
        const { state, CORE_SUBJECTS, SUBJECT_LABELS } = deps;
        const grid = document.getElementById('levelsGrid');
        if (!grid) return;

        grid.innerHTML = CORE_SUBJECTS.map((subj) => {
            const lv = Number(levels[subj] || 1);
            const stars = '⭐'.repeat(lv) + '☆'.repeat(5 - lv);
            return `
                <article class="level-tile">
                    <div class="level-tile-head">
                        <span>${SUBJECT_LABELS[subj]}</span>
                        <span class="level-badge">Lv.${lv}</span>
                    </div>
                    <div class="level-stars" aria-label="레벨 ${lv}점">${stars}</div>
                    <div class="level-stepper" ${state.parentUnlocked ? '' : 'hidden'}>
                        <button type="button" class="stepper-btn" data-subj="${subj}" data-delta="-1" ${lv <= 1 ? 'disabled' : ''}>➖ 낮추기</button>
                        <button type="button" class="stepper-btn" data-subj="${subj}" data-delta="1" ${lv >= 5 ? 'disabled' : ''}>➕ 높이기</button>
                    </div>
                </article>
            `;
        }).join('');

        grid.querySelectorAll('.stepper-btn').forEach((btn) => {
            btn.addEventListener('click', () => handleLevelAdjust(btn.dataset.subj, Number(btn.dataset.delta), deps));
        });
    }

    function renderWrongReviewSummary(stats, deps) {
        const { state, CORE_SUBJECTS, SUBJECT_LABELS } = deps;
        const s = stats || { pendingCount: 0, resolvedCount: 0, bySubject: {} };
        const pending = Number(s.pendingCount || 0);
        const resolved = Number(s.resolvedCount || 0);
        const badge = document.getElementById('wrongNoteCountBadge');
        const text = document.getElementById('wrongNoteSummaryText');
        const pills = document.getElementById('wrongNoteSubjStats');
        const link = document.getElementById('btnOpenWrongReview');
        if (badge) badge.textContent = pending > 0 ? `복습 ${pending}문제` : '모두 해결! 🌟';
        if (text) text.textContent = pending > 0 ? `아직 다시 풀어야 할 문제가 ${pending}개 있어요! 맞추면 못 받았던 별을 받을 수 있어요 ⭐` : `와! 틀린 문제가 하나도 없어요! (${resolved}문제 복습 완료 🌟)`;
        if (pills) {
            const subjKeys = CORE_SUBJECTS.filter((k, i) => i < 3 || Number(s.bySubject?.[k] || 0) > 0);
            pills.innerHTML = subjKeys.map((k) => `<span class="wrong-subj-pill">${SUBJECT_LABELS[k]} <strong>${Number(s.bySubject?.[k] || 0)}</strong>개</span>`).join('');
        }
        if (link) {
            link.href = `/study/review?childId=${encodeURIComponent(state.childId)}`;
            link.textContent = pending > 0 ? `📝 틀린 ${pending}문제 복습하러 가기` : '📖 해결한 오답 복습 기록 보기';
            link.className = `study-link-btn ${pending > 0 ? 'study-btn-primary' : 'study-btn-secondary'}`;
        }
        const nbLink = document.getElementById('btnOpenSpeakingNotebook');
        if (nbLink) nbLink.href = `/study/notebook?child=${encodeURIComponent(state.childId)}`;
    }

    function renderArchive(sheets, deps) {
        const { SUBJECT_LABELS, escapeHtml } = deps;
        const list = document.getElementById('archiveList');
        if (!list) return;
        if (!sheets.length) {
            list.innerHTML = '<p style="color: #64748b; margin: 0;">아직 만든 학습지가 없어요. 위에서 첫 학습지를 만들어 보세요!</p>';
            return;
        }
        list.innerHTML = sheets.map((s) => {
            const hasPendingWrong = s.subject !== 'coloring' && !s.completed_at && Number(s.lastResult?.wrongCount || 0) > 0;
            const doneText = s.subject === 'coloring'
                ? (s.completed_at ? '🎨 색칠 완료' : '🖍️ 자유 색칠')
                : (s.completed_at ? '✅ 완료함' : (hasPendingWrong ? `😅 오답 ${s.lastResult.wrongCount}개` : '📝 풀기 전'));
            const subjText = SUBJECT_LABELS[s.subject] || s.subject;
            const metaText = s.subject === 'coloring' ? subjText : `${subjText} · Lv.${s.level}`;
            const sharePill = s.shared_from_child_id ? `<span class="archive-pill-share">🔁 ${escapeHtml(s.shared_from_name || '교차출제')}</span>` : '';
            const retryLabel = hasPendingWrong ? '🎯 다시 풀고 별 받기' : '📱 다시 풀기';
            return `
                <article class="archive-item">
                    <div>
                        <div class="archive-meta">
                            <span>${metaText} ${sharePill}</span>
                            <span>${doneText}</span>
                        </div>
                        <h3 class="archive-title">${escapeHtml(s.title)}</h3>
                    </div>
                    <div class="archive-actions">
                        <a href="/study/sheet/${s.id}" class="study-link-btn study-btn-secondary">${retryLabel}</a>
                        <a href="/study/sheet/${s.id}?print=1" class="study-link-btn study-btn-outline">🖨️ A4 인쇄</a>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderDailyTheme(dt, deps) {
        const { state } = deps;
        const banner = document.getElementById('dailyThemeBanner');
        const titleEl = document.getElementById('dailyThemeTitle');
        const statusEl = document.getElementById('dailyThemeStatus');
        if (!dt || !dt.theme) return;
        state.selectedTheme = dt.theme;
        if (titleEl) {
            titleEl.textContent = `${dt.emoji || '🌟'} ${dt.theme}`;
        }
        if (banner) {
            banner.classList.toggle('is-carried', Boolean(dt.carriedOver));
            banner.classList.toggle('is-completed', Boolean(dt.completedToday));
        }
        if (statusEl) {
            if (dt.completedToday) {
                statusEl.textContent = '오늘 주제 완료! ✅ (추가 학습지도 계속 풀 수 있어요)';
            } else if (dt.carriedOver) {
                statusEl.textContent = '어제 안 풀어서 오늘로 이어졌어요! 오늘 꼭 풀어볼까요?';
            } else {
                statusEl.textContent = '매일 새로운 주제 1가지가 자동으로 정해져요';
            }
        }
    }

    window.StudyDashboardViews = {
        renderLevels,
        handleLevelAdjust,
        renderWrongReviewSummary,
        renderArchive,
        renderDailyTheme
    };
})();
