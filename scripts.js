// App State
const isLiveServerPreview = window.location.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) &&
    window.location.port === '5501';
const API_BASE_URL = window.location.protocol === 'file:' || isLiveServerPreview
    ? 'http://localhost:3000'
    : window.freeLifeSpaceSiteData?.bookingApiOrigin || '';

function apiUrl(path) {
    return `${API_BASE_URL}${path}`;
}

function getAppointmentDuration(packageName) {
    return Object.prototype.hasOwnProperty.call(siteData.packageDurations, packageName)
        ? siteData.packageDurations[packageName]
        : 60;
}

function getBookingWindowDuration(packageName) {
    return siteData.packageWindowDurations[packageName] ?? 30;
}

let state = {
    currentModalStep: 1,
    currency: 'INR'
};

const siteData = window.freeLifeSpaceSiteData;
if (!siteData || !siteData.packagePrices) throw new Error('FreeLifeSpace price configuration is missing.');
const packagePrices = siteData.packagePrices;

let datePicker = null;
let lastCalendarEvent = null;
let paymentReviewMessage = '';
let bookingModalReturnFocus = null;
let bookingModalBodyOverflow = '';
let bookingModalRootOverflow = '';
let autoBookingObserver = null;
let autoBookingTimer = null;
let autoBookingVisible = false;
let autoBookingDisabled = false;
let availabilityRequestId = 0;
let calendarRequestId = 0;
let availabilityTimer = null;
let availabilityDate = '';
let availabilityPackage = '';
let bookingTimeNeedsConfirmation = false;
const bookingModalSessionKey = 'bookingModalOpened';

        window.addEventListener('DOMContentLoaded', () => {
            const dateInput = document.getElementById('input-date');
            const timeInput = document.getElementById('input-time');
            const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

            if (dateInput) {
                datePicker = flatpickr(dateInput, {
                    dateFormat: 'Y-m-d',
                    minDate: today,
                    maxDate: new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
                });
                dateInput.addEventListener('change', () => {
                    bookingTimeNeedsConfirmation = false;
                    populateTimeSlots();
                });
            }
            if (timeInput) {
                timeInput.addEventListener('change', () => {
                    bookingTimeNeedsConfirmation = false;
                    setAvailabilityStatus('');
                    updateBookingDescription();
                });
            }
            document.getElementById('retry-availability').addEventListener('click', () => {
                if (dateInput.disabled) initializeBookingCalendar();
                else populateTimeSlots();
            });

            initializeBookingModal();
            if (window.location.hash === '#book-demo') openBookingModal('Demo Call');
            initializeTestimonials();
            initializeAboutCarousel();
        });

        function initializeAboutCarousel() {
            const carousel = document.querySelector('.about-card');
            if (!carousel) return;

            const slides = Array.from(carousel.querySelectorAll('.about-card-slide'));
            const dots = Array.from(carousel.querySelectorAll('.about-card-dots button'));
            const viewport = carousel.querySelector('.about-card-viewport');
            const contents = slides.map((slide) => slide.querySelector('.about-card-content'));
            const previous = carousel.querySelector('[data-about-previous]');
            const next = carousel.querySelector('[data-about-next]');
            if (!slides.length || slides.length !== dots.length || !viewport || contents.some((content) => !content) || !previous || !next) {
                console.error('About companion carousel requires matching slides, dots, and arrows.');
                return;
            }

            function sizeViewport() {
                viewport.style.height = `${Math.ceil(Math.max(...contents.map((content) => content.getBoundingClientRect().height)))}px`;
            }
            if (typeof ResizeObserver !== 'undefined') {
                const observer = new ResizeObserver(sizeViewport);
                contents.forEach((content) => observer.observe(content));
            } else {
                window.addEventListener('resize', sizeViewport);
                window.addEventListener('load', sizeViewport);
            }
            sizeViewport();

            const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
            let currentIndex = 0;
            let timerId;
            let hovered = false;
            let focused = false;

            function scheduleNextSlide() {
                window.clearTimeout(timerId);
                if (!hovered && !focused && !document.hidden && !reducedMotion.matches && slides.length > 1) {
                    timerId = window.setTimeout(() => {
                        select(currentIndex + 1);
                    }, 15000);
                }
            }

            function select(index) {
                currentIndex = (index + slides.length) % slides.length;
                carousel.dataset.slide = String(currentIndex);
                slides.forEach((slide, i) => {
                    const isCurrent = i === currentIndex;
                    slide.setAttribute('aria-hidden', String(!isCurrent));
                    slide.inert = !isCurrent;
                    if (isCurrent) dots[i].setAttribute('aria-current', 'true');
                    else dots[i].removeAttribute('aria-current');
                });
                scheduleNextSlide();
            }

            previous.addEventListener('click', () => select(currentIndex - 1));
            next.addEventListener('click', () => select(currentIndex + 1));
            dots.forEach((dot, i) => dot.addEventListener('click', () => select(i)));
            carousel.addEventListener('mouseenter', () => {
                hovered = true;
                scheduleNextSlide();
            });
            carousel.addEventListener('mouseleave', () => {
                hovered = false;
                scheduleNextSlide();
            });
            carousel.addEventListener('focusin', () => {
                focused = true;
                scheduleNextSlide();
            });
            carousel.addEventListener('focusout', (event) => {
                if (!carousel.contains(event.relatedTarget)) {
                    focused = false;
                    scheduleNextSlide();
                }
            });
            document.addEventListener('visibilitychange', scheduleNextSlide);
            reducedMotion.addEventListener('change', scheduleNextSlide);
            select(currentIndex);
        }

        function initializeTestimonials() {
            const carousel = document.querySelector('#stories .stories-carousel');
            if (!carousel) return;

            const faces = Array.from(carousel.querySelectorAll('.face'));
            const stories = Array.from(carousel.querySelectorAll('.story'));
            const dots = Array.from(carousel.querySelectorAll('.story-dots button'));
            const faceRow = carousel.querySelector('.tfaces');
            const previous = carousel.querySelector('[data-story-previous]');
            const next = carousel.querySelector('[data-story-next]');
            const N = stories.length;
            if (!N || faces.length !== N || dots.length !== N || !previous || !next) {
                console.error('Client stories carousel requires matching photos, stories, dots, and arrows.');
                return;
            }

            const mid = Math.floor(N / 2);
            const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
            let ci = 0;
            let timerId;
            let centeringTimer;
            let hovered = false;

            function centerActiveFace() {
                if (faceRow.scrollWidth <= faceRow.clientWidth) return;
                const rowRect = faceRow.getBoundingClientRect();
                const faceRect = faces[ci].getBoundingClientRect();
                faceRow.scrollLeft += (faceRect.left + faceRect.width / 2) - (rowRect.left + rowRect.width / 2);
            }

            function update() {
                faces.forEach((face, i) => {
                    const o = (i - ci + mid + N) % N;
                    face.style.order = o;
                    face.dataset.d = Math.min(Math.abs(o - mid), 2);
                    if (i === ci) face.setAttribute('aria-current', 'true');
                    else face.removeAttribute('aria-current');
                });
                stories.forEach((story, i) => story.classList.toggle('on', i === ci));
                dots.forEach((dot, i) => {
                    if (i === ci) dot.setAttribute('aria-current', 'true');
                    else dot.removeAttribute('aria-current');
                });
                window.clearTimeout(centeringTimer);
                centerActiveFace();
                centeringTimer = window.setTimeout(centerActiveFace, 500);
            }

            function scheduleNextSlide() {
                window.clearTimeout(timerId);
                if (!hovered && !document.hidden && !reducedMotion.matches && N > 1) {
                    timerId = window.setTimeout(() => {
                        ci = (ci + 1) % N;
                        update();
                        scheduleNextSlide();
                    }, 6000);
                }
            }

            function select(index) {
                ci = (index + N) % N;
                update();
                scheduleNextSlide();
            }

            previous.addEventListener('click', () => select(ci - 1));
            next.addEventListener('click', () => select(ci + 1));
            faces.forEach((face, i) => face.addEventListener('click', () => select(i)));
            dots.forEach((dot, i) => dot.addEventListener('click', () => select(i)));
            carousel.addEventListener('mouseenter', () => {
                hovered = true;
                scheduleNextSlide();
            });
            carousel.addEventListener('mouseleave', () => {
                hovered = false;
                scheduleNextSlide();
            });
            document.addEventListener('visibilitychange', scheduleNextSlide);
            window.addEventListener('resize', centerActiveFace);
            reducedMotion.addEventListener('change', scheduleNextSlide);

            update();
            scheduleNextSlide();
        }

        function formatTime(minutes) {
            const hour = Math.floor(minutes / 60);
            const minute = minutes % 60;
            const period = hour >= 12 ? 'PM' : 'AM';
            const displayHour = hour % 12 || 12;
            return `${displayHour}:${String(minute).padStart(2, '0')} ${period}`;
        }

        function setAvailabilityStatus(message) {
            const status = document.getElementById('availability-status');
            status.textContent = message;
            status.classList.toggle('hidden', !message);
            document.getElementById('retry-availability').classList.add('hidden');
        }

        async function readAvailabilityResponse(response) {
            try {
                return await response.json();
            } catch {
                throw new Error('The booking service returned an invalid response. Please try again later.');
            }
        }

        async function initializeBookingCalendar() {
            const requestId = ++calendarRequestId;
            const dateInput = document.getElementById('input-date');
            const packageName = document.getElementById('selected-package-input').value;
            dateInput.disabled = true;
            setAvailabilityStatus('Loading available dates…');
            try {
                const response = await fetch(apiUrl(`/api/availability?date=today&package=${encodeURIComponent(packageName)}`));
                const result = await readAvailabilityResponse(response);
                if (!response.ok) throw new Error(result.error || 'Could not load available dates.');
                if (requestId !== calendarRequestId) return;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(result.earliestDate) ||
                    !/^\d{4}-\d{2}-\d{2}$/.test(result.today)) throw new Error('The availability service returned an invalid date.');
                datePicker.set('minDate', result.earliestDate);
                datePicker.set('maxDate', new Date(Date.parse(`${result.today}T00:00:00Z`) + 366 * 86_400_000).toISOString().slice(0, 10));
                datePicker.jumpToDate(result.earliestDate);
                dateInput.disabled = false;
                setAvailabilityStatus('');
            } catch (error) {
                if (requestId !== calendarRequestId) return;
                const message = error instanceof TypeError && API_BASE_URL === 'http://localhost:3000'
                    ? 'Booking service is not reachable at http://localhost:3000. Start it from the rcoachc folder with "npm.cmd start", then retry.'
                    : error.message || 'Could not load available dates.';
                setAvailabilityStatus(message);
                document.getElementById('retry-availability').classList.remove('hidden');
            }
        }

        async function populateTimeSlots() {
            const requestId = ++availabilityRequestId;
            window.clearTimeout(availabilityTimer);
            const timeInput = document.getElementById('input-time');
            const selectedDate = document.getElementById('input-date').value;
            const packageName = document.getElementById('selected-package-input').value;
            const previousTime = selectedDate === availabilityDate && packageName === availabilityPackage ? timeInput.value : '';
            const requestStartedAt = Date.now();
            setAvailabilityStatus('');
            timeInput.replaceChildren(new Option('Loading available times…', ''));
            if (!selectedDate) {
                timeInput.disabled = true;
                updateBookingDescription();
                return;
            }

            timeInput.disabled = true;
            try {
                const response = await fetch(apiUrl(`/api/availability?date=${encodeURIComponent(selectedDate)}&package=${encodeURIComponent(packageName)}`));
                const result = await readAvailabilityResponse(response);
                if (!response.ok) throw new Error(result.error || 'Could not load appointment times.');
                if (requestId !== availabilityRequestId || document.getElementById('input-date').value !== selectedDate ||
                    document.getElementById('selected-package-input').value !== packageName) return;
                if (!Array.isArray(result.bookedTimes) || !Array.isArray(result.blockedTimes) ||
                    !Array.isArray(result.noticeUnavailableTimes) || !Number.isFinite(Date.parse(result.serverTime)) ||
                    !Number.isFinite(result.minNoticeMinutes) || typeof result.dateBlocked !== 'boolean') {
                    throw new Error('The availability service returned invalid appointment times.');
                }

                const booked = new Set(result.bookedTimes);
                const blocked = new Set(result.blockedTimes);
                const noticeUnavailable = new Set(result.noticeUnavailableTimes);
                timeInput.replaceChildren(new Option('Select a time slot', ''));
                const openingTime = 9 * 60;
                const closingTime = 21 * 60;
                const interval = getBookingWindowDuration(packageName);
                let firstAvailable = '';
                let previousAvailable = false;
                let nextExpiry = Infinity;
                for (let start = openingTime; start < closingTime; start += interval) {
                    const hour = String(Math.floor(start / 60)).padStart(2, '0');
                    const minute = String(start % 60).padStart(2, '0');
                    const value = `${hour}:${minute}`;
                    const windowLabel = `${formatTime(start)} - ${formatTime(start + interval)} IST`;
                    const label = packageName === '45-Day Video Programme'
                            ? `${windowLabel} booking window · session end to be confirmed`
                            : windowLabel;
                    const unavailable = result.dateBlocked || booked.has(value) || blocked.has(value) || noticeUnavailable.has(value);
                    const option = new Option(unavailable ? `${label} (unavailable)` : label, value, false, false);
                    option.disabled = unavailable;
                    timeInput.add(option);
                    if (!unavailable) {
                        if (!firstAvailable) firstAvailable = value;
                        if (value === previousTime) previousAvailable = true;
                        const expiry = Date.parse(`${selectedDate}T${value}:00+05:30`) - result.minNoticeMinutes * 60_000;
                        nextExpiry = Math.min(nextExpiry, expiry);
                    }
                }
                const expiredDuringContactStep = state.currentModalStep !== 1 &&
                    (bookingTimeNeedsConfirmation || Boolean(previousTime && !previousAvailable));
                if (expiredDuringContactStep) bookingTimeNeedsConfirmation = true;
                timeInput.value = expiredDuringContactStep ? '' : previousAvailable ? previousTime : firstAvailable;
                availabilityDate = selectedDate;
                availabilityPackage = packageName;
                timeInput.disabled = !firstAvailable;
                if (expiredDuringContactStep) {
                    setAvailabilityStatus('Your selected time is no longer available. Go back and choose another time.');
                    const status = document.getElementById('booking-form-status');
                    status.textContent = 'Your selected time is no longer available. Go back and choose another time.';
                    status.classList.remove('hidden');
                } else if (!firstAvailable) setAvailabilityStatus('Appointments are unavailable on this date. Please choose another date.');
                if (Number.isFinite(nextExpiry)) {
                    const delay = Math.max(1, nextExpiry - Date.parse(result.serverTime) - (Date.now() - requestStartedAt) + 1);
                    if (delay <= 2_147_483_647) availabilityTimer = window.setTimeout(populateTimeSlots, delay);
                }
            } catch (error) {
                if (requestId !== availabilityRequestId || document.getElementById('input-date').value !== selectedDate) return;
                timeInput.replaceChildren(new Option('Appointment times could not be loaded', ''));
                const message = error instanceof TypeError && API_BASE_URL === 'http://localhost:3000'
                    ? 'Booking service is not reachable at http://localhost:3000. Start it from the rcoachc folder with "node server.js", then retry.'
                    : error.message;
                setAvailabilityStatus(message);
                document.getElementById('retry-availability').classList.remove('hidden');
            }
            updateBookingDescription();
        }

        function updateBookingDescription() {
            const dateInput = document.getElementById('input-date');
            const timeInput = document.getElementById('input-time');
            const description = document.getElementById('modal-description');
            const packageName = document.getElementById('selected-package-input').value;
            const price = packagePrices[packageName][state.currency];
            const selectedTime = timeInput.value;
            const durationNote = getAppointmentDuration(packageName) === null
                ? ' · Session duration to be confirmed with the team.'
                : '';
            if (selectedTime) {
                description.innerText = `${price} · Selected start: ${dateInput.value} · ${formatTimeInput(selectedTime)} IST${durationNote}`;
            } else if (dateInput.value) {
                description.innerText = `${price} · Choose an available start time.${durationNote}`;
            } else {
                description.innerText = `${price} · Choose a preferred date and time for your conversation.${durationNote}`;
            }
        }

        function formatTimeInput(value) {
            const [hour, minute] = value.split(':').map(Number);
            return formatTime(hour * 60 + minute);
        }

        document.querySelectorAll('[data-currency-toggle]').forEach((button) => {
            button.addEventListener('click', () => setCurrency(button.dataset.currencyToggle));
        });

        function setCurrency(currency) {
            if (currency !== 'INR' && currency !== 'USD') return;

            state.currency = currency;
            document.querySelectorAll('[data-currency-price]').forEach((price) => {
                price.innerText = currency === 'INR' ? price.dataset.priceInr : price.dataset.priceUsd;
            });
            if (document.getElementById('booking-modal') && !document.getElementById('booking-modal').classList.contains('hidden')) {
                updateBookingDescription();
            }
            document.querySelectorAll('[data-currency-toggle]').forEach((button) => {
                const isSelected = button.dataset.currencyToggle === currency;
                button.setAttribute('aria-pressed', String(isSelected));
                button.classList.toggle('bg-brand-gold', isSelected);
                button.classList.toggle('text-black', isSelected);
                button.classList.toggle('text-brand-muted', !isSelected);
            });
        }

        // Mobile Menu Toggle
        document.getElementById('mobile-menu-btn').addEventListener('click', toggleMobileMenu);
        function toggleMobileMenu() {
            const menu = document.getElementById('mobile-menu');
            const button = document.getElementById('mobile-menu-btn');
            menu.hidden = !menu.hidden;
            button.setAttribute('aria-expanded', String(!menu.hidden));
            button.setAttribute('aria-label', menu.hidden ? 'Open navigation menu' : 'Close navigation menu');
        }

        // FAQ Accordion Toggle
        function toggleFaq(button) {
            const answer = button.nextElementSibling;
            const icon = button.querySelector('i');
            const isExpanded = button.getAttribute('aria-expanded') === 'true';

            answer.classList.toggle('hidden', isExpanded);
            button.setAttribute('aria-expanded', String(!isExpanded));
            icon.classList.toggle('is-open', !isExpanded);
        }

        function cancelAutoBookingTimer() {
            if (autoBookingTimer !== null) {
                window.clearTimeout(autoBookingTimer);
                autoBookingTimer = null;
            }
        }

        function markBookingModalOpened() {
            autoBookingDisabled = true;
            cancelAutoBookingTimer();
            if (autoBookingObserver) autoBookingObserver.disconnect();
            try {
                sessionStorage.setItem(bookingModalSessionKey, '1');
                return true;
            } catch (error) {
                console.warn('Automatic booking popup disabled: session storage is unavailable.');
                return false;
            }
        }

        function initializeBookingModal() {
            const modal = document.getElementById('booking-modal');
            const trigger = document.querySelector('#pricing [data-booking-trigger]');
            modal.addEventListener('click', (event) => {
                if (event.target === modal) closeBookingModal();
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && !modal.classList.contains('hidden')) {
                    event.preventDefault();
                    closeBookingModal();
                }
            });

            if (!trigger || !('IntersectionObserver' in window)) {
                console.warn('Automatic booking popup disabled: pricing trigger or IntersectionObserver is unavailable.');
                return;
            }
            try {
                if (sessionStorage.getItem(bookingModalSessionKey)) return;
            } catch (error) {
                console.warn('Automatic booking popup disabled: session storage is unavailable.');
                return;
            }

            function scheduleAutoBooking() {
                if (autoBookingDisabled || !autoBookingVisible || document.hidden || autoBookingTimer !== null) return;
                autoBookingTimer = window.setTimeout(() => {
                    autoBookingTimer = null;
                    const rect = trigger.getBoundingClientRect();
                    const visibleWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
                    const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
                    const visibleRatio = rect.width && rect.height ? (visibleWidth * visibleHeight) / (rect.width * rect.height) : 0;
                    if (!autoBookingDisabled && !document.hidden && autoBookingVisible && visibleRatio >= 0.4) {
                        openBookingModal('Demo Call', true);
                    }
                }, 3000);
            }

            autoBookingObserver = new window.IntersectionObserver((entries) => {
                for (const entry of entries) {
                    if (entry.target !== trigger) continue;
                    autoBookingVisible = entry.isIntersecting && entry.intersectionRatio >= 0.4;
                    if (autoBookingVisible) scheduleAutoBooking();
                    else cancelAutoBookingTimer();
                }
            }, { threshold: [0.4] });
            autoBookingObserver.observe(trigger);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) cancelAutoBookingTimer();
                else scheduleAutoBooking();
            });
        }

        // Booking Modal Management
        function openBookingModal(pkgName = 'Demo Call', automatic = false) {
            const stored = markBookingModalOpened();
            if (automatic && !stored) return;
            const modal = document.getElementById('booking-modal');
            modal.classList.toggle('booking-auto', automatic);
            if (modal.classList.contains('hidden')) {
                bookingModalReturnFocus = document.activeElement;
                bookingModalBodyOverflow = document.body.style.overflow;
                bookingModalRootOverflow = document.documentElement.style.overflow;
                document.body.style.overflow = 'hidden';
                document.documentElement.style.overflow = 'hidden';
            }
            document.getElementById('selected-package-input').value = pkgName;
            const isDemoCall = pkgName === 'Demo Call' || pkgName === '15-Minute Demo Call';
            document.getElementById('time-slot-field').classList.remove('hidden');
            document.getElementById('modal-title').innerText = isDemoCall
                ? 'Book a Demo Call'
                : 'Choose a Companionship Option';
            modal.classList.remove('hidden');
            resetModalSteps();
            if (datePicker) datePicker.clear();
            availabilityRequestId += 1;
            window.clearTimeout(availabilityTimer);
            availabilityDate = '';
            availabilityPackage = '';
            bookingTimeNeedsConfirmation = false;
            document.getElementById('input-time').replaceChildren(new Option('Select a date first', ''));
            document.getElementById('input-time').disabled = true;
            document.getElementById('input-name').value = '';
            document.getElementById('input-email').value = '';
            document.getElementById('input-phone').value = '';
            setAvailabilityStatus('');
            const paymentStatus = document.getElementById('booking-form-status');
            paymentStatus.textContent = paymentReviewMessage;
            paymentStatus.classList.toggle('hidden', !paymentReviewMessage);
            updateBookingDescription();
            if (datePicker) initializeBookingCalendar();
            document.getElementById('booking-modal-close').focus({ preventScroll: true });
        }

        function closeBookingModal() {
            const modal = document.getElementById('booking-modal');
            if (modal.classList.contains('hidden')) return;
            modal.classList.add('hidden');
            modal.classList.remove('booking-auto');
            calendarRequestId += 1;
            availabilityRequestId += 1;
            window.clearTimeout(availabilityTimer);
            document.body.style.overflow = bookingModalBodyOverflow;
            document.documentElement.style.overflow = bookingModalRootOverflow;
            if (bookingModalReturnFocus && bookingModalReturnFocus.isConnected) {
                bookingModalReturnFocus.focus({ preventScroll: true });
            }
            bookingModalReturnFocus = null;
        }

        function resetModalSteps() {
            state.currentModalStep = 1;
            document.getElementById('step-1').classList.remove('hidden');
            document.getElementById('step-2').classList.add('hidden');
            document.getElementById('input-date').required = true;
            document.getElementById('input-time').required = true;
            ['input-name', 'input-email', 'input-phone'].forEach((id) => {
                document.getElementById(id).required = false;
            });
            document.getElementById('modal-success').classList.add('hidden');
            document.getElementById('intake-form').classList.remove('hidden');
            document.getElementById('modal-step-badge').innerText = 'Step 1 of 2 • Choose a slot';
        }

        function nextStep(stepNum) {
            if (stepNum === 2) {
                const dateInput = document.getElementById('input-date');
                const timeInput = document.getElementById('input-time');
                if (!dateInput.reportValidity()) return;
                if (timeInput.disabled) {
                    if (document.getElementById('availability-status').classList.contains('hidden')) {
                        setAvailabilityStatus('Available times are still loading or could not be loaded. Please retry.');
                    }
                    return;
                }
                if (!timeInput.reportValidity()) return;
            }

            state.currentModalStep = stepNum;
            const isScheduleStep = stepNum === 1;
            document.getElementById('input-date').required = isScheduleStep;
            document.getElementById('input-time').required = isScheduleStep;
            ['input-name', 'input-email', 'input-phone'].forEach((id) => {
                document.getElementById(id).required = !isScheduleStep;
            });
            document.getElementById('step-1').classList.add('hidden');
            document.getElementById('step-2').classList.add('hidden');

            document.getElementById(`step-${stepNum}`).classList.remove('hidden');
            const stepLabel = stepNum === 1 ? 'Choose a slot' : 'Contact info';
            document.getElementById('modal-step-badge').innerText = `Step ${stepNum} of 2 • ${stepLabel}`;
        }

        function makeCalendarLinks(appointment) {
            const calendarActions = document.getElementById('calendar-link-actions');
            const calendarDurationNote = document.getElementById('calendar-duration-note');
            const duration = getAppointmentDuration(appointment.package);
            if (duration === null) {
                lastCalendarEvent = null;
                calendarActions.classList.add('hidden');
                calendarDurationNote.classList.remove('hidden');
                return;
            }

            calendarActions.classList.remove('hidden');
            calendarDurationNote.classList.add('hidden');
            const [year, month, day] = appointment.date.split('-').map(Number);
            const [hour, minute] = appointment.time.split(':').map(Number);
            const start = new Date(Date.UTC(year, month - 1, day, hour, minute));
            const end = new Date(start.getTime() + duration * 60000);
            const formatCalendarDate = (date) => {
                return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}T${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}00`;
            };
            const title = `${siteData.brandName} - ${appointment.package}`;
            const startText = formatCalendarDate(start);
            const endText = formatCalendarDate(end);
            const googleUrl = new URL('https://calendar.google.com/calendar/render');
            googleUrl.search = new URLSearchParams({
                action: 'TEMPLATE',
                text: title,
                dates: `${startText}+0530/${endText}+0530`,
                details: `Appointment request with ${siteData.brandName}. The team will contact you to confirm.`,
                ctz: 'Asia/Kolkata'
            });
            document.getElementById('google-calendar-link').href = googleUrl.toString();
            lastCalendarEvent = { title, date: appointment.date, time: appointment.time, duration };
        }

        function downloadCalendarEvent() {
            if (!lastCalendarEvent) return;
            const { title, date, time, duration } = lastCalendarEvent;
            const [year, month, day] = date.split('-').map(Number);
            const [hour, minute] = time.split(':').map(Number);
            const start = new Date(Date.UTC(year, month - 1, day, hour, minute) - 330 * 60000);
            const end = new Date(start.getTime() + duration * 60000);
            const formatIcsDate = (value) => value.toISOString()
                .replace(/[-:]/g, '')
                .replace(/\.\d{3}/, '');
            const escapeIcs = (value) => value.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
            const content = [
                'BEGIN:VCALENDAR',
                'VERSION:2.0',
                `PRODID:-//${siteData.brandName}//Appointment//EN`,
                'BEGIN:VEVENT',
                `UID:${crypto.randomUUID()}@reyou.life`,
                `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
                `DTSTART:${formatIcsDate(start)}`,
                `DTEND:${formatIcsDate(end)}`,
                `SUMMARY:${escapeIcs(title)}`,
                `DESCRIPTION:Appointment request with ${siteData.brandName}. The team will contact you to confirm.`,
                'END:VEVENT',
                'END:VCALENDAR'
            ].join('\r\n');
            const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'freelifespace-appointment.ics';
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }

        function openRazorpayCheckout(order, payload) {
            return new Promise((resolve, reject) => {
                if (typeof window.Razorpay !== 'function') {
                    reject(new Error('Secure checkout could not be loaded. Please try again later.'));
                    return;
                }
                const checkout = new window.Razorpay({
                    key: order.key_id,
                    amount: order.amount,
                    currency: order.currency,
                    name: siteData.brandName,
                    description: payload.package,
                    order_id: order.id,
                    prefill: {
                        name: payload.name,
                        email: payload.email,
                        contact: `+91${payload.phone}`
                    },
                    handler: resolve,
                    modal: {
                        ondismiss: () => reject(new Error('Payment was cancelled. Your appointment request was not saved.'))
                    },
                    theme: { color: '#93a78c' }
                });
                checkout.on('payment.failed', (result) => {
                    reject(new Error(result.error?.description || 'Payment failed. Please try again.'));
                });
                checkout.open();
            });
        }

        async function readPaymentResponse(response, errorMessage) {
            let result;
            try {
                result = await response.json();
            } catch {
                throw new Error(errorMessage);
            }
            if (!result || typeof result !== 'object' || Array.isArray(result)) {
                throw new Error(errorMessage);
            }
            return result;
        }

        async function handleFormSubmit(e) {
            e.preventDefault();
            const selectedPackage = document.getElementById('selected-package-input').value;
            const status = document.getElementById('booking-form-status');
            const submitButton = e.currentTarget.querySelector('[type="submit"]');
            if (paymentReviewMessage) {
                status.textContent = paymentReviewMessage;
                status.classList.remove('hidden');
                return;
            }
            if (!packagePrices[selectedPackage] || !Object.hasOwn(packagePrices[selectedPackage], state.currency)) {
                status.textContent = 'Choose a valid programme and currency before continuing.';
                status.classList.remove('hidden');
                return;
            }
            const timeInput = document.getElementById('input-time');
            if (timeInput.disabled || !timeInput.value) {
                status.textContent = 'Choose an available appointment time before continuing.';
                status.classList.remove('hidden');
                return;
            }
            const payload = {
                package: selectedPackage,
                name: document.getElementById('input-name').value,
                email: document.getElementById('input-email').value,
                phone: document.getElementById('input-phone').value.trim(),
                date: document.getElementById('input-date').value,
                time: document.getElementById('input-time').value,
                currency: state.currency
            };
            const price = packagePrices[selectedPackage][state.currency];
            let paymentResponse = null;
            status.classList.add('hidden');
            submitButton.disabled = true;
            document.getElementById('booking-submit-label').textContent = 'Opening secure checkout…';
            try {
                const orderResponse = await fetch(apiUrl('/api/razorpay/order'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const order = await readPaymentResponse(orderResponse, 'Secure checkout returned an invalid response.');
                if (!orderResponse.ok) throw new Error(order.error || 'Secure checkout could not be started.');

                paymentResponse = await openRazorpayCheckout(order, payload);
                let verification;
                for (let attempt = 0; attempt < 5; attempt += 1) {
                    if (attempt) await new Promise((resolve) => window.setTimeout(resolve, 2000));
                    const verificationResponse = await fetch(apiUrl('/api/razorpay/verify'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(paymentResponse)
                    });
                    verification = await readPaymentResponse(verificationResponse, 'Payment verification returned an invalid response.');
                    if (!verificationResponse.ok || verification.verified !== true) {
                        throw new Error(verification.error || 'Payment could not be verified.');
                    }
                    if (verification.bookingStatus !== 'pending') break;
                }
                if (verification.bookingStatus !== 'booked') {
                    throw new Error('Your payment requires review.');
                }

                makeCalendarLinks(payload);
                document.getElementById('intake-form').classList.add('hidden');
                document.getElementById('confirm-name').textContent = payload.name;
                document.getElementById('confirm-pkg').textContent = payload.package;
                document.getElementById('confirm-price').textContent = price;
                document.getElementById('confirm-date').textContent = `${payload.date} at ${formatTimeInput(payload.time)} IST`;
                document.getElementById('modal-success').classList.remove('hidden');
                document.getElementById('modal-step-badge').textContent = 'Payment captured';
            } catch (error) {
                paymentReviewMessage = paymentResponse
                    ? `We could not finish saving your request after checkout. Do not pay again; contact us with payment reference ${paymentResponse.razorpay_payment_id || 'provided by Razorpay'}.`
                    : '';
                status.textContent = paymentReviewMessage || error.message;
                status.classList.remove('hidden');
                if (error.message.includes('just booked')) {
                    await populateTimeSlots();
                    status.textContent = error.message;
                    status.classList.remove('hidden');
                }
            } finally {
                submitButton.disabled = Boolean(paymentReviewMessage);
                document.getElementById('booking-submit-label').textContent = 'Request this appointment';
            }
        }

        document.getElementById('download-calendar-event').addEventListener('click', downloadCalendarEvent);

        window.addEventListener('pointermove', (event) => {
            if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;

            document.documentElement.style.setProperty('--pointer-x', `${event.clientX}px`);
            document.documentElement.style.setProperty('--pointer-y', `${event.clientY}px`);
        });
