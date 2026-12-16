/**
 * 🎯 JG 관리자 센터 - 웹봇 간편 자동 수집 UI 모듈 (admin-webbot-topics.js)
 * - 1) 관심 분야 원클릭 스위치
 * - 2) 관심 키워드 자동 수집 CRUD + 즉시 수집
 * - 3) 검색 시 자동 축적 ON/OFF 토글
 */
(function () {
    'use strict';

    let latestAutoLearnEnabled = true;
    let eventsBound = false;

    function setLiveMsg(msg, isError = false) {
        const box = document.getElementById('adminWebBotStatusLive');
        if (!box) return;
        box.textContent = msg || '';
        box.style.background = isError ? '#fef2f2' : '#eff6ff';
        box.style.borderColor = isError ? '#fecaca' : '#bfdbfe';
        box.style.color = isError ? '#b91c1c' : '#1e40af';
    }

    function refreshAll() {
        if (typeof window.loadAdminSearchStatus === 'function') window.loadAdminSearchStatus();
    }

    function formatKoTime(ts) {
        if (!ts) return '수집 전';
        try {
            return new Date(Number(ts)).toLocaleString('ko-KR', {
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
            });
        } catch (_) {
            return '-';
        }
    }

    function renderTopicPacks(packs) {
        const grid = document.getElementById('adminWebBotTopicPacks');
        if (!grid) return;
        grid.replaceChildren();

        (packs || []).forEach((pack) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jg-wb-topic-chip';
            btn.setAttribute('aria-pressed', pack.enabled ? 'true' : 'false');
            if (pack.enabled) btn.classList.add('is-active');

            const title = document.createElement('span');
            title.className = 'jg-wb-topic-chip-title';
            title.textContent = `${pack.enabled ? '🟢 ' : '⚪ '}${pack.label}`;

            const desc = document.createElement('span');
            desc.className = 'jg-wb-topic-chip-desc';
            desc.textContent = pack.enabled
                ? `${pack.desc} · 누적 ${pack.itemsCollected || 0}건`
                : pack.desc;

            btn.append(title, desc);
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const res = await fetch('/api/admin/search/webbot/topics/toggle', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ topicId: pack.id, enabled: !pack.enabled })
                    });
                    const data = await res.json();
                    setLiveMsg(data.message || '관심 분야 설정을 변경했습니다.', !data.success);
                    refreshAll();
                } catch (_) {
                    setLiveMsg('관심 분야 변경 중 통신 오류가 발생했습니다.', true);
                } finally {
                    btn.disabled = false;
                }
            });
            grid.appendChild(btn);
        });
    }

    function renderKeywordsList(keywords) {
        const list = document.getElementById('adminWebBotKeywordsList');
        if (!list) return;
        list.replaceChildren();

        if (!Array.isArray(keywords) || keywords.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'jg-wb-kw-empty';
            empty.textContent = '등록된 관심 키워드가 없습니다. 위 입력창에 관심 주제를 추가해 보세요.';
            list.appendChild(empty);
            return;
        }

        keywords.forEach((kw) => {
            const row = document.createElement('div');
            row.className = 'jg-wb-kw-item';

            const info = document.createElement('div');
            info.className = 'jg-wb-kw-info';

            const name = document.createElement('div');
            name.className = 'jg-wb-kw-name';
            name.textContent = `${kw.enabled ? '🟢' : '⚪'} ${kw.keyword}`;

            const meta = document.createElement('div');
            meta.className = 'jg-wb-kw-meta';
            meta.textContent = `${kw.last_status || '대기 중'} · ${formatKoTime(kw.last_crawled_at)} · 누적 ${kw.items_collected || 0}건`;

            info.append(name, meta);

            const acts = document.createElement('div');
            acts.className = 'jg-wb-kw-actions';

            const mkBtn = (txt, onClick, danger = false) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'btn-admin btn-admin-outline btn-admin-sm';
                if (danger) {
                    b.style.color = '#dc2626';
                    b.style.borderColor = '#fecaca';
                }
                b.textContent = txt;
                b.addEventListener('click', () => onClick(b));
                return b;
            };

            acts.append(
                mkBtn('⚡ 수집', async (b) => {
                    b.disabled = true;
                    setLiveMsg(`'${kw.keyword}' 최신 문서를 수집하고 있습니다...`);
                    try {
                        const res = await fetch(`/api/admin/search/webbot/keywords/${kw.id}/crawl`, {
                            method: 'POST',
                            credentials: 'include'
                        });
                        const data = await res.json();
                        setLiveMsg(data.message || '키워드 수집을 완료했습니다.', !data.success);
                        refreshAll();
                    } catch (_) {
                        setLiveMsg('키워드 수집 중 통신 오류가 발생했습니다.', true);
                    } finally {
                        b.disabled = false;
                    }
                }),
                mkBtn(kw.enabled ? '끄기' : '켜기', async (b) => {
                    b.disabled = true;
                    try {
                        const res = await fetch(`/api/admin/search/webbot/keywords/${kw.id}/toggle`, {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            credentials: 'include',
                            body: JSON.stringify({ enabled: !kw.enabled })
                        });
                        const data = await res.json();
                        setLiveMsg(data.message || '상태를 변경했습니다.', !data.success);
                        refreshAll();
                    } finally {
                        b.disabled = false;
                    }
                }),
                mkBtn('삭제', async (b) => {
                    b.disabled = true;
                    try {
                        const res = await fetch(`/api/admin/search/webbot/keywords/${kw.id}`, {
                            method: 'DELETE',
                            credentials: 'include'
                        });
                        const data = await res.json();
                        setLiveMsg(data.message || '삭제했습니다.', !data.success);
                        refreshAll();
                    } finally {
                        b.disabled = false;
                    }
                }, true)
            );

            row.append(info, acts);
            list.appendChild(row);
        });
    }

    function renderAutoLearn(autoLearn) {
        latestAutoLearnEnabled = autoLearn?.enabled !== false;
        const btn = document.getElementById('btnWebBotAutoLearnToggle');
        if (btn) {
            btn.textContent = latestAutoLearnEnabled ? '🟢 자동 축적 켜짐' : '⚪ 자동 축적 꺼짐';
        }
        const meta = document.getElementById('adminWebBotAutoLearnMeta');
        if (meta) {
            const saved = Number(autoLearn?.sessionSaved || 0);
            const depth = Number(autoLearn?.queueDepth || 0);
            meta.textContent = `포털에서 검색할 때 상위 웹·블로그 문서를 조용히 색인합니다. (민감 검색어 자동 제외 · 현재 세션 ${saved}건 축적 · 대기 ${depth}건)`;
        }
    }

    function bindTopicEventsOnce() {
        if (eventsBound) return;
        const form = document.getElementById('adminWebBotKeywordForm');
        const input = document.getElementById('adminWebBotKeywordInput');
        const submitBtn = document.getElementById('adminWebBotKeywordSubmit');
        const autoBtn = document.getElementById('btnWebBotAutoLearnToggle');
        if (!form || !input) return;
        eventsBound = true;

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const kw = input.value.trim();
            if (kw.length < 2) {
                setLiveMsg('관심 키워드는 2자 이상 입력해 주세요.', true);
                input.focus();
                return;
            }
            if (submitBtn) submitBtn.disabled = true;
            try {
                const res = await fetch('/api/admin/search/webbot/keywords', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ keyword: kw })
                });
                const data = await res.json();
                setLiveMsg(data.message || '키워드를 등록했습니다.', !data.success);
                if (data.success) {
                    input.value = '';
                    refreshAll();
                }
            } catch (_) {
                setLiveMsg('키워드 등록 중 통신 오류가 발생했습니다.', true);
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });

        autoBtn?.addEventListener('click', async () => {
            autoBtn.disabled = true;
            try {
                const res = await fetch('/api/admin/search/webbot/auto-learn', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ enabled: !latestAutoLearnEnabled })
                });
                const data = await res.json();
                setLiveMsg(data.message || '자동 축적 설정을 변경했습니다.', !data.success);
                refreshAll();
            } catch (_) {
                setLiveMsg('자동 축적 설정 변경 중 통신 오류가 발생했습니다.', true);
            } finally {
                autoBtn.disabled = false;
            }
        });
    }

    window.renderWebBotTopicsSection = function (topics) {
        bindTopicEventsOnce();
        if (!topics) return;
        renderTopicPacks(topics.packs || []);
        renderKeywordsList(topics.keywords || []);
        renderAutoLearn(topics.autoLearn || {});
    };
})();
