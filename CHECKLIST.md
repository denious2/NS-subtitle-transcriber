# Чек-лист проекта: NS Subtitle Transcriber Studio

Отдельная автономная утилита (`D:\Antigravity\NS-tools\subtitle-transcriber`), объединяющая локальную автоматическую транскрибацию/выравнивание (Demucs + Whisper / фонемный CTC Meta `MMS_FA`) и визуальный браузерный редактор слов и слогов (`WORD_TUNER`).

## План и задачи

- [x] Проверить архитектуру соседних утилит `NS-tools` (`Broken-Robot`, `newsprint_cli`) и выдержать единый стиль (zero-dep Node.js сервер, `start.bat`, Newsprint Dark/Light UI).
- [x] **Ядро обработки (`python/align_vocals.py`):**
  - [x] Перенести проверенный движок (`Demucs` + `Meta MMS_FA CTC` + `faster-whisper --draft`).
  - [x] Поддержать флаг `--skip-demucs` (готовый вокал) и автоматическое слогоделение в `--draft` режиме.
  - [x] Добавить структурированные маркеры прогресса (`[STAGE] ...`) для живого лога в Web UI.
- [x] **Локальный сервер (`server.js`) и CLI (`cli.js`):**
  - [x] Zero-dependency HTTP-сервер (`node:http`) с автопоиском свободного порта (`--port 3060`).
  - [x] Автопоиск Python-окружения (`.venv_audio` локально → `NS_TRANSCRIBE_PYTHON` → фолбэк на `Icar-VB/.venv_audio`).
  - [x] API: `/api/status`, `/api/jobs/run`, `/api/jobs/:id`, `/api/jobs/:id/realign`, `/api/jobs/:id/cancel`, `/api/jobs/:id/file/:name`.
  - [x] Автономный `cli.js` для запуска из терминала без браузера.
- [x] **Единый Web UI (`public/index.html`):**
  - [x] База `WORD_TUNER v1.3` (Newsprint Dark/Light, dual-lane слова/слоги, `FIT`, миникарта, `LOOP`, `VOCALS/MIX`, `BEAT SNAP`, инспектор, экспорт).
  - [x] Шаг 1 в интерфейсе (модалка `⚡ АВТО-ТРАНСКРИБАЦИЯ`): загрузка трека или готового вокала, опциональный текст, живой лог, автоподгрузка `vocals.wav` + `mix` + `words.json` в редактор.
  - [x] Быстрое перевыравнивание текста (`⚡ ПЕРЕВЫРОВНЯТЬ ТЕКСТ CTC ~25с`) без повторного Demucs.
  - [x] Кнопки скачивания `vocals.wav`, `lyrics.txt`, `words.json`, `subtitles.srt`.
  - [x] Полное сохранение ручного режима (кнопки и Drag & Drop работают даже без сервера).
- [x] **Инфраструктура и документация:**
  - [x] `package.json`, `.gitignore`, `start.bat`, `setup-python.bat`.
  - [x] `README.md` со скриншотами обоих шагов, установкой (Windows/macOS/Linux), сценариями и CLI.
- [x] **Верификация:**
  - [x] End-to-end тест сервера, фонемного CTC и автоподгрузки в Chrome (`Page errors: 0`, точное попадание слогов на волну).
- [x] **Публикация на GitHub:**
  - [x] Инициализация git-репозитория и коммит `v1.0.0`.
