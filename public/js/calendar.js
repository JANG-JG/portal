        let currentYear = new Date().getFullYear();
        let currentMonth = new Date().getMonth(); // 0-indexed
        let selectedDateStr = formatLocalIsoDate(new Date());
        let allEvents = [];
        let currentUsername = '';
        let currentUserRole = '';

        const LAYER_PREFS_STORAGE_KEY = 'jg_calendar_layer_prefs_v1';
        let calendarLayers = [];
        let activeLayerMap = {};

        function loadLayerPrefs() {
            try {
                const raw = localStorage.getItem(LAYER_PREFS_STORAGE_KEY);
                if (!raw) return {};
                const parsed = JSON.parse(raw);
                return (parsed && typeof parsed === 'object') ? parsed : {};
            } catch (_) {
                return {};
            }
        }

        function saveLayerPrefs() {
            try {
                localStorage.setItem(LAYER_PREFS_STORAGE_KEY, JSON.stringify(activeLayerMap));
            } catch (_) {}
        }

        function initCalendarLayers(layers) {
            if (!Array.isArray(layers)) return;
            calendarLayers = layers;
            const saved = loadLayerPrefs();
            const nextMap = {};
            layers.forEach(layer => {
                if (!layer || !layer.key) return;
                if (typeof saved[layer.key] === 'boolean') {
                    nextMap[layer.key] = saved[layer.key];
                } else {
                    nextMap[layer.key] = layer.defaultOn !== false;
                }
            });
            activeLayerMap = nextMap;
        }

        function getEventSourceKey(ev) {
            if (ev && ev.source) return ev.source;
            const t = (ev && ev.type) ? String(ev.type) : '';
            if (t === 'holiday') return 'holiday';
            if (t.startsWith('hospital')) return 'hospital';
            if (t.startsWith('health')) return 'health';
            if (t.startsWith('outing')) return 'outing';
            if (t === 'wiki-dday') return 'wiki-dday';
            if (t === 'wiki-todo') return 'wiki-todo';
            if (t.startsWith('asset')) return 'asset';
            return 'personal';
        }

        function getVisibleEvents() {
            if (!Array.isArray(allEvents)) return [];
            if (!calendarLayers || calendarLayers.length === 0) return allEvents;
            return allEvents.filter(ev => activeLayerMap[getEventSourceKey(ev)] !== false);
        }

        function renderLayerBar() {
            const bar = document.getElementById('calendarLayerBar');
            if (!bar) return;
            if (!Array.isArray(calendarLayers) || calendarLayers.length <= 1) {
                bar.innerHTML = '';
                bar.style.display = 'none';
                return;
            }
            bar.style.display = '';
            bar.innerHTML = calendarLayers.map(layer => {
                const key = escapeHtml(layer.key);
                const isActive = activeLayerMap[layer.key] !== false;
                const dotColor = escapeHtml(layer.color || '#64748b');
                const label = escapeHtml(`${layer.icon || ''} ${layer.label || layer.key}`.trim());
                return `<button type="button" class="cal-layer-chip${isActive ? ' is-active' : ''}" data-layer="${key}" aria-pressed="${isActive ? 'true' : 'false'}" onclick="toggleCalendarLayer('${key}')"><span class="cal-layer-dot" style="background-color: ${dotColor};"></span><span>${label}</span></button>`;
            }).join('');
        }

        function toggleCalendarLayer(key) {
            if (!key) return;
            activeLayerMap[key] = activeLayerMap[key] === false;
            saveLayerPrefs();
            const bar = document.getElementById('calendarLayerBar');
            if (bar) {
                const btn = bar.querySelector(`[data-layer="${key}"]`);
                if (btn) {
                    const isOn = activeLayerMap[key] !== false;
                    btn.classList.toggle('is-active', isOn);
                    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
                } else {
                    renderLayerBar();
                }
            }
            renderCalendar();
            renderSelectedDateEvents();
        }

        // 3. 전체 일정 가져오기
        async function fetchEvents() {
            try {
                const res = await fetch('/api/calendar/events');
                const data = await res.json();
                if (data.success && Array.isArray(data.events)) {
                    allEvents = data.events;
                }
                if (data.success && Array.isArray(data.layers)) {
                    initCalendarLayers(data.layers);
                    renderLayerBar();
                }
                if (data.routineBriefingTimes && Array.isArray(data.routineBriefingTimes)) {
                    const badge = document.getElementById('calRoutineBadge');
                    if (badge) {
                        badge.textContent = `🔔 매일 브리핑: ${data.routineBriefingTimes.join(', ')}`;
                    }
                }
            } catch (e) {
                console.error('이벤트 로드 실패:', e);
            }
            renderCalendar();
            renderSelectedDateEvents();
        }

        function renderCalendar() {
            const grid = document.getElementById('calendarGrid');
            const monthDisplay = document.getElementById('calMonthDisplay');
            monthDisplay.textContent = `${currentYear}년 ${currentMonth + 1}월`;

            while (grid.children.length > 7) {
                grid.removeChild(grid.lastChild);
            }

            const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
            const lastDate = new Date(currentYear, currentMonth + 1, 0).getDate();
            const prevLastDate = new Date(currentYear, currentMonth, 0).getDate();

            const todayStr = formatLocalIsoDate(new Date());

            // 이전 달 날짜 채우기
            for (let i = firstDayIndex - 1; i >= 0; i--) {
                const d = prevLastDate - i;
                const cell = document.createElement('div');
                cell.className = 'cal-cell other-month';
                cell.innerHTML = `<span class="cal-date-num">${d}</span>`;
                grid.appendChild(cell);
            }

            // 이번 달 날짜 생성
            for (let day = 1; day <= lastDate; day++) {
                const cell = document.createElement('div');
                const dayOfWeek = (firstDayIndex + day - 1) % 7;
                const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                
                const dayEvents = getVisibleEvents().filter(ev => ev.date === dateStr);
                const hasHoliday = dayEvents.some(ev => ev.type === 'holiday');

                let cellClass = 'cal-cell';
                if (dayOfWeek === 0) cellClass += ' sun';
                if (dayOfWeek === 6) cellClass += ' sat';
                if (hasHoliday) cellClass += ' holiday';
                if (dateStr === todayStr) cellClass += ' today';
                if (dateStr === selectedDateStr) cellClass += ' selected';

                cell.className = cellClass;
                cell.setAttribute('data-date', dateStr);
                cell.onclick = () => selectDate(dateStr);

                let html = `<span class="cal-date-num">${day}</span>`;

                const MAX_VISIBLE_EVENTS = 2;
                const visibleEvents = dayEvents.slice(0, MAX_VISIBLE_EVENTS);
                const hiddenCount = dayEvents.length - MAX_VISIBLE_EVENTS;

                visibleEvents.forEach(ev => {
                    const compClass = ev.isCompleted ? 'completed' : '';
                    const allDayPrefix = ev.isAllDay ? '☀️ ' : (ev.time ? `${ev.time} ` : '');
                    const badgeText = `${allDayPrefix}${ev.title}`;
                    html += `<span class="event-badge ${compClass}" style="background-color: ${ev.color};" title="${escapeHtml(badgeText)}">${escapeHtml(badgeText)}</span>`;
                });

                if (hiddenCount > 0) {
                    html += `<span class="event-more-badge">+${hiddenCount}개</span>`;
                }

                cell.innerHTML = html;
                grid.appendChild(cell);
            }

            // 다음 달 잔여 셀 채우기
            const totalCells = firstDayIndex + lastDate;
            const remaining = (7 - (totalCells % 7)) % 7;
            for (let i = 1; i <= remaining; i++) {
                const cell = document.createElement('div');
                cell.className = 'cal-cell other-month';
                cell.innerHTML = `<span class="cal-date-num">${i}</span>`;
                grid.appendChild(cell);
            }
        }

        function selectDate(dateStr, openModalOnMobile = true) {
            selectedDateStr = dateStr;
            renderCalendar();
            renderSelectedDateEvents();
            if (openModalOnMobile && window.innerWidth <= 1023) {
                openMobileScheduleModal();
            }
        }

        function openMobileScheduleModal() {
            const card = document.getElementById('scheduleDetailCard');
            const backdrop = document.getElementById('scheduleModalBackdrop');
            if (card) card.classList.add('mobile-modal-open');
            if (backdrop) backdrop.classList.add('active');
        }

        let isDateSlideAnimating = false;

        function closeMobileScheduleModal() {
            const card = document.getElementById('scheduleDetailCard');
            const backdrop = document.getElementById('scheduleModalBackdrop');
            const body = document.getElementById('scheduleDetailBody');
            if (card) card.classList.remove('mobile-modal-open');
            if (backdrop) backdrop.classList.remove('active');
            if (body) {
                body.style.transition = '';
                body.style.transform = '';
                body.style.opacity = '';
            }
            isDateSlideAnimating = false;
            cancelEventForm();
        }

        function formatLocalIsoDate(dateObj) {
            const y = dateObj.getFullYear();
            const m = String(dateObj.getMonth() + 1).padStart(2, '0');
            const d = String(dateObj.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }

        // 날짜 슬라이드 애니메이션 (가족앨범 사진 변환 효과)
        function animateDateSlide(direction, fromDrag = false) {
            const body = document.getElementById('scheduleDetailBody');
            if (!body) {
                shiftSelectedDate(direction, false);
                return;
            }
            if (isDateSlideAnimating) return;
            isDateSlideAnimating = true;

            const exitX = direction > 0 ? '-100%' : '100%';
            const enterStartX = direction > 0 ? '100%' : '-100%';
            const exitDuration = fromDrag ? 160 : 180;

            body.style.transition = `transform ${exitDuration}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${exitDuration}ms ease`;
            body.style.transform = `translate3d(${exitX}, 0, 0)`;
            body.style.opacity = '0';

            setTimeout(() => {
                shiftSelectedDate(direction, false);

                body.style.transition = 'none';
                body.style.transform = `translate3d(${enterStartX}, 0, 0)`;
                body.style.opacity = '0';
                void body.offsetHeight; // Force reflow

                requestAnimationFrame(() => {
                    body.style.transition = 'transform 0.24s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.24s ease';
                    body.style.transform = 'translate3d(0, 0, 0)';
                    body.style.opacity = '1';

                    setTimeout(() => {
                        body.style.transition = '';
                        body.style.transform = '';
                        body.style.opacity = '';
                        isDateSlideAnimating = false;
                    }, 250);
                });
            }, exitDuration);
        }

        // 어제(-1) / 내일(+1) 날짜 이동 (모달 내 버튼 및 좌우 스와이프 연동)
        function shiftSelectedDate(offsetDays, withAnimation = false) {
            if (withAnimation) {
                animateDateSlide(offsetDays);
                return;
            }
            const [y, m, d] = selectedDateStr.split('-').map(Number);
            const target = new Date(y, m - 1, d + offsetDays);
            const nextDateStr = formatLocalIsoDate(target);

            currentYear = target.getFullYear();
            currentMonth = target.getMonth();
            selectedDateStr = nextDateStr;

            renderCalendar();
            renderSelectedDateEvents();
        }

        function renderSelectedDateEvents() {
            const display = document.getElementById('selectedDateDisplay');
            const subtext = document.getElementById('selectedDateSubtext');
            const list = document.getElementById('selectedDateEventsList');
            const dateInput = document.getElementById('inputEventDate');
            const prevBtn = document.getElementById('btnPrevDay');
            const nextBtn = document.getElementById('btnNextDay');

            const [y, m, d] = selectedDateStr.split('-').map(Number);
            const selDateObj = new Date(y, m - 1, d);
            const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
            const dowName = dayNames[selDateObj.getDay()];

            display.textContent = `${y}년 ${m}월 ${d}일 (${dowName}) 일정`;

            // 어제 / 내일 버튼 라벨에 날짜 표시
            if (prevBtn && nextBtn) {
                const prevObj = new Date(y, m - 1, d - 1);
                const nextObj = new Date(y, m - 1, d + 1);
                prevBtn.textContent = `‹ 어제 (${prevObj.getMonth() + 1}/${prevObj.getDate()})`;
                nextBtn.textContent = `내일 (${nextObj.getMonth() + 1}/${nextObj.getDate()}) ›`;
            }

            if (dateInput && !document.getElementById('editingEventId')?.value) {
                dateInput.value = selectedDateStr;
            }

            const dayEvents = getVisibleEvents().filter(ev => ev.date === selectedDateStr);
            if (subtext) {
                subtext.textContent = dayEvents.length > 0
                    ? `총 ${dayEvents.length}건의 일정이 있습니다.`
                    : '일정을 추가하거나 완료 체크하세요.';
            }

            if (dayEvents.length === 0) {
                list.innerHTML = `
                    <div style="text-align: center; padding: 2.2rem 1rem; color: #94a3b8; font-size: 0.85rem;">
                        <span style="font-size: 1.85rem; display: block; margin-bottom: 0.45rem;">🏖️</span>
                        등록된 일정이 없습니다. [+ 일정 추가]를 눌러 등록해보세요.
                    </div>
                `;
                return;
            }

            list.innerHTML = dayEvents.map(ev => {
                const isPersonal = ev.type === 'personal';
                const safeColor = /^#[0-9a-fA-F]{6}$/.test(String(ev.color || '')) ? ev.color : '#6366f1';

                // 시간 및 종일 태그
                const timeBadge = ev.isAllDay
                    ? `<span style="font-size:0.72rem; font-weight:800; background:#e0e7ff; color:#3730a3; padding:2px 6px; border-radius:4px; margin-right:0.35rem;">☀️ 종일</span>`
                    : (ev.time ? `<span style="font-size:0.75rem; font-weight:700; color:#475569; margin-right:0.35rem;">⏰ ${escapeHtml(ev.time)}</span>` : '');

                // 카테고리 & 가족 공유 태그
                const categoryBadge = ev.category ? `<span style="font-size:0.68rem; font-weight:700; background:${safeColor}15; color:${safeColor}; border:1px solid ${safeColor}40; padding:1px 5px; border-radius:3px; margin-right:0.35rem;">${escapeHtml(ev.category)}</span>` : '';
                const familyBadge = ev.isFamily ? `<span style="font-size:0.68rem; font-weight:700; background:#fdf2f8; color:#db2777; border:1px solid #fbcfe8; padding:1px 5px; border-radius:3px; margin-right:0.35rem;">👨‍👩‍👧‍👦 가족공유</span>` : '';

                // 알림 태그
                let notifyBadge = '';
                if (isPersonal && ev.notifyTiming && ev.notifyTiming !== 'none') {
                    const timingMap = {
                        'exact': ev.isAllDay ? '오전9시' : '정시',
                        '5m': '5분전',
                        '10m': '10분전',
                        '15m': '15분전',
                        '30m': '30분전',
                        '1h': '1시간전',
                        '1hour_before': '1시간전',
                        '2h': '2시간전',
                        '3h': '3시간전',
                        '1d': '1일전',
                        '2d': '2일전'
                    };
                    let tText = timingMap[ev.notifyTiming];
                    if (!tText) {
                        const mCustom = String(ev.notifyTiming).match(/^custom_([mhd]):(\d+)$/);
                        if (mCustom) {
                            const unitMap = { m: '분전', h: '시간전', d: '일전' };
                            tText = `${mCustom[2]}${unitMap[mCustom[1]] || '분전'}`;
                        } else if (String(ev.notifyTiming).startsWith('allday:')) {
                            const parts = ev.notifyTiming.split(':');
                            const dayPrefix = parts[1] === '0d' ? '당일' : `${parts[1].replace('d', '')}일전`;
                            const timeStr = parts.length >= 3 ? `${parts[2]}:${parts[3] || '00'}` : '09:00';
                            tText = `${dayPrefix} ${timeStr}`;
                        } else if (String(ev.notifyTiming).startsWith('at:')) {
                            const mAt = String(ev.notifyTiming).match(/^at:\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})$/);
                            tText = mAt ? `${Number(mAt[1])}/${Number(mAt[2])} ${mAt[3]}` : ev.notifyTiming;
                        } else {
                            tText = ev.notifyTiming;
                        }
                    }
                    notifyBadge = `<span style="font-size:0.68rem; color:#64748b; background:#f1f5f9; padding:1px 5px; border-radius:3px; margin-left:0.25rem;">🔔 ${escapeHtml(tText)} (${Number(ev.notifyRepeat) || 1}회)</span>`;
                }
                const memoStr = ev.memo ? `<div style="font-size:0.75rem; color:#64748b; margin-top:3px;">${escapeHtml(ev.memo)}</div>` : '';

                // 서비스 바로가기 또는 관리 버튼 생성 (본인 일정 또는 관리자만 수정/삭제 가능)
                let actionBtn = '';
                const canManage = isPersonal && (!ev.userId || ev.userId === currentUsername || currentUserRole === 'admin');
                if (canManage) {
                    actionBtn = `
                        <div style="display:flex; align-items:center; gap:0.3rem; flex-shrink:0;">
                            <button type="button" onclick="openEditEvent(${ev.dbId})" style="background:#eef2ff; border:1px solid #c7d2fe; color:#4f46e5; font-size:0.75rem; font-weight:700; cursor:pointer; padding:3px 7px; border-radius:4px;" title="일정 수정">✏️ 수정</button>
                            <button type="button" onclick="deleteEvent(${ev.dbId})" style="background:none; border:none; color:#ef4444; font-size:0.95rem; cursor:pointer; padding:0.2rem;" title="삭제">✕</button>
                        </div>
                    `;
                } else if (ev.type && ev.type.startsWith('hospital')) {
                    actionBtn = `<a href="https://blood.j-jg.cc/dashboard.html#hospital" target="_blank" style="font-size:0.75rem; color:#059669; font-weight:700; text-decoration:none; padding:2px 6px; background:#ecfdf5; border-radius:4px; flex-shrink:0;">병원·진료 →</a>`;
                } else if (ev.type && ev.type.startsWith('health')) {
                    actionBtn = `<a href="https://blood.j-jg.cc/dashboard.html" target="_blank" style="font-size:0.75rem; color:#e11d48; font-weight:700; text-decoration:none; padding:2px 6px; background:#fff1f2; border-radius:4px; flex-shrink:0;">건강관리 →</a>`;
                } else if (ev.actionUrl && /^https:\/\/|^\/(?!\/)/.test(String(ev.actionUrl))) {
                    const safeUrl = escapeHtml(ev.actionUrl);
                    const safeLabel = escapeHtml(ev.actionLabel || '바로가기 →');
                    actionBtn = `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="font-size:0.75rem; color:#334155; font-weight:700; text-decoration:none; padding:2px 6px; background:#f1f5f9; border:1px solid #e2e8f0; border-radius:4px; flex-shrink:0;">${safeLabel}</a>`;
                }

                // 대표 아이콘 결정
                let icon = '📌';
                if (ev.type === 'holiday') icon = '🚩';
                else if (ev.type === 'health-bp') icon = '❤️';
                else if (ev.type === 'health-med') icon = '💊';
                else if (ev.type && ev.type.startsWith('hospital')) icon = '🏥';
                else if (ev.type === 'outing-trip') icon = '🧳';
                else if (ev.type === 'outing-plan') icon = '🗺️';
                else if (ev.type === 'outing-visit') icon = '📍';
                else if (ev.type === 'wiki-dday') icon = '⏳';
                else if (ev.type === 'wiki-todo') icon = '✅';
                else if (ev.type === 'asset-dividend') icon = '💰';
                else if (ev.type === 'asset-earnings') icon = '📊';

                return `
                    <div class="event-item ${ev.isCompleted ? 'completed' : ''}">
                        <div style="display:flex; align-items:flex-start; gap:0.5rem; flex:1; min-width:0;">
                            ${isPersonal ? `
                                <input type="checkbox" ${ev.isCompleted ? 'checked' : ''} onchange="toggleEventComplete(${ev.dbId})" style="cursor:pointer; width:16px; height:16px; margin-top:2px;">
                            ` : `<span style="font-size:0.9rem; margin-top:2px;">${icon}</span>`}
                            <div style="flex:1; min-width:0;">
                                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px; margin-bottom:2px;">
                                    ${timeBadge}
                                    ${familyBadge}
                                    ${categoryBadge}
                                    ${notifyBadge}
                                </div>
                                <div style="font-size:0.85rem; font-weight:700; color:#0f172a; text-decoration:${ev.isCompleted ? 'line-through' : 'none'}; word-break:break-all;">
                                    ${escapeHtml(ev.title)}
                                </div>
                                ${memoStr}
                            </div>
                        </div>
                        ${actionBtn}
                    </div>
                `;
            }).join('');
        }
        function prevMonth() {
            currentMonth--;
            if (currentMonth < 0) {
                currentMonth = 11;
                currentYear--;
            }
            renderCalendar();
        }

        function nextMonth() {
            currentMonth++;
            if (currentMonth > 11) {
                currentMonth = 0;
                currentYear++;
            }
            renderCalendar();
        }

        function goToday() {
            const today = new Date();
            currentYear = today.getFullYear();
            currentMonth = today.getMonth();
            selectedDateStr = formatLocalIsoDate(today);
            renderCalendar();
            renderSelectedDateEvents();
        }

        function escapeHtml(str) {
            if (!str) return '';
            return String(str).replace(/[&<>"']/g, function(m) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
            });
        }


        // 모바일 상세 일정 모달 및 달력 좌우 스와이프 제스처 바인딩 (가족앨범 사진 변환 효과)
        function initScheduleModalSwipe() {
            const modalCard = document.getElementById('scheduleDetailCard');
            const body = document.getElementById('scheduleDetailBody');
            if (!modalCard) return;

            let startX = 0;
            let startY = 0;
            let currentDx = 0;
            let isTouching = false;
            let isHorizontalSwipe = false;
            let isDirectionLocked = false;
            let startTime = 0;

            modalCard.addEventListener('touchstart', (e) => {
                if (e.touches.length !== 1 || isDateSlideAnimating) return;

                // 입력 폼 컨트롤이나 링크/버튼, 등록 폼 내부 터치는 스와이프 제외
                if (e.target.closest('input, select, textarea, button, a, #addEventFormCard')) {
                    isTouching = false;
                    return;
                }

                startX = e.touches[0].clientX;
                startY = e.touches[0].clientY;
                currentDx = 0;
                isTouching = true;
                isHorizontalSwipe = false;
                isDirectionLocked = false;
                startTime = Date.now();

                if (body) {
                    body.style.transition = 'none';
                }
            }, { passive: true });

            modalCard.addEventListener('touchmove', (e) => {
                if (!isTouching || e.touches.length !== 1 || isDateSlideAnimating) return;

                const curX = e.touches[0].clientX;
                const curY = e.touches[0].clientY;
                const dx = curX - startX;
                const dy = curY - startY;

                // 방향 잠금 판정 (8px 이상 움직였을 때 한 번 결정)
                if (!isDirectionLocked) {
                    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
                        isDirectionLocked = true;
                        if (Math.abs(dx) > Math.abs(dy) * 1.2) {
                            isHorizontalSwipe = true;
                        } else {
                            isHorizontalSwipe = false;
                            isTouching = false;
                            return;
                        }
                    } else {
                        return;
                    }
                }

                if (!isHorizontalSwipe) return;

                // 가로 스와이프 중에는 브라우저 기본 세로 스크롤 방지
                if (e.cancelable) e.preventDefault();

                currentDx = dx;
                if (body) {
                    // 손가락 실시간 추종 (자연스러운 댐핑)
                    const damping = 0.85;
                    const moveX = dx * damping;
                    body.style.transform = `translate3d(${moveX}px, 0, 0)`;
                    const opacity = Math.max(0.65, 1 - Math.abs(moveX) / 500);
                    body.style.opacity = String(opacity);
                }
            }, { passive: false });

            const handleTouchEnd = () => {
                if (!isTouching) return;
                isTouching = false;

                if (!isHorizontalSwipe || !body || isDateSlideAnimating) {
                    if (body) {
                        body.style.transition = '';
                        body.style.transform = '';
                        body.style.opacity = '';
                    }
                    return;
                }

                const elapsed = Date.now() - startTime;
                const speed = Math.abs(currentDx) / (elapsed || 1);
                // 이동 거리가 45px 이상이거나, 빠른 플릭(속도 > 0.35px/ms & 거리 25px 이상)
                const isCommitted = Math.abs(currentDx) >= 45 || (speed > 0.35 && Math.abs(currentDx) >= 25);

                if (isCommitted) {
                    const direction = currentDx < 0 ? 1 : -1; // dx < 0이면 왼쪽으로 밀음 -> 내일(+1)
                    animateDateSlide(direction, true);
                } else {
                    // 미달 시 제자리 탄성 복귀
                    body.style.transition = 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease';
                    body.style.transform = 'translate3d(0, 0, 0)';
                    body.style.opacity = '1';
                    setTimeout(() => {
                        body.style.transition = '';
                        body.style.transform = '';
                        body.style.opacity = '';
                    }, 230);
                }
            };

            modalCard.addEventListener('touchend', handleTouchEnd, { passive: true });
            modalCard.addEventListener('touchcancel', handleTouchEnd, { passive: true });

            // ESC 키로 모바일 상세 모달 닫기
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && modalCard.classList.contains('mobile-modal-open')) {
                    closeMobileScheduleModal();
                }
            });
        }

        async function fetchCurrentUser() {
            try {
                const res = await fetch('/api/me');
                const data = await res.json();
                if (data.success) {
                    currentUsername = data.username || '';
                    currentUserRole = data.role || '';
                }
            } catch (e) {}
        }

        document.addEventListener('DOMContentLoaded', async () => {
            await fetchCurrentUser();
            fetchCategories();
            fetchEvents();
            initTitleAutocomplete();
            initScheduleModalSwipe();
        });

