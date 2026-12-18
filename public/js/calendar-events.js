/**
 * 📅 JG 포털 스마트 캘린더 - 일정 폼 & CRUD 제어 모듈
 * calendar-events.js
 */

// 1. 종일 모드 토글
function toggleAllDayMode() {
    const isAllDayEl = document.getElementById('inputEventAllDay');
    if (!isAllDayEl) return;
    const isAllDay = isAllDayEl.checked;
    const timeWrapper = document.getElementById('timeInputWrapper');
    const timingSelect = document.getElementById('inputEventNotifyTiming');
    if (!timeWrapper || !timingSelect) return;

    if (isAllDay) {
        timeWrapper.style.display = 'none';
        timingSelect.innerHTML = `
            <option value="exact">당일 오전 09:00 (기본)</option>
            <option value="allday:0d:08:00">당일 오전 08:00</option>
            <option value="1d">1일 전 오전 09:00</option>
            <option value="allday:1d:20:00">1일 전 저녁 20:00</option>
            <option value="allday:1d:21:00">1일 전 저녁 21:00</option>
            <option value="2d">2일 전 오전 09:00</option>
            <option value="custom">✏️ 원하는 시각 직접 지정...</option>
            <option value="none">🔕 알림 안 받음</option>
        `;
    } else {
        timeWrapper.style.display = 'flex';
        timingSelect.innerHTML = `
            <option value="exact">정시 (시작 시각)</option>
            <option value="5m">5분 전</option>
            <option value="10m">10분 전</option>
            <option value="15m">15분 전</option>
            <option value="30m">30분 전</option>
            <option value="1h">1시간 전</option>
            <option value="2h">2시간 전</option>
            <option value="3h">3시간 전</option>
            <option value="1d">1일 전</option>
            <option value="2d">2일 전</option>
            <option value="custom">✏️ 원하는 시점 직접 입력...</option>
            <option value="none">🔕 알림 안 받음</option>
        `;
    }
    onNotifyTimingChange();
}

// 1-1. 알림 시점 직접 입력창 토글 제어
function onNotifyTimingChange() {
    const timingSelect = document.getElementById('inputEventNotifyTiming');
    const customContainer = document.getElementById('customNotifyContainer');
    const customTimeWrap = document.getElementById('customTimingTimeWrapper');
    const customAllDayWrap = document.getElementById('customTimingAllDayWrapper');
    const isAllDay = document.getElementById('inputEventAllDay')?.checked;

    if (!timingSelect || !customContainer || !customTimeWrap || !customAllDayWrap) return;

    if (timingSelect.value === 'custom') {
        customContainer.style.display = 'block';
        if (isAllDay) {
            customTimeWrap.style.display = 'none';
            customAllDayWrap.style.display = 'flex';
        } else {
            customTimeWrap.style.display = 'flex';
            customAllDayWrap.style.display = 'none';
        }
    } else {
        customContainer.style.display = 'none';
        customTimeWrap.style.display = 'none';
        customAllDayWrap.style.display = 'none';
    }
}

// 2. 폼 초기화 & 취소
function resetEventForm() {
    const editingIdEl = document.getElementById('editingEventId');
    if (editingIdEl) editingIdEl.value = '';
    const titleEl = document.getElementById('formModeTitle');
    if (titleEl) titleEl.textContent = '📅 새 일정 등록';
    const btnEl = document.getElementById('btnSubmitEvent');
    if (btnEl) btnEl.textContent = '일정 저장';
    const dateInput = document.getElementById('inputEventDate');
    if (dateInput) dateInput.value = selectedDateStr;
    const titleInput = document.getElementById('inputEventTitle');
    if (titleInput) titleInput.value = '';
    const memoInput = document.getElementById('inputEventMemo');
    if (memoInput) memoInput.value = '';
    const allDayCheck = document.getElementById('inputEventAllDay');
    if (allDayCheck) allDayCheck.checked = false;
    const isFamilyCheck = document.getElementById('inputEventIsFamily');
    if (isFamilyCheck) isFamilyCheck.checked = false;
    const timeInput = document.getElementById('inputEventTime');
    if (timeInput) timeInput.value = '';
    toggleAllDayMode();
    const catSelect = document.getElementById('inputEventCategorySelect');
    if (catSelect && catSelect.options.length > 0) catSelect.selectedIndex = 0;
    const notifyTiming = document.getElementById('inputEventNotifyTiming');
    if (notifyTiming) {
        notifyTiming.querySelectorAll('option[data-temp-at="1"]').forEach((opt) => opt.remove());
        notifyTiming.value = 'exact';
    }
    const notifyRepeat = document.getElementById('inputEventNotifyRepeat');
    if (notifyRepeat) notifyRepeat.value = '1';
    
    // 직접 입력 기본값 리셋
    const customVal = document.getElementById('inputCustomNotifyValue');
    if (customVal) customVal.value = '15';
    const customUnit = document.getElementById('inputCustomNotifyUnit');
    if (customUnit) customUnit.value = 'm';
    const customDays = document.getElementById('inputCustomAllDayDays');
    if (customDays) customDays.value = '0';
    const customTime = document.getElementById('inputCustomAllDayTime');
    if (customTime) customTime.value = '09:00';
    onNotifyTimingChange();

    if (typeof hideTitleAutocomplete === 'function') {
        hideTitleAutocomplete();
    }
}

