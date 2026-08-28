/* ============================================================
   MAISON LUMIÈRE — main.js
   ============================================================ */

const $  = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hasIO = 'IntersectionObserver' in window;

/* ---------- Аналитика (хук: подставьте свой счётчик) ----------
   Все события стекают в window.dataLayer — совместимо с GTM/gtag/Я.Метрика. */
window.dataLayer = window.dataLayer || [];
function track(event, payload = {}) {
  window.dataLayer.push({ event, ...payload });
}

/* ---------- Прелоадер ----------
   Блокировку скролла ставит сам JS (не разметка!) и снимает гарантированно.
   Полная заставка — один раз за сессию, дальше мгновенный показ контента. */
(function intro() {
  const preloader = $('#preloader');
  const finish = () => {
    document.body.classList.remove('no-scroll');
    document.body.classList.add('loaded');
    if (preloader) preloader.classList.add('done');
  };

  let seen = false;
  try {
    seen = Boolean(sessionStorage.getItem('mlIntro'));
    if (!seen) sessionStorage.setItem('mlIntro', '1');
  } catch (_) { /* приватный режим */ }

  if (seen || reduceMotion) {
    if (preloader) preloader.remove();
    finish();
    return;
  }

  setTimeout(finish, 1400);
})();

/* ---------- Шапка при скролле ---------- */
const header = $('#header');

if (header) {
  const onScrollHeader = () => {
    header.classList.toggle('scrolled', window.scrollY > 40);
  };
  window.addEventListener('scroll', onScrollHeader, { passive: true });
  onScrollHeader();
}

/* ---------- Мобильное меню ---------- */
const burger     = $('#burger');
const mobileMenu = $('#mobileMenu');

if (burger && mobileMenu) {
  const pageMain   = $('main');
  const pageFooter = $('footer');
  const skipLink   = $('.skip-link');
  const supportsInert = 'inert' in HTMLElement.prototype;

  const logo     = $('.logo');
  const call     = $('.header__call');
  const setInertOutside = (on) => {
    try {
      [pageMain, pageFooter, skipLink, logo, call].forEach(el => {
        if (el) el.inert = on;
      });
    } catch (_) { /* нет поддержки */ }

    // Fallback для браузеров без inert: прячем контент из табуляции и с экрана.
    // Оверлей непрозрачный, поэтому визуально это безопасно.
    if (!supportsInert && !reduceMotion) {
      [pageMain, pageFooter, logo, call].forEach(el => {
        if (el) el.style.visibility = on ? 'hidden' : '';
      });
    }
  };

  const toggleMenu = (open) => {
    burger.classList.toggle('open', open);
    mobileMenu.classList.toggle('open', open);

    // Волна раскрытия стартует точно от кнопки бургера
    if (open) {
      const r = burger.getBoundingClientRect();
      mobileMenu.style.setProperty('--bx', `${Math.round(r.left + r.width / 2)}px`);
      mobileMenu.style.setProperty('--by', `${Math.round(r.top + r.height / 2)}px`);
    }

    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    document.body.classList.toggle('no-scroll', open);
    setInertOutside(open);

    if (open) {
      track('menu_open');
      // Фокус внутрь диалога после завершения анимации раскрытия
      setTimeout(() => {
        const first = $('.mobile-menu__link', mobileMenu);
        if (first) first.focus({ preventScroll: true });
      }, reduceMotion ? 0 : 450);
    } else {
      burger.focus({ preventScroll: true });
    }
  };

  burger.addEventListener('click', () =>
    toggleMenu(!mobileMenu.classList.contains('open'))
  );

  // Закрываем по любой ссылке внутри меню (включая телефон в подвале)
  $$('.mobile-menu a', mobileMenu.parentElement).forEach(link =>
    link.addEventListener('click', () => toggleMenu(false))
  );

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && mobileMenu.classList.contains('open')) toggleMenu(false);
  });
}

