# Changelog

Формат — [Keep a Changelog](https://keepachangelog.com/uk/1.1.0/), версії плагінів — [semver](https://semver.org/lang/uk/). Кожен плагін версіонується окремо; запис позначає, якого плагіна він стосується.

## [Unreleased]

### Changed (English)

- `af-core` 0.5.0, `af-handoff` 0.3.0, `af-controls` 0.2.0, `af-metrics` 0.4.0: everything the model or the user sees is in English — global rules (plus rule 8: reply in the user's language, code and commits in English), card and handoff templates, skills and their references, eval prompts, hook and script messages, snapshot headings, report texts. `plugin-audit` verdicts are `keep / review / remove`. Behavior is unchanged; inflection-aware hint matching still supports Ukrainian aliases. Existing cards and knowledge records are not touched; `index` regenerates `_topic.md`, `_index.md` and the card's Knowledge section in English.
- Repository: the `names` check reads only the local list `~/ai-foundation-data/private-names.txt`; `.private-names.json`, the HMAC key, `names:update` and the `AF_NAMES_KEY` CI secret are removed. Without the list the check is skipped, including in CI.

### Додано (плагіни)

- `af-metrics` 0.3.0: скіл `plugin-audit` і скрипт `scripts/plugin-audit.ts` (`npm run metrics:audit`) — аудит встановлених плагінів, особистих скілів, агентів і команд та MCP-серверів. Використання за транскриптами (скіли, субагенти, слеш-команди, виклики й помилки MCP, відмови наших хуків), оцінка символів на старті (описи в списку + інструкції MCP з транскриптів; точне — `/context`), конфлікти з нашими правилами (хуки SessionStart/UserPromptSubmit поруч з af-core, PreToolUse на Read/Edit/Write поруч з env-guard, згадка субагентів, однакові назви скілів). Вердикт «лишити / переглянути / прибрати» з числами; «прибрати» — лише за вікна ≥ 14 днів і не для наших `af-*`. Вікно — 30 днів, `--days`, `--since`, `--all`. Значення `env` і заголовків MCP та шляхи проєктів з `~/.claude.json` не виводяться. Скрипт нічого не видаляє; скіл питає про кожен елемент окремо. Eval-кейси: підтвердження перед видаленням і питання, на яке скіл не спрацьовує.
- `af-handoff` 0.2.0: автоматичні знімки сесії з транскрипту, без моделі — `PreCompact` і `SessionEnd` (`clear`) зберігають останні запити, задачі, змінені й прочитані файли, прочитані записи знань, кандидатів і останню відповідь (до 4 000 символів) у `~/ai-foundation-data/projects/<клієнт>/<проєкт>/handoff/` (незареєстровані теки — окремо, в `unregistered/`). `SessionStart`: після стиснення повертає знімок цієї сесії, після `/clear` — лише вказівку на свіжий знімок, на новому старті — на ручний handoff за тиждень. Скіл `handoff` пише ручний handoff за шаблоном; наступний крок і відкриті питання перед записом узгоджує з користувачем (eval-кейс `01-handoff-asks`). Зберігаються останні 20 автоматичних знімків.
- `af-core` 0.4.1: визначення проєкту винесено в спільний `shared/project-registry.ts` (копії в `af-core` і `af-handoff`); поведінка не змінилась.
- `af-metrics` 0.2.0: обсяг результатів інструментів у символах (за інструментом); Read/Grep/Glob до першої правки — середнє на сесію з правками; читання записів бази знань (`проєкт: …` / `клієнт: …`, без назв). Метрики для перевірки ADR 0004 (п. 9).
- `af-core` 0.4.0: підказки на записи знань без моделі — `UserPromptSubmit` за назвами й `aliases` (з урахуванням закінчень: «деплою» ~ «деплой»), `PostToolUse` для Read/Edit/Write, коли файл під `paths` запису проєкту. Не більше трьох записів; уже підказане чи прочитане в сесії не повторюється; `/clear` і стиснення скидають стан (`CLAUDE_PLUGIN_DATA`). Хук `Stop` одним рядком нагадує користувачу про нових кандидатів у `_inbox/`; дрібні правки без питання пишуться в журнал `knowledge/_changes.md`.
- `af-controls` 0.1.3: оновлена копія спільної обв'язки хуків (контекст і для `PostToolUse`, рядок користувачу для будь-якої події); поведінка `env-guard` не змінилась.
- `af-core` 0.3.0: скіл `project-knowledge` — реєстрація проєкту (за git remote, наявне в `projects.json` не перезаписує), картка за шаблоном, записи знань з джерелами, перевірка застарілих записів і перенесення з auto memory через кандидати `_inbox/`; усе — з затвердженням користувача. Скрипт `scripts/knowledge.ts` (`where`, `register`, `index`, `stale`) генерує `_topic.md`, `_index.md` і розділ «Знання» картки. Eval-кейси: запис знань і питання, на яке скіл не має спрацьовувати.
- `af-core` 0.2.0: хук SessionStart — глобальні правила (`context/global-rules.md`) і картка проєкту з `~/ai-foundation-data/projects/<клієнт>/<проєкт>/context.md`; проєкт визначається за реєстром `projects.json` (git remote, worktree, запасний варіант — шлях); деградація без блокування. Шаблон картки — `templates/context.md`.
- Спільна обв'язка хуків: результат `context` (additionalContext для SessionStart і UserPromptSubmit + рядок користувачу); копія тепер і в `af-core`.

### Змінено

- `af-controls` 0.1.2: ім'я хука в причині відмови більше не дублюється (`[af-controls/env-guard] Читання й редагування …`) — перевірено в живій сесії.
- `af-controls` 0.1.1: причина відмови хука починається з його імені (`[af-controls/env-guard] …`) — аналізатор історії бачить, який бар'єр відмовив (урок L2 roadmap друга).
- `af-metrics` 0.1.1: відмови хуків розрізняються за іменем нашого хука (`hook / hook:PreToolUse / af-controls/env-guard`); відмови сторонніх хуків — як і раніше, `hook / hook:PreToolUse`.

### Додано

- Репозиторій: перевірка `skills` — `name` збігається з текою, посилання на файли скіла існують, блоки коду закриті.
- Репозиторій: перевірка `budget` — глобальні правила й шаблон картки проєкту вкладаються в бюджет SessionStart (попередження).
- Репозиторій: перевірка `versions` — змінений плагін (крім `tests/`, `evals/`, `README.md`) потребує нової версії; база — `--base` у CI або upstream гілки локально.
- Репозиторій: перевірка `names` — назви клієнтів і проєктів не потрапляють у публічний репо. Список лише локально, у репо — HMAC-відбитки `.private-names.json`; CI перевіряє з секретом `AF_NAMES_KEY`, нові коміти — за діапазоном. `npm run names:update`, git-хук `pre-push` (`npm run hooks:install`).

## [0.1.0] — 2026-11-20

Перший реліз усіх чотирьох плагінів (`af-core`, `af-controls`, `af-handoff`, `af-metrics` — 0.1.0). Етап 1 «каркас» завершено.

### Додано

- Каркас репозиторію: маркетплейс `ai-foundation`, порожні плагіни `af-core`, `af-controls`, `af-handoff`, `af-metrics` (усі 0.1.0).
- `npm run validate`: власні перевірки маніфестів, скілів і хуків, `claude plugin validate --strict` для маркетплейсу й кожного плагіна, `tsc --noEmit`, сканер секретів, тести; `npm test`.
- Спільний код: `shared/` + мапа `shared/sync.json`, копії в `plugins/<плагін>/lib/shared/`; `npm run sync` і `--check` (ловить змінені, відсутні й зайві копії).
- `shared/hook-runtime.ts`: обв'язка хуків — безпечна деградація (код 0 і повідомлення), блокування лише через JSON-рішення, вхід хука ніколи не виводиться.
- **af-controls:** хук `env-guard` (PreToolUse) блокує читання й редагування `.env`, `.env.*`, `*.env`, `.envrc`; дозволяє `.env.example`/`.sample`/`.template`/`.dist`.
- CI (GitHub Actions): `npm run validate` на Ubuntu і Windows з Node 22.18 і 24, Claude Code — закріплена версія з `package.json`; щотижневий не блокуючий прогін на Claude Code `@latest`.
- `validate`: перевірка фікстур за білим списком — лише заглушки `<fixture>`, шляхи під `/fixtures/`, короткі токени; e-mail, реальні шляхи й вільний текст — помилка.
- **af-metrics:** аналізатор історії сесій, режим `--inventory` (`npm run metrics:inventory`): опис транскриптів агрегатами — типи записів, ключі без значень, переліки, версії, розташування файлів; без текстів, шляхів і назв проєктів.
- **af-metrics:** режим метрик (`npm run metrics:baseline`): сесії, промпти людини й інші, відповіді й токени по моделях, вартість, активний час, інструменти (MCP — за сервером), скіли, субагенти, помилки інструментів, API й хуків, відмови з причиною, стиснення, ходи й раунди правок; розрізи по тижнях, проєктах і точках входу; `--since`, `--anonymize`. Звіт — `baseline-<дата>.json` і `.md` у `~/ai-foundation-data/metrics/`.