function cancelEventForm() {
    resetEventForm();
    toggleAddForm(false);
}

// 3. 등록 폼 열기/닫기 토글
function toggleAddForm(forceOpen = null) {
    const formCard = document.getElementById('addEventFormCard');
    if (!formCard) return;
    const isHidden = formCard.style.display === 'none';
    const shouldOpen = forceOpen !== null ? forceOpen : isHidden;
    if (shouldOpen) {
        if (forceOpen === null && document.getElementById('editingEventId')?.value) {
            resetEventForm();
        } else if (!document.getElementById('editingEventId')?.value) {
            const dateInput = document.getElementById('inputEventDate');
            if (dateInput) dateInput.value = selectedDateStr;
        }
    }
    formCard.style.display = shouldOpen ? 'block' : 'none';
    if (shouldOpen) {
        const titleInput = document.getElementById('inputEventTitle');
        if (titleInput) {
            titleInput.focus();
            if (!document.getElementById('editingEventId')?.value) {
                if (typeof searchEventTemplates === 'function' && typeof renderAutocompleteDropdown === 'function') {
                    const matches = searchEventTemplates(titleInput.value);
                    renderAutocompleteDropdown(matches, titleInput.value);
                }
            }
        }
    } else {
        if (typeof hideTitleAutocomplete === 'function') {
            hideTitleAutocomplete();
        }
    }
}

// 4. 일정 수정 폼 열기
function openEditEvent(dbId) {
    const ev = allEvents.find(e => e.type === 'personal' && e.dbId === dbId);
    if (!ev) {
        alert('해당 일정을 찾을 수 없습니다.');
        return;
    }

    const editingIdEl = document.getElementById('editingEventId');
    if (editingIdEl) editingIdEl.value = String(dbId);
    const titleEl = document.getElementById('formModeTitle');
    if (titleEl) titleEl.textContent = '✏️ 일정 수정';
    const btnEl = document.getElementById('btnSubmitEvent');
    if (btnEl) btnEl.textContent = '수정 완료';

    const dateInput = document.getElementById('inputEventDate');
    if (dateInput) dateInput.value = ev.date || selectedDateStr;

    const titleInput = document.getElementById('inputEventTitle');
    if (titleInput) titleInput.value = ev.title || '';

    const memoInput = document.getElementById('inputEventMemo');
    if (memoInput) memoInput.value = ev.memo || '';

    const allDayCheckbox = document.getElementById('inputEventAllDay');
    if (allDayCheckbox) allDayCheckbox.checked = !!ev.isAllDay;
    toggleAllDayMode();

    const isFamilyCheckbox = document.getElementById('inputEventIsFamily');
    if (isFamilyCheckbox) isFamilyCheckbox.checked = !!ev.isFamily;

    const timeInput = document.getElementById('inputEventTime');
    if (timeInput) timeInput.value = ev.time || '';

    const catSelect = document.getElementById('inputEventCategorySelect');
    if (catSelect) {
        for (let i = 0; i < catSelect.options.length; i++) {
            if (catSelect.options[i].value === ev.category) {
                catSelect.selectedIndex = i;
                break;
            }
        }
    }

    const timingSelect = document.getElementById('inputEventNotifyTiming');
    if (timingSelect) {
        timingSelect.querySelectorAll('option[data-temp-at="1"]').forEach((opt) => opt.remove());
        const tVal = ev.notifyTiming || 'exact';
        let exists = false;
        for (let i = 0; i < timingSelect.options.length; i++) {
            if (timingSelect.options[i].value === tVal) {
                exists = true;
                break;
            }
        }
        if (exists) {
            timingSelect.value = tVal;
        } else if (String(tVal).startsWith('at:')) {
            const mAt = String(tVal).match(/^at:\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})$/);
            const optLabel = mAt ? `직접 지정 (${Number(mAt[1])}/${Number(mAt[2])} ${mAt[3]})` : `직접 지정 (${tVal})`;
            const tempOpt = document.createElement('option');
            tempOpt.value = tVal;
            tempOpt.textContent = optLabel;
            tempOpt.setAttribute('data-temp-at', '1');
            timingSelect.appendChild(tempOpt);
            timingSelect.value = tVal;
        } else {
            timingSelect.value = 'custom';
            if (ev.isAllDay && tVal.startsWith('allday:')) {
                const parts = tVal.split(':');
                const dayVal = parts[1] ? parts[1].replace('d', '') : '0';
                const timeVal = parts.length >= 3 ? `${parts[2]}:${parts[3] || '00'}` : '09:00';
                const daysEl = document.getElementById('inputCustomAllDayDays');
                const timeEl = document.getElementById('inputCustomAllDayTime');
                if (daysEl) daysEl.value = dayVal;
                if (timeEl) timeEl.value = timeVal;
            } else if (!ev.isAllDay && tVal.startsWith('custom_')) {
                const match = tVal.match(/^custom_([mhd]):(\d+)$/);
                if (match) {
                    const unitEl = document.getElementById('inputCustomNotifyUnit');
                    const valEl = document.getElementById('inputCustomNotifyValue');
                    if (unitEl) unitEl.value = match[1];
                    if (valEl) valEl.value = match[2];
                }
            }
        }
        onNotifyTimingChange();
    }

    const repeatSelect = document.getElementById('inputEventNotifyRepeat');
    if (repeatSelect) {
        repeatSelect.value = String(ev.notifyRepeat || 1);
    }

    if (typeof hideTitleAutocomplete === 'function') {
        hideTitleAutocomplete();
    }

    const formCard = document.getElementById('addEventFormCard');
    if (formCard) {
        formCard.style.display = 'block';
        formCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (titleInput) titleInput.focus();
}

