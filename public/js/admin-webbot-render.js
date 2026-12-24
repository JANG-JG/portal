/**
 * 🤖 JG 관리자 센터 - 한국형 표적 웹봇(WebBot) 테이블·로그 렌더링 모듈 (admin-webbot-render.js)
 */
(function () {
    'use strict';

    function safeHttpUrl(raw) {
        try {
            const u = new URL(String(raw || '').trim());
            return (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : null;
        } catch (_) {
            return null;
        }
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

    function renderSeedsTable(seeds, callbacks = {}) {
        const { triggerWebBotCrawl, populateSeedFormForEdit, refreshAll } = callbacks;
        const tbody = document.getElementById('adminWebBotSeedsBody');
        if (!tbody) return;
        tbody.replaceChildren();

        if (!seeds.length) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.style.cssText = 'text-align:center;padding:1rem;color:#64748b;';
            td.textContent = '등록된 관심 시드가 없습니다. 위 입력창에서 RSS 주소를 추가해 주세요.';
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }

        seeds.forEach((seed) => {
            const tr = document.createElement('tr');
            const th = document.createElement('th');
            th.scope = 'row';
            const titleLine = document.createElement('div');
            titleLine.textContent = `${seed.enabled ? '🟢' : '⚪'} [${seed.category || '정보'}] ${seed.label}`;
            const urlLink = document.createElement('a');
            const safe = safeHttpUrl(seed.url);
            urlLink.href = safe || '#';
            if (safe) {
                urlLink.target = '_blank';
                urlLink.rel = 'noopener noreferrer';
            }
            urlLink.className = 'jg-url-code';
            urlLink.style.cssText = 'display:block;font-size:0.75rem;font-weight:500;color:#2563eb;margin-top:2px;';
            urlLink.textContent = seed.url;
            th.append(titleLine, urlLink);

            const tdPlan = document.createElement('td');
            const hrs = Math.round(((seed.interval_min || 240) / 60) * 10) / 10;
            tdPlan.textContent = `${String(seed.seed_type || 'rss').toUpperCase()} · ${hrs}시간 주기 (누적 ${seed.items_collected || 0}건)`;

            const tdStatus = document.createElement('td');
            const stText = seed.last_status || '대기 중';
            tdStatus.textContent = `${stText} · ${formatKoTime(seed.last_crawled_at)}`;
            if (stText.includes('실패')) tdStatus.style.color = '#dc2626';

            const tdAct = document.createElement('td');
            const actWrap = document.createElement('div');
            actWrap.className = 'jg-row-actions';

            const mkBtn = (txt, aria, onClick, danger = false) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'btn-admin btn-admin-outline btn-admin-sm';
                if (danger) b.style.color = '#dc2626';
                b.textContent = txt;
                if (aria) b.ariaLabel = aria;
                b.addEventListener('click', onClick);
                return b;
            };

            const runBtn = mkBtn('⚡ 수집', `${seed.label} 지금 수집`, () => triggerWebBotCrawl && triggerWebBotCrawl(seed.id, runBtn));
            const togBtn = mkBtn(seed.enabled ? '일시정지' : '켜기', `${seed.label} 활성 전환`, async () => {
                await fetch(`/api/admin/search/webbot/seeds/${encodeURIComponent(seed.id)}/toggle`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ enabled: !seed.enabled })
                });
                if (refreshAll) refreshAll();
            });
            const editBtn = mkBtn('수정', `${seed.label} 수정`, () => populateSeedFormForEdit && populateSeedFormForEdit(seed));
            const delBtn = mkBtn('삭제', `${seed.label} 시드 삭제`, async () => {
                if (!confirm(`'${seed.label}' 시드를 삭제할까요? (기존 색인 문서는 유지됩니다)`)) return;
                await fetch(`/api/admin/search/webbot/seeds/${encodeURIComponent(seed.id)}`, {
                    method: 'DELETE',
                    credentials: 'include'
                });
                if (refreshAll) refreshAll();
            }, true);

            actWrap.append(runBtn, togBtn, editBtn, delBtn);
            tdAct.appendChild(actWrap);
            tr.append(th, tdPlan, tdStatus, tdAct);
            tbody.appendChild(tr);
        });
    }

    function renderRecentDocsTable(docs, callbacks = {}) {
        const { refreshAll } = callbacks;
        const tbody = document.getElementById('adminWebBotDocsBody');
        if (!tbody) return;
        tbody.replaceChildren();

        if (!docs.length) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.style.cssText = 'text-align:center;padding:1rem;color:#64748b;';
            td.textContent = '아직 수집된 문서가 없습니다. 위 [⚡ 지금 즉시 수집 실행] 버튼을 눌러보세요.';
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }

        docs.forEach((doc) => {
            const tr = document.createElement('tr');
            const th = document.createElement('th');
            th.scope = 'row';
            const a = document.createElement('a');
            const safe = safeHttpUrl(doc.url);
            a.href = safe || '#';
            if (safe) {
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
            }
            a.style.cssText = 'color:#0f172a;text-decoration:none;font-weight:700;';
            a.textContent = doc.title || doc.url;
            th.appendChild(a);
            if (doc.snippet) {
                const sub = document.createElement('div');
                sub.style.cssText = 'font-size:0.75rem;font-weight:400;color:#64748b;margin-top:3px;';
                sub.textContent = String(doc.snippet).slice(0, 90);
                th.appendChild(sub);
            }

            const tdSrc = document.createElement('td');
            tdSrc.textContent = `${doc.site_name || '외부 문서'} · ${doc.og_image ? '🖼️ 썸네일 있음' : '텍스트'}`;

            const tdTime = document.createElement('td');
            tdTime.textContent = formatKoTime(doc.crawled_at);

            const tdAct = document.createElement('td');
            const actWrap = document.createElement('div');
            actWrap.className = 'jg-row-actions';
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn-admin btn-admin-outline btn-admin-sm';
            delBtn.style.color = '#dc2626';
            delBtn.textContent = '삭제';
            delBtn.ariaLabel = `${doc.title || '문서'} 색인에서 삭제`;
            delBtn.addEventListener('click', async () => {
                await fetch(`/api/admin/search/webbot/documents/${encodeURIComponent(doc.id)}`, {
                    method: 'DELETE',
                    credentials: 'include'
                });
                if (refreshAll) refreshAll();
            });
            actWrap.appendChild(delBtn);
            tdAct.appendChild(actWrap);

            tr.append(th, tdSrc, tdTime, tdAct);
            tbody.appendChild(tr);
        });
    }

    function renderCrawlLogs(logs, liveReader = null) {
        const ul = document.getElementById('adminWebBotLogsList');
        if (!ul) return;
        ul.replaceChildren();

        if (liveReader) {
            const statLi = document.createElement('li');
            statLi.style.fontWeight = '700';
            statLi.style.color = '#0f766e';
            statLi.textContent = `⚡ 즉석 AI 읽기 ${liveReader.liveReads || 0}건 (캐시 히트 ${liveReader.liveCacheHits || 0}건 · 폴백 ${liveReader.liveFallbacks || 0}건 · 위키 초안 ${liveReader.wikiDrafts || 0}건 · 단기캐시 ${liveReader.cacheSize || 0}건)`;
            ul.appendChild(statLi);

            (liveReader.recentLogs || []).slice(0, 6).forEach((l) => {
                const li = document.createElement('li');
                const icon = l.status === 'ok' ? (l.cached ? '⚡' : '🌐') : (l.status === 'fallback' ? '↩️' : '⚠️');
                const modeLabel = l.mode === 'wiki_draft' ? '위키초안' : (l.mode === 'briefing' ? '검색요약' : 'AI대화');
                li.textContent = `${icon} [${formatKoTime(l.time)}] [${modeLabel}] ${l.title || l.url}${l.reason ? ` (${l.reason})` : ''}`;
                ul.appendChild(li);
            });
        }

        if (!logs.length && (!liveReader || !(liveReader.recentLogs || []).length)) {
            const li = document.createElement('li');
            li.textContent = '최근 수집 이벤트가 아직 없습니다. (30분 주기로 자동 순회합니다)';
            ul.appendChild(li);
            return;
        }
        logs.forEach((log) => {
            const li = document.createElement('li');
            li.textContent = `${log.status === 'error' ? '❌' : '✅'} [${formatKoTime(log.time)}] ${log.seedLabel} — ${log.message}`;
            ul.appendChild(li);
        });
    }

    window.AdminWebBotRender = {
        safeHttpUrl,
        formatKoTime,
        renderSeedsTable,
        renderRecentDocsTable,
        renderCrawlLogs
    };
})();