/* ---------- Кастомный курсор ---------- */
if (matchMedia('(pointer: fine)').matches && !reduceMotion) {
  const dot  = $('.cursor-dot');
  const ring = $('.cursor-ring');

  let x = innerWidth / 2, y = innerHeight / 2;
  let rx = x, ry = y;

  window.addEventListener('mousemove', e => {
    x = e.clientX;
    y = e.clientY;
    dot.style.transform = `translate(${x}px, ${y}px)`;
  }, { passive: true });

  let running = true;
  (function loop() {
    if (!running) return;
    if (!document.hidden) {
      rx += (x - rx) * 0.16;
      ry += (y - ry) * 0.16;
      ring.style.transform = `translate(${rx}px, ${ry}px)`;
    }
    requestAnimationFrame(loop);
  })();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !running) { running = true; requestAnimationFrame(loop); }
    if (document.hidden) running = false;
  });

  const hoverables = 'a, button, [data-cursor]';

  document.addEventListener('mouseover', e => {
    if (e.target.closest(hoverables)) ring.classList.add('hover');
  });
  document.addEventListener('mouseout', e => {
    if (e.target.closest(hoverables)) ring.classList.remove('hover');
  });
} else {
  $$('.cursor-dot, .cursor-ring').forEach(el => el.remove());
}

/* ---------- Появление элементов при скролле ---------- */
if (hasIO) {
  const io = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });

  $$('.reveal').forEach(el => {
    if (el.dataset.delay) el.style.setProperty('--d', el.dataset.delay);
    io.observe(el);
  });
} else {
  // Без IntersectionObserver показываем всё сразу
  $$('.reveal').forEach(el => el.classList.add('is-visible'));
}

/* ---------- Пауза бегущей строки вне вьюпорта ---------- */
const marquee = $('.marquee');
if (marquee && hasIO && !reduceMotion) {
  new IntersectionObserver(entries => {
    entries.forEach(entry => {
      marquee.classList.toggle('is-paused', !entry.isIntersecting);
    });
  }, { threshold: 0 }).observe(marquee);
}

/* ---------- Параллакс ----------
   Базовая позиция и половина высоты кэшируются: чтение layout только
   на resize/load, в скролле — чистая запись без reflow. */
if (!reduceMotion && hasIO !== null) {
  const items = $$('[data-parallax]').map(el => ({
    el,
    speed: parseFloat(el.dataset.parallax),
    base: 0,
    halfH: 0,
    last: 0
  }));

  if (items.length) {
    const measure = () => {
      items.forEach(it => {
        const rect = it.el.getBoundingClientRect();
        it.base  = rect.top + window.scrollY - it.last;
        it.halfH = it.el.offsetHeight / 2;
      });
    };

    let ticking = false;

    const paint = () => {
      const viewCenter = window.scrollY + window.innerHeight / 2;
      items.forEach(it => {
        const offset = (it.base + it.halfH - viewCenter) * it.speed * -1;
        it.last = offset;
        it.el.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
      });
      ticking = false;
    };

    const onScroll = () => {
      if (!ticking) {
        requestAnimationFrame(paint);
        ticking = true;
      }
    };

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { measure(); paint(); }, 120);
    });

    measure();
    window.addEventListener('load', measure);
    window.addEventListener('scroll', onScroll, { passive: true });
    paint();
  }
}

/* ---------- Счётчики ----------
   В разметке сразу финальные числа (честно без JS),
   анимация — приятный бонус; на время анимации цифры скрыты от скринридера. */
if (hasIO && !reduceMotion) {
  const counterIO = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      animateCounter(entry.target);
      counterIO.unobserve(entry.target);
    });
  }, { threshold: 0.6 });

  $$('[data-counter]').forEach(el => counterIO.observe(el));
}