// 5. 일정 저장 (신규 등록 및 수정)
async function submitEventForm() {
    const editingId = document.getElementById('editingEventId')?.value;
    const titleInput = document.getElementById('inputEventTitle');
    const dateInput = document.getElementById('inputEventDate');
    const isAllDay = document.getElementById('inputEventAllDay')?.checked;
    const isFamily = document.getElementById('inputEventIsFamily')?.checked ? 1 : 0;
    const timeInput = document.getElementById('inputEventTime');
    const categorySelect = document.getElementById('inputEventCategorySelect');
    const notifyTimingSelect = document.getElementById('inputEventNotifyTiming');
    const notifyRepeatSelect = document.getElementById('inputEventNotifyRepeat');
    const memoInput = document.getElementById('inputEventMemo');

    const title = titleInput ? titleInput.value.trim() : '';
    if (!title) {
        alert('일정 제목을 입력해 주세요.');
        if (titleInput) titleInput.focus();
        return;
    }

    const eventDate = (dateInput && dateInput.value) ? dateInput.value : selectedDateStr;
    if (!eventDate) {
        alert('일정 날짜를 선택해 주세요.');
        return;
    }

    const selectedOpt = categorySelect ? categorySelect.options[categorySelect.selectedIndex] : null;
    const categoryName = selectedOpt ? selectedOpt.value : '일반';
    const categoryColor = selectedOpt ? selectedOpt.getAttribute('data-color') : '#6366f1';

    let finalNotifyTiming = notifyTimingSelect ? notifyTimingSelect.value : 'exact';
    if (finalNotifyTiming === 'custom') {
        if (isAllDay) {
            const daysEl = document.getElementById('inputCustomAllDayDays');
            const timeEl = document.getElementById('inputCustomAllDayTime');
            const days = daysEl ? daysEl.value : '0';
            const time = (timeEl && timeEl.value) ? timeEl.value : '09:00';
            finalNotifyTiming = `allday:${days}d:${time}`;
        } else {
            const valEl = document.getElementById('inputCustomNotifyValue');
            const unitEl = document.getElementById('inputCustomNotifyUnit');
            const val = parseInt(valEl ? valEl.value : '15', 10) || 15;
            const unit = unitEl ? unitEl.value : 'm';
            finalNotifyTiming = `custom_${unit}:${val}`;
        }
    }

    const payload = {
        title,
        event_date: eventDate,
        event_time: isAllDay ? '' : (timeInput ? timeInput.value : ''),
        category: categoryName,
        color: categoryColor,
        memo: memoInput ? memoInput.value : '',
        is_all_day: isAllDay ? 1 : 0,
        is_family: isFamily,
        notify_timing: finalNotifyTiming,
        notify_repeat: parseInt(notifyRepeatSelect ? notifyRepeatSelect.value : '1', 10) || 1
    };

    const isEdit = !!editingId;
    const url = isEdit ? `/api/calendar/events/${editingId}` : '/api/calendar/events';
    const method = isEdit ? 'PUT' : 'POST';

    try {
        const res = await fetch(url, {
            method: method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.success) {
            resetEventForm();
            toggleAddForm(false);
            selectedDateStr = eventDate;
            const [ny, nm] = eventDate.split('-').map(Number);
            if (!isNaN(ny) && !isNaN(nm)) {
                currentYear = ny;
                currentMonth = nm - 1;
            }
            if (typeof fetchEvents === 'function') await fetchEvents();
        } else {
            alert((isEdit ? '수정' : '등록') + ' 실패: ' + (data.message || '오류 발생'));
        }
    } catch (e) {
        alert('통신 오류: ' + e.message);
    }
}

function submitNewEvent() {
    return submitEventForm();
}

// 6. 일정 삭제
async function deleteEvent(id) {
    if (!confirm('이 일정을 삭제할까요?')) return;
    try {
        const res = await fetch('/api/calendar/events/' + id, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            if (typeof fetchEvents === 'function') await fetchEvents();
        }
    } catch (e) {
        alert('삭제 오류: ' + e.message);
    }
}

// 7. 완료 상태 토글
async function toggleEventComplete(id) {
    try {
        await fetch('/api/calendar/events/' + id + '/toggle', { method: 'PATCH' });
        if (typeof fetchEvents === 'function') await fetchEvents();
    } catch (e) {
        console.error('완료 토글 오류:', e);
    }
}
