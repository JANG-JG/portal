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
            return window.JGCalendarEventsView.formatLocalIsoDate(dateObj);
        }

        function escapeHtml(str) {
            return window.JGCalendarEventsView.escapeHtml(str);
        }

        const calendarViewCtx = {
            getSelectedDateStr: () => selectedDateStr,
            getCurrentUsername: () => currentUsername,
            getCurrentUserRole: () => currentUserRole,
            getVisibleEvents: () => getVisibleEvents(),
            isAnimating: () => isDateSlideAnimating,
            setAnimating: (v) => { isDateSlideAnimating = Boolean(v); },
            shiftSelectedDate: (dir, withAnim) => shiftSelectedDate(dir, withAnim),
            closeMobileScheduleModal: () => closeMobileScheduleModal()
        };

        // 날짜 슬라이드 애니메이션 (가족앨범 사진 변환 효과)
        function animateDateSlide(direction, fromDrag = false) {
            window.JGCalendarEventsView.animateDateSlide(direction, fromDrag, calendarViewCtx);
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
            window.JGCalendarEventsView.renderSelectedDateEvents(calendarViewCtx);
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

        // 모바일 상세 일정 모달 및 달력 좌우 스와이프 제스처 바인딩 (가족앨범 사진 변환 효과)
        function initScheduleModalSwipe() {
            window.JGCalendarEventsView.initScheduleModalSwipe(calendarViewCtx);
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