function animateCounter(el) {
  const target = parseInt(el.dataset.counter, 10);
  const dur    = 1700;
  const start  = performance.now();

  el.setAttribute('aria-hidden', 'true');

  const step = now => {
    const p    = Math.min((now - start) / dur, 1);
    const ease = 1 - Math.pow(1 - p, 3); // easeOutCubic
    el.textContent = Math.round(target * ease);
    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      el.textContent = target;
      el.removeAttribute('aria-hidden');
    }
  };
  requestAnimationFrame(step);
}

/* ---------- Табы меню ---------- */
const tabs       = $$('.tab');
const menuPanels = $$('.menu-panel');

function activateTab(tab) {
  tabs.forEach(t => {
    const active = t === tab;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', String(active));
    t.setAttribute('tabindex', active ? '0' : '-1');
  });

  menuPanels.forEach(panel => {
    const active = panel.id === tab.dataset.tab;
    panel.classList.toggle('is-active', active);
    panel.toggleAttribute('hidden', !active);
  });
}

tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => {
    activateTab(tab);
    track('menu_tab_switch', { tab: tab.dataset.tab });
  });

  tab.addEventListener('keydown', e => {
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    if (e.key === 'ArrowLeft')  next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (e.key === 'Home')       next = tabs[0];
    if (e.key === 'End')        next = tabs[tabs.length - 1];

    if (next) {
      e.preventDefault();
      next.focus();
      activateTab(next);
    }
  });
});

/* ---------- CTA и телефоны: события аналитики ---------- */
// Якорные кнопки (#...) и внутренние переходы в меню не считаем CTA
$$('a[href*="reserve"]:not([href^="#"])').forEach(a => {
  a.addEventListener('click', () => {
    const section = a.closest('section');
    const zone = a.closest('.mobile-menu') ? 'mobile_menu'
      : a.closest('header') ? 'header'
      : a.closest('footer') ? 'footer'
      : (section && section.id) || 'page';
    track('cta_click', { position: zone });
  });
});
$$('a[href^="tel:"]').forEach(a =>
  a.addEventListener('click', () => track('tel_click'))
);

/* ---------- Форма бронирования ---------- */
const reserveForm = $('#reserveForm');

