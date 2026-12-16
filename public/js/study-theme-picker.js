/**
 * ==============================================================================
 * 어린이 학습실 과목별 카테고리 카드 선택 · 오늘추천 배지 · 랜덤 뽑기 모듈
 * (study-theme-picker.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 유아 친화적 한국어 | [규칙 3] 500줄 이하 모듈화
 * [규칙 6] 360px 모바일~태블릿 가로/세로 터치 무결성 (classList.toggle)
 * ==============================================================================
 */
(function () {
    'use strict';

    let rollingTimer = null;

    function esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function parseThemeEntry(entry) {
        const value = String(Array.isArray(entry) ? entry[0] : (entry?.theme || entry || '')).trim();
        const rawLabel = String(Array.isArray(entry) ? (entry[1] || entry[0]) : (entry?.label || value)).trim();
        const firstSpace = rawLabel.indexOf(' ');
        if (firstSpace > 0 && firstSpace <= 6) {
            return {
                value,
                emoji: rawLabel.slice(0, firstSpace).trim() || '🌟',
                label: rawLabel.slice(firstSpace + 1).trim() || value
            };
        }
        return { value, emoji: '🌟', label: rawLabel || value };
    }

    function getSubjectEntries(subject) {
        const map = window.StudySubjectsData?.SUBJECT_THEMES || {};
        const list = Array.isArray(map[subject]) && map[subject].length
            ? map[subject]
            : (map.korean || [['동물 친구', '🐾 동물 친구']]);
        return list.map(parseThemeEntry);
    }

    function getSubjectRec(subjectThemes, subject) {
        return subjectThemes?.bySubject?.[subject] || null;
    }

    function getCompletedSets(subjectThemes, subject) {
        const comp = subjectThemes?.completedBySubject?.[subject] || { today: [], recent: [] };
        return {
            today: new Set(Array.isArray(comp.today) ? comp.today : []),
            recent: new Set(Array.isArray(comp.recent) ? comp.recent : [])
        };
    }

    function updateActiveCardUi(selectedTheme) {
        const group = document.getElementById('themePillsGroup');
        if (!group) return;
        group.querySelectorAll('.theme-card-btn').forEach((btn) => {
            const isSel = btn.dataset.theme === selectedTheme;
            btn.classList.toggle('active', isSel);
            btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
        });
    }

    function renderDailySummary(subject, rec) {
        const banner = document.getElementById('dailyThemeBanner');
        const titleEl = document.getElementById('dailyThemeTitle');
        const statusEl = document.getElementById('dailyThemeStatus');
        const kickerEl = document.getElementById('dailyThemeKicker');
        if (!banner || !rec) return;

        banner.classList.toggle('is-carried', Boolean(rec.carriedOver));
        banner.classList.toggle('is-completed', Boolean(rec.completedToday));

        if (kickerEl) {
            if (rec.completedToday) kickerEl.textContent = '✅ 오늘추천 완료';
            else if (rec.carriedOver) kickerEl.textContent = '🔄 이어서 도전';
            else kickerEl.textContent = '⭐ 오늘추천';
        }
        if (titleEl) {
            titleEl.textContent = `${rec.emoji || '🌟'} ${rec.theme}`;
        }
        if (statusEl) {
            if (rec.completedToday) {
                statusEl.textContent = '오늘추천 완료! 다른 카테고리도 자유롭게 골라 보세요 🌟';
            } else if (rec.carriedOver) {
                statusEl.textContent = '어제 안 푼 추천 주제예요! 완료하면 포켓몬 보너스 +15 XP!';
            } else {
                statusEl.textContent = '완료하면 단짝 포켓몬 보너스 +15 XP! (원하는 주제를 골라도 돼요)';
            }
        }
    }

    function render({ subject, subjectThemes, selectedTheme, keepSelected = false }) {
        const group = document.getElementById('themePillsGroup');
        if (!group) return selectedTheme || '동물 친구';

        const entries = getSubjectEntries(subject);
        const rec = getSubjectRec(subjectThemes, subject);
        const comp = getCompletedSets(subjectThemes, subject);

        let nextTheme = selectedTheme;
        const hasCurrent = entries.some((e) => e.value === nextTheme);
        if (!keepSelected || !hasCurrent) {
            if (rec?.theme && entries.some((e) => e.value === rec.theme)) {
                nextTheme = rec.theme;
            } else {
                nextTheme = entries[0]?.value || '동물 친구';
            }
        }

        renderDailySummary(subject, rec || {
            theme: entries[0]?.value || '동물 친구',
            emoji: entries[0]?.emoji || '🌟',
            completedToday: false,
            carriedOver: false
        });

        group.innerHTML = entries.map((item) => {
            const isRec = Boolean(rec && rec.theme === item.value);
            const isDoneToday = comp.today.has(item.value) || (isRec && rec.completedToday);
            const isDoneRecent = comp.recent.has(item.value);
            const isSel = item.value === nextTheme;

            let badgeHtml = '';
            if (isRec && rec.completedToday) {
                badgeHtml = '<span class="theme-card-badge is-done">✅ 오늘완료</span>';
            } else if (isRec && rec.carriedOver) {
                badgeHtml = '<span class="theme-card-badge is-carried">🔄 이어서</span>';
            } else if (isRec) {
                badgeHtml = '<span class="theme-card-badge is-rec">⭐ 오늘추천</span>';
            } else if (isDoneToday) {
                badgeHtml = '<span class="theme-card-badge is-done">✅ 오늘완료</span>';
            } else if (isDoneRecent) {
                badgeHtml = '<span class="theme-card-badge is-recent">✓ 풀었어요</span>';
            }

            const cls = [
                'theme-card-btn',
                isSel ? 'active' : '',
                isRec ? 'is-recommended' : '',
                isDoneToday ? 'is-completed-today' : ''
            ].filter(Boolean).join(' ');

            return `
                <button type="button" class="${cls}" data-theme="${esc(item.value)}" aria-pressed="${isSel ? 'true' : 'false'}">
                    ${badgeHtml}
                    <span class="theme-card-emoji" aria-hidden="true">${esc(item.emoji)}</span>
                    <span class="theme-card-label">${esc(item.label)}</span>
                </button>
            `;
        }).join('');

        return nextTheme;
    }

    function bindEvents({ getSubject, getSelectedTheme, onSelect, showToast }) {
        const group = document.getElementById('themePillsGroup');
        if (group) {
            group.addEventListener('click', (e) => {
                const btn = e.target.closest('.theme-card-btn');
                if (!btn) return;
                const theme = btn.dataset.theme;
                if (!theme) return;
                clearInterval(rollingTimer);
                rollingTimer = null;
                const customInput = document.getElementById('customThemeInput');
                if (customInput) customInput.value = '';
                updateActiveCardUi(theme);
                window.StudyFx?.tap?.();
                if (typeof onSelect === 'function') onSelect(theme, true);
            });
        }

        const banner = document.getElementById('dailyThemeBanner');
        if (banner) {
            banner.addEventListener('click', (e) => {
                if (e.target.closest('#btnRandomTheme')) return;
                const recBtn = document.querySelector('#themePillsGroup .theme-card-btn.is-recommended');
                if (!recBtn) return;
                recBtn.click();
            });
        }

        const randomBtn = document.getElementById('btnRandomTheme');
        if (randomBtn) {
            randomBtn.addEventListener('click', () => {
                const subject = typeof getSubject === 'function' ? getSubject() : 'korean';
                const entries = getSubjectEntries(subject);
                if (!entries.length) return;
                clearInterval(rollingTimer);

                const cur = typeof getSelectedTheme === 'function' ? getSelectedTheme() : '';
                const pool = entries.length > 1 ? entries.filter((e) => e.value !== cur) : entries;
                const picked = pool[Math.floor(Math.random() * pool.length)] || entries[0];

                let step = 0;
                const maxSteps = 5;
                randomBtn.disabled = true;
                window.StudyFx?.tap?.();

                rollingTimer = setInterval(() => {
                    step += 1;
                    if (step < maxSteps) {
                        const preview = entries[Math.floor(Math.random() * entries.length)];
                        updateActiveCardUi(preview.value);
                    } else {
                        clearInterval(rollingTimer);
                        rollingTimer = null;
                        randomBtn.disabled = false;
                        const customInput = document.getElementById('customThemeInput');
                        if (customInput) customInput.value = '';
                        updateActiveCardUi(picked.value);
                        if (typeof onSelect === 'function') onSelect(picked.value, true);
                        if (typeof showToast === 'function') {
                            showToast(`🎲 '${picked.emoji} ${picked.label}' 주제가 뽑혔어요!`);
                        }
                    }
                }, 65);
            });
        }
    }

    window.StudyThemePicker = {
        render,
        updateActiveCardUi,
        bindEvents
    };
})();
