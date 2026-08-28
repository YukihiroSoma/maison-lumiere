# Maison Lumière

Сайт ресторана французской кухни: фронтенд на чистых HTML/CSS/JS +
бэкенд на Node.js без единой зависимости.

## Запуск

```bash
node server/server.js     # или npm start
# ➜ http://127.0.0.1:3000
```

Требуется Node.js ≥ 18.11.

## Структура

```
index.html about.html menu.html reserve.html privacy.html 404.html
css/style.css          — все стили
js/main.js             — интерактив (прелоадер, табы, форма, параллакс)
server/server.js       — статика + API
data/reservations.json — заявки (создаётся автоматически)
img/                   — иконки, og-обложка
robots.txt sitemap.xml manifest.webmanifest
```

## API

| Метод | Путь               | Описание |
|-------|--------------------|----------|
| POST  | `/api/reserve`     | Создать бронь. JSON: `{name, phone, date(YYYY-MM-DD), time(HH:MM), guests(1–40, допускает «5+»), comment?}` |
| GET   | `/api/reservations`| Без токена — только `count`. С заголовком `x-admin-token` — список (телефоны маскированы) |
| GET   | `/api/health`      | Статус сервера |

Ограничения: 5 POST/мин с одного IP, дубликаты (телефон+дата+время) в течение
10 минут → `409`, тело ≤ 10 КБ, хранилище ≤ 5 МБ.

## Переменные окружения

| Переменная    | По умолчанию   | Назначение |
|---------------|----------------|------------|
| `PORT`        | `3000`         | Порт |
| `HOST`        | `127.0.0.1`    | Интерфейс (для продакшена: `0.0.0.0`) |
| `ADMIN_TOKEN` | —              | Токен доступа к списку заявок |
| `DATA_DIR`    | `./data`       | Каталог хранения заявок |

## Аналитика

Все ключевые события (`cta_click`, `form_error`, `reserve_submit_success`,
`tel_click`, `menu_open`, `menu_tab_switch`) уходят в `window.dataLayer` —
подключите GTM/Метрику одним скриптом.
