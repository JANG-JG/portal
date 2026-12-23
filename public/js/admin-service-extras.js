/**
 * JG Portal 통합 관리자 센터 - 서비스 누락 기능 통합 로더 (3단계)
 * admin-service-extras.js
 * - 건강 관리: 약 챙겨먹기 · 병원 일정 · 아이 체온/해열제 (subpane-blood-care)
 * - 가족 사진첩: 외장 SSD · 로컬 핫 캐시 · HD 화질 백필 (subpane-album-storage)
 * - 뉴스·날씨 브리핑: 날씨 캐시 신선도 · 수동 갱신 · 포털 랭킹 (subpane-news-weather)
 */
(function () {
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(v) : String(v ?? ''));
    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    // =========================================================================
    // 1. 건강 관리: 약 챙겨먹기 · 병원 일정 · 아이 체온/해열제
    // =========================================================================
    async function loadBloodCareSummary() {
        try {
            const res = await fetch('/api/admin/blood/care-summary', { credentials: 'same-origin' });
            const data = await res.json();
            if (!data.success) throw new Error(data.message || '조회 실패');

            const st = data.stats || {};
            setText('bloodCareActiveMeds', `${st.activeMeds || 0}종`);
            setText('bloodCareTodayTaken', `${st.todayTakenCount || 0}건`);
            setText('bloodCareRefillWarn', `${st.refillWarnings || 0}건`);
            setText('bloodCareUpcomingHosp', `${st.upcomingHospitals || 0}건`);

            const medBody = document.getElementById('bloodCareMedsBody');
            if (medBody) {
                const meds = data.medications || [];
                const takenSet = new Set((data.todayMedLogs || []).filter(l => l.status === 'taken').map(l => l.medication_id));
                medBody.innerHTML = meds.length ? meds.map((m) => {
                    const takenBadge = takenSet.has(m.id)
                        ? '<span class="badge-online">약 먹었어요 ✅</span>'
                        : '<span class="badge-admin-chip">오늘 미체크</span>';
                    const remainText = m.remain_count !== null && m.remain_count !== undefined
                        ? `${m.remain_count}회분${Number(m.remain_count) <= Number(m.refill_warn_threshold || 3) ? ' ⚠️' : ''}`
                        : '-';
                    return `<tr>
                        <td><strong>${esc(m.target_label || '본인')}</strong></td>
                        <td>${esc(m.med_name)} ${m.is_bp_related ? '<span class="badge-admin-chip">혈압약</span>' : ''}</td>
                        <td style="font-size:0.82rem; color:#64748b;">${esc(m.dosage_note || '-')}</td>
                        <td>${remainText}</td>
                        <td>${takenBadge}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#64748b;">등록된 약 복용 일정이 없습니다.</td></tr>';
            }

            const hospBody = document.getElementById('bloodCareHospBody');
            if (hospBody) {
                const visits = data.hospitalVisits || [];
                hospBody.innerHTML = visits.length ? visits.map((v) => {
                    const isUpcoming = v.next_visit_date && v.next_visit_date >= data.today;
                    return `<tr>
                        <td>${esc(v.target_label || '본인')}</td>
                        <td><strong>${esc(v.hospital_name || '-')}</strong> <span style="font-size:0.8rem; color:#64748b;">${esc(v.department || '')}</span></td>
                        <td>${esc(v.visit_date || '-')}</td>
                        <td>${v.next_visit_date ? (isUpcoming ? `<span class="badge-online">${esc(v.next_visit_date)}</span>` : esc(v.next_visit_date)) : '-'}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="4" style="text-align:center; padding:1rem; color:#64748b;">등록된 병원 진료 일정이 없습니다.</td></tr>';
            }

            const childWrap = document.getElementById('bloodCareChildBadges');
            if (childWrap) {
                const kids = data.childProfiles || [];
                childWrap.innerHTML = kids.length
                    ? kids.map((c) => `<span class="badge-admin-chip">🧒 ${esc(c.child_label)}: <strong>${Number(c.weight_kg || 0)}kg</strong></span>`).join('')
                    : '<span style="font-size:0.82rem; color:#64748b;">등록된 아이 체중 프로필이 없습니다.</span>';
            }

            const feverBody = document.getElementById('bloodCareFeverBody');
            if (feverBody) {
                const logs = data.feverLogs || [];
                feverBody.innerHTML = logs.length ? logs.map((f) => `<tr>
                    <td style="font-size:0.82rem;">${esc((f.taken_at || '').replace('T', ' ').slice(0, 16))}</td>
                    <td><strong>${esc(f.child_label)}</strong></td>
                    <td>${f.fever_temp != null ? `<strong>${Number(f.fever_temp).toFixed(1)}℃</strong>` : '-'}</td>
                    <td>${esc(f.drug_name || (f.drug_subtype === 'temp_only' ? '체온만 기록' : f.drug_subtype))}${f.dosage_ml ? ` (${Number(f.dosage_ml)}ml)` : ''}</td>
                    <td style="font-size:0.82rem; color:#64748b;">${esc(f.memo || '-')}</td>
                </tr>`).join('') : '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#64748b;">최근 아이 체온·해열제 기록이 없습니다.</td></tr>';
            }

            const aiBadge = document.getElementById('bloodAiReportSummaryBadge');
            if (aiBadge) {
                const total = Number(st.aiReportTotalCount || 0);
                const avgSec = st.aiReportAvgMs ? ` · 평균 ${(Number(st.aiReportAvgMs) / 1000).toFixed(1)}초` : '';
                aiBadge.textContent = `누적 ${total.toLocaleString()}건${avgSec}`;
            }

            const aiBody = document.getElementById('bloodAiReportsBody');
            if (aiBody) {
                const reports = Array.isArray(data.aiReports) ? data.aiReports : [];
                aiBody.innerHTML = reports.length ? reports.map((r) => {
                    const durText = r.duration_ms ? `${(Number(r.duration_ms) / 1000).toFixed(1)}초` : '-';
                    const engineLabel = r.engine === 'gemini' ? 'Gemini' : (r.engine === 'ollama' ? '로컬 Ollama' : esc(r.engine || '-'));
                    return `<tr>
                        <td style="font-size:0.82rem; white-space:nowrap;">${esc((r.created_at || '').replace('T', ' ').slice(0, 16))}</td>
                        <td><strong>${esc(r.user_id || '-')}</strong></td>
                        <td>${Number(r.period_days || 0)}일</td>
                        <td style="font-size:0.82rem;">${engineLabel} <span style="color:#64748b;">${esc(r.model_used || '')}</span></td>
                        <td style="font-size:0.82rem; white-space:nowrap;">${durText}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#64748b;">생성된 AI 건강 리포트 이력이 없습니다.</td></tr>';
            }
        } catch (err) {
            const medBody = document.getElementById('bloodCareMedsBody');
            if (medBody) medBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#ef4444;">현황을 불러오지 못했습니다.</td></tr>';
        }
    }

    // =========================================================================
    // 2. 가족 사진첩: 외장 SSD · 로컬 핫 캐시 · HD 화질 백필
    // =========================================================================
    async function loadAlbumStorageStatus() {
        const noticeEl = document.getElementById('albumStorageNotice');
        try {
            const res = await fetch('/api/admin/album/storage-status', { credentials: 'same-origin' });
            const data = await res.json();
            if (!data.albumReachable) {
                setText('albumSsdStatus', '⚪ 연결 대기');
                setText('albumCacheUsage', '-');
                setText('albumHdProgress', '-');
                setText('albumPendingOriginals', '-');
                if (noticeEl) noticeEl.textContent = data.message || '사진첩 서버 상태를 확인할 수 없습니다.';
                return;
            }

            const ext = data.externalHttps || {};
            const isReachable = Boolean(ext.reachable || ext.ok || ext.healthy);
            const isMounted = ext.mounted !== false;
            const latencyText = ext.latencyMs != null ? ` (${ext.latencyMs}ms)` : '';
            if (isReachable && isMounted) {
                setText('albumSsdStatus', `🟢 HP15 SSD 정상${latencyText}`);
            } else if (isReachable && !isMounted) {
                setText('albumSsdStatus', '🟠 에이전트 연결 · SSD 미마운트');
            } else {
                setText('albumSsdStatus', '🟡 오프라인 (로컬 모드)');
            }

            const cache = data.cache || {};
            const cacheMb = cache.totalMb ?? cache.usedMb ?? (cache.totalBytes ? (cache.totalBytes / (1024 * 1024)).toFixed(1) : '0.0');
            const cacheQuota = cache.maxMb ? ` / ${cache.maxMb}` : '';
            setText('albumCacheUsage', `${cacheMb}${cacheQuota} MB (${cache.fileCount ?? cache.count ?? 0}개)`);

            const th = data.thumbnails || {};
            setText('albumHdProgress', `${th.hdCount || 0} / ${th.totalPhotos || 0}장 (누락 ${th.missingHdCount || 0})`);
            setText('albumPendingOriginals', `${data.originalsLocalPending || 0}건`);

            if (noticeEl) {
                const ssdHost = data.externalSsd?.host || '192.168.50.75';
                const ssdDir = data.externalSsd?.dir || '-';
                if (isReachable && isMounted) {
                    noticeEl.textContent = `외장 SSD 에이전트(${ssdHost}) 정상 연결됨${latencyText} · 원본 경로: ${ssdDir}${th.prewarmRunning ? ' · HD 일괄 생성 진행 중' : ''}`;
                } else if (isReachable && !isMounted) {
                    noticeEl.textContent = `외장 SSD 에이전트(${ssdHost})는 응답 중이나 외장 SSD가 마운트되지 않았습니다. USB 연결 및 마운트 상태를 확인해 주세요.`;
                } else {
                    const reason = ext.error ? ` (${ext.error})` : '';
                    noticeEl.textContent = `외장 SSD(${ssdHost})가 오프라인 상태입니다${reason}. 사진첩은 로컬 썸네일·핫 캐시 모드로 안전하게 동작 중입니다.`;
                }
            }
        } catch (err) {
            if (noticeEl) noticeEl.textContent = '스토리지 상태를 불러오는 중 오류가 발생했습니다.';
        }
    }

    async function triggerAlbumHdBackfill() {
        const btn = document.getElementById('albumHdBackfillBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/admin/album/prewarm-hd', { method: 'POST', credentials: 'same-origin' });
            const data = await res.json();
            if (typeof showToast === 'function') {
                showToast(data.message || 'HD 화질 일괄 생성을 요청했습니다.', data.success ? 'success' : 'error');
            }
            await loadAlbumStorageStatus();
        } catch (err) {
            if (typeof showToast === 'function') showToast('HD 화질 생성 요청 중 오류가 발생했습니다.', 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // =========================================================================
    // 3. 뉴스·날씨 브리핑: 날씨 캐시 · 포털 랭킹
    // =========================================================================
    async function loadNewsWeatherOverview() {
        try {
            const res = await fetch('/api/admin/news/weather-overview', { credentials: 'same-origin' });
            const data = await res.json();
            if (!data.success) throw new Error(data.message || '조회 실패');

            const w = data.weather || {};
            const r = data.ranking || {};
            setText('newsWeatherCacheCount', `${w.totalCount || 0}건`);
            setText('newsWeatherLatestAt', (w.latestUpdatedAt || '-').slice(0, 16));
            setText('newsRankingTotal', `${r.totalCount || 0}건`);
            setText('newsBreakingHistoryCount', `${data.breakingTotal || 0}건`);

            const wBody = document.getElementById('newsWeatherCacheBody');
            if (wBody) {
                const items = w.items || [];
                wBody.innerHTML = items.length ? items.map((it) => `<tr>
                    <td><strong>${esc(it.city)}</strong></td>
                    <td>${esc(it.date || '-')}</td>
                    <td>${it.temp != null ? `${esc(it.temp)}℃` : '-'}</td>
                    <td>${esc(it.condition)}</td>
                    <td style="font-size:0.82rem; color:#64748b;">${esc((it.updatedAt || '').slice(0, 16))}</td>
                </tr>`).join('') : '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#64748b;">저장된 날씨 캐시가 없습니다.</td></tr>';
            }

            const rBody = document.getElementById('newsPortalRankingBody');
            if (rBody) {
                const items = r.items || [];
                rBody.innerHTML = items.length ? items.map((it) => `<tr>
                    <td><span class="badge-admin-chip">${esc(it.portal_name || '포털')} #${esc(it.rank_order || '-')}</span></td>
                    <td>${esc(it.title || '-')}</td>
                    <td style="font-size:0.82rem; color:#64748b;">${esc(it.media_name || '-')}</td>
                    <td style="font-size:0.82rem; color:#64748b;">${esc((it.created_at || '').slice(0, 16))}</td>
                </tr>`).join('') : '<tr><td colspan="4" style="text-align:center; padding:1rem; color:#64748b;">수집된 포털 랭킹 데이터가 없습니다.</td></tr>';
            }
        } catch (err) {
            const wBody = document.getElementById('newsWeatherCacheBody');
            if (wBody) wBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#ef4444;">날씨 캐시 현황을 불러오지 못했습니다.</td></tr>';
        }
    }

    async function triggerNewsWeatherRefresh() {
        const btn = document.getElementById('newsWeatherRefreshBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/admin/news/weather-refresh', { method: 'POST', credentials: 'same-origin' });
            const data = await res.json();
            if (typeof showToast === 'function') {
                showToast(data.message || '날씨 캐시를 갱신했습니다.', data.success ? 'success' : 'error');
            }
            await loadNewsWeatherOverview();
        } catch (err) {
            if (typeof showToast === 'function') showToast('날씨 갱신 요청 중 오류가 발생했습니다.', 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    window.loadBloodCareSummary = loadBloodCareSummary;
    window.loadAlbumStorageStatus = loadAlbumStorageStatus;
    window.triggerAlbumHdBackfill = triggerAlbumHdBackfill;
    window.loadNewsWeatherOverview = loadNewsWeatherOverview;
    window.triggerNewsWeatherRefresh = triggerNewsWeatherRefresh;
})();