if (reserveForm) {
  const statusEl  = $('.form__status', reserveForm);
  const submitBtn = $('button[type="submit"]', reserveForm);
  const API_URL   = '/api/reserve';

  const WORK_OPEN  = 12 * 60;         // 12:00
  const WORK_CLOSE = 23 * 60 + 30;    // 23:30

  const toMinutes = t => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  };

  const setError = (input, hasError) => {
    input.classList.toggle('error', hasError);
    input.setAttribute('aria-invalid', String(hasError));
    const wrap = input.closest('.field, .field-col');
    if (wrap) wrap.classList.toggle('has-error', hasError);
  };

  // Дата не раньше «сегодня» по часам ресторана — как на сервере
  const dateInput = reserveForm.elements.date;
  if (dateInput) {
    try {
      dateInput.min = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
    } catch (_) {
      const now = new Date();
      dateInput.min = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
  }

  // Предзаполнение из промо-ссылок вида reserve.html?offer=tasting-set
  const offers = {
    'tasting-set': 'Интересует дегустационный сет (четверг, 19:00)'
  };
  const offerKey = new URLSearchParams(location.search).get('offer');
  if (offerKey && offers[offerKey]) {
    reserveForm.elements.comment.value = offers[offerKey];
    track('offer_prefill', { offer: offerKey });
  }

  const setStatus = (text, ok = false) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('ok', ok);
  };

  const applyServerFieldErrors = (fields) => {
    Object.entries(fields || {}).forEach(([field]) => {
      const input = reserveForm.elements[field];
      if (input) setError(input, true);
    });
    setStatus('Проверьте выделенные поля.');
    track('form_error', { source: 'server' });
    const firstBad = $('.error', reserveForm);
    if (firstBad) firstBad.focus();
  };

  const showSuccess = (payload) => {
    // Только textContent — никакого HTML из пользовательского ввода
    setStatus(
      `${payload.name}, заявка принята! Администратор перезвонит в течение 15 минут.`,
      true
    );
    if (statusEl) statusEl.focus();

    // Форму не стираем — удобно бронировать ещё один стол
    submitBtn.disabled = true;
    submitBtn.classList.add('is-loading');
    const label = submitBtn.querySelector('span');
    label.textContent = 'Заявка отправлена';

    setTimeout(() => {
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-loading');
      label.textContent = 'Отправить заявку';
      setStatus('');
    }, 4000);
  };

  reserveForm.addEventListener('submit', async e => {
    e.preventDefault();

    const f      = reserveForm.elements;
    const name   = f.name;
    const phone  = f.phone;
    const date   = f.date;
    const time   = f.time;
    const guests = f.guests;

    // Имя: минимум 2 символа
    setError(name, name.value.trim().length < 2);

    // Телефон: минимум 10 цифр
    setError(phone, phone.value.replace(/\D/g, '').length < 10);

    // Дата обязательна и не раньше min
    setError(date, Boolean(!date.value) || Boolean(date.min && date.value < date.min));

    // Гости обязательны
    setError(guests, !guests.value);

    // Время обязательно и в рабочих часах
    const mins = toMinutes(time.value);
    setError(time, mins === null || mins < WORK_OPEN || mins > WORK_CLOSE);

    const invalid = [name, phone, date, guests, time].some(i => i.classList.contains('error'));

    if (invalid) {
      setStatus('Проверьте выделенные поля.');
      track('form_error', { source: 'client' });
      const firstBad = $('.error', reserveForm);
      if (firstBad) firstBad.focus();
      return;
    }

    const payload = {
      name:    name.value.trim(),
      phone:   phone.value.trim(),
      date:    date.value,
      time:    time.value,
      guests:  guests.value,
      comment: f.comment.value.trim()
    };

    const isHttp = location.protocol === 'http:' || location.protocol === 'https:';

    if (!isHttp) {
      // Статичный режим (открыт как файл) — без бэкенда
      showSuccess(payload);
      return;
    }

    submitBtn.disabled = true;
    submitBtn.classList.add('is-loading');
    setStatus('Отправляем заявку...');
    submitBtn.querySelector('span').textContent = 'Отправляем...';

    // Запрос не может висеть вечно: 15 секунд — и честная ошибка
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const res  = await fetch(API_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
        signal:  controller.signal
      });
      clearTimeout(timeoutId);
      const data = await res.json();

      if (!res.ok || !data.ok) {
        // Сервер вернул ошибки конкретных полей — подсвечиваем их
        if (res.status === 422 && data.fields) {
          applyServerFieldErrors(data.fields);

          submitBtn.disabled = false;
          submitBtn.classList.remove('is-loading');
          submitBtn.querySelector('span').textContent = 'Отправить заявку';
          return;
        }
        throw new Error(data.error || 'Ошибка сервера');
      }

      track('reserve_submit_success');
      showSuccess(payload);
    } catch (err) {
      clearTimeout(timeoutId);
      console.error(err);
      track('form_error', { source: err.name === 'AbortError' ? 'timeout' : 'network' });
      setStatus(err.name === 'AbortError'
        ? 'Сервер не отвечает. Позвоните нам: +7 (495) 123-45-67.'
        : 'Не удалось отправить заявку. Позвоните нам: +7 (495) 123-45-67.');
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-loading');
      submitBtn.querySelector('span').textContent = 'Отправить заявку';
    }
  });

  $$('input, select, textarea', reserveForm).forEach(input =>
    input.addEventListener('input', () => setError(input, false))
  );
}

/* ---------- Год в футере ---------- */
const yearEl = $('#year');
if (yearEl) yearEl.textContent = new Date().getFullYear();
