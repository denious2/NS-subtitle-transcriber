/**
 * NS Subtitle Transcriber Studio — Local Node.js Server (zero external dependencies)
 * Объединяет:
 *   Шаг 1: Локальное выделение вокала (Demucs) + авто-транскрибация (Whisper --draft)
 *          или точное фонемное выравнивание слов и слогов (Meta MMS_FA CTC)
 *   Шаг 2: Встроенный визуальный редактор слов/слогов (WORD_TUNER) с автоподгрузкой результатов
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const WORKSPACE_DIR = path.join(__dirname, 'workspace');
const PY_SCRIPT = path.join(__dirname, 'python', 'align_vocals.py');

fs.mkdirSync(WORKSPACE_DIR, { recursive: true });

// === Поиск Python-окружения и кэша моделей ===
function resolvePythonEnv() {
  const candidatesPy = [
    process.env.NS_TRANSCRIBE_PYTHON,
    path.join(__dirname, '.venv_audio', 'Scripts', 'python.exe'),
    path.join(__dirname, '.venv_audio', 'bin', 'python'),
    path.resolve(__dirname, '..', '..', 'Icar-VB', '.venv_audio', 'Scripts', 'python.exe'),
    path.resolve(__dirname, '..', '..', 'Icar-VB', '.venv_audio', 'bin', 'python'),
  ].filter(Boolean);

  const pythonBin = candidatesPy.find((p) => fs.existsSync(p)) || null;

  const candidatesCache = [
    process.env.NS_TRANSCRIBE_MODELS_CACHE,
    fs.existsSync(path.join(__dirname, '.models_cache')) ? path.join(__dirname, '.models_cache') : null,
    fs.existsSync(path.resolve(__dirname, '..', '..', 'Icar-VB', '.models_cache'))
      ? path.resolve(__dirname, '..', '..', 'Icar-VB', '.models_cache')
      : null,
  ].filter(Boolean);

  const cacheDir = candidatesCache[0] || path.join(__dirname, '.models_cache');

  const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  const hasFfmpeg = ff.status === 0;

  return { pythonBin, cacheDir, hasFfmpeg };
}

const ENV_INFO = resolvePythonEnv();

// === Реестр задач ===
const jobs = new Map();

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'audio.mp3'));
  return base.replace(/[^\w.\-а-яА-ЯёЁ ]+/g, '_') || 'audio.mp3';
}

function parsePort() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--port' || args[i] === '-p') && args[i + 1]) {
      return Number(args[i + 1]);
    }
    if (/^\d+$/.test(args[i])) return Number(args[i]);
  }
  if (process.env.PORT) return Number(process.env.PORT);
  return 3060;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBodyBuffer(req, maxBytes = 400 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Файл слишком большой (лимит 400 МБ)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function mimeForExt(ext) {
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.srt': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
  };
  return map[ext.toLowerCase()] || 'application/octet-stream';
}

function serveFile(req, res, filePath, downloadName = null) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath);
  const headers = {
    'Content-Type': mimeForExt(ext),
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (downloadName) {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

function spawnAlignProcess(job, pyArgs) {
  if (!ENV_INFO.pythonBin) {
    job.status = 'error';
    job.stage = 'error';
    job.error = 'Python-окружение (.venv_audio) не найдено. Запусти setup-python.bat (см. README.md).';
    job.logs.push('❌ ' + job.error);
    return;
  }

  job.status = 'running';
  job.error = null;
  job.startedAt = Date.now();
  job.finishedAt = null;

  const proc = spawn(ENV_INFO.pythonBin, [PY_SCRIPT, ...pyArgs], {
    cwd: job.dir,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
  });
  job._proc = proc;

  const pushLines = (chunk) => {
    const lines = chunk.toString('utf8').replace(/\r/g, '\n').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      job.logs.push(line);
      if (job.logs.length > 250) job.logs.shift();
      const m = line.match(/^\[STAGE\]\s*(\w+):\s*(.*)$/);
      if (m) {
        job.stage = m[1];
        job.stageText = m[2];
      }
    }
  };

  proc.stdout.on('data', pushLines);
  proc.stderr.on('data', pushLines);

  proc.on('error', (err) => {
    job.status = 'error';
    job.stage = 'error';
    job.error = err.message;
    job.finishedAt = Date.now();
    job.logs.push('❌ Ошибка запуска Python: ' + err.message);
  });

  proc.on('close', (code) => {
    job._proc = null;
    job.finishedAt = Date.now();
    if (code === 0) {
      job.status = 'done';
      job.stage = 'done';
      job.stageText = 'Готово!';
      refreshJobFiles(job);
    } else {
      job.status = 'error';
      job.stage = 'error';
      job.error = `Процесс завершился с кодом ${code}`;
      job.logs.push('❌ ' + job.error);
    }
  });
}

function refreshJobFiles(job) {
  const exists = (name) => fs.existsSync(path.join(job.dir, name));
  job.files = {
    mix: job.mixFilename && exists(job.mixFilename) ? `/api/jobs/${job.id}/file/mix` : null,
    vocals: exists('vocals.wav') ? `/api/jobs/${job.id}/file/vocals.wav` : null,
    words: exists('words.json') ? `/api/jobs/${job.id}/file/words.json` : null,
    srt: exists('subtitles.srt') ? `/api/jobs/${job.id}/file/subtitles.srt` : null,
    lyrics: exists('lyrics.txt') ? `/api/jobs/${job.id}/file/lyrics.txt` : null,
  };
}

function jobPublicView(job) {
  refreshJobFiles(job);
  return {
    id: job.id,
    status: job.status,
    mode: job.mode,
    stage: job.stage,
    stageText: job.stageText,
    error: job.error,
    sourceName: job.sourceName,
    isVocalsInput: job.isVocalsInput,
    language: job.language,
    elapsedSec: job.startedAt ? Number((((job.finishedAt || Date.now()) - job.startedAt) / 1000).toFixed(1)) : 0,
    logs: job.logs.slice(-60),
    files: job.files,
  };
}

// === HTTP Router ===
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(urlObj.pathname);

    // 1. Статус окружения
    if (req.method === 'GET' && pathname === '/api/status') {
      const envNow = resolvePythonEnv();
      Object.assign(ENV_INFO, envNow);
      return sendJson(res, 200, {
        ok: true,
        serverMode: true,
        version: '1.0.0',
        pythonReady: Boolean(envNow.pythonBin),
        pythonBin: envNow.pythonBin,
        cacheDir: envNow.cacheDir,
        hasFfmpeg: envNow.hasFfmpeg,
      });
    }

    // 2. Шаг 1: Загрузка аудио (raw body) + метаданные в заголовках / query
    // Формат: POST /api/jobs/run?filename=...&language=ru&model=turbo&isVocals=0&mode=auto
    // Либо JSON { audioBase64, filename, lyrics, language, model, isVocals, mode }
    if (req.method === 'POST' && pathname === '/api/jobs/run') {
      const ct = String(req.headers['content-type'] || '');
      let audioBuf = null;
      let filename = 'track.mp3';
      let lyrics = '';
      let language = 'ru';
      let model = 'turbo';
      let isVocals = false;
      let mode = 'auto'; // 'auto' | 'draft' | 'ctc' | 'demucs_only'
      let linePreset = 'as_heard';
      let lowercase = false;
      let noPunct = true;
      let numbersToWords = true;

      if (ct.includes('application/json')) {
        const raw = await readBodyBuffer(req);
        const body = JSON.parse(raw.toString('utf8'));
        if (!body.audioBase64) return sendJson(res, 400, { error: 'Не передан аудиофайл' });
        audioBuf = Buffer.from(body.audioBase64, 'base64');
        filename = sanitizeFilename(body.filename || 'track.mp3');
        lyrics = String(body.lyrics || '').trim();
        language = String(body.language || 'ru');
        model = String(body.model || 'turbo');
        isVocals = Boolean(body.isVocals);
        mode = String(body.mode || 'auto');
        linePreset = String(body.linePreset || 'as_heard');
        lowercase = Boolean(body.lowercase);
        noPunct = body.noPunct !== undefined ? Boolean(body.noPunct) : true;
        numbersToWords = body.numbersToWords !== undefined ? Boolean(body.numbersToWords) : true;
      } else {
        audioBuf = await readBodyBuffer(req);
        if (!audioBuf.length) return sendJson(res, 400, { error: 'Пустой аудиофайл' });
        filename = sanitizeFilename(urlObj.searchParams.get('filename') || 'track.mp3');
        language = urlObj.searchParams.get('language') || 'ru';
        model = urlObj.searchParams.get('model') || 'turbo';
        isVocals = urlObj.searchParams.get('isVocals') === '1';
        mode = urlObj.searchParams.get('mode') || 'auto';
        linePreset = urlObj.searchParams.get('linePreset') || 'as_heard';
        lowercase = urlObj.searchParams.get('lowercase') === '1';
        noPunct = urlObj.searchParams.get('noPunct') !== '0';
        numbersToWords = urlObj.searchParams.get('numbersToWords') !== '0';
        const lyricsB64 = req.headers['x-lyrics-base64'];
        if (lyricsB64) {
          lyrics = Buffer.from(String(lyricsB64), 'base64').toString('utf8').trim();
        }
      }

      const jobId = crypto.randomBytes(5).toString('hex');
      const jobDir = path.join(WORKSPACE_DIR, jobId);
      fs.mkdirSync(jobDir, { recursive: true });

      const ext = path.extname(filename) || '.mp3';
      const mixFilename = isVocals ? `input_vocals${ext}` : `input_mix${ext}`;
      const audioPath = path.join(jobDir, mixFilename);
      fs.writeFileSync(audioPath, audioBuf);

      const vocalsPath = path.join(jobDir, 'vocals.wav');
      const wordsPath = path.join(jobDir, 'words.json');
      const srtPath = path.join(jobDir, 'subtitles.srt');
      const lyricsPath = path.join(jobDir, 'lyrics.txt');

      // Выбираем реальный режим
      let effectiveMode = mode;
      if (effectiveMode === 'auto') {
        effectiveMode = lyrics ? 'ctc' : 'draft';
      }

      const pyArgs = [
        '--audio', audioPath,
        '--vocals', vocalsPath,
        '--cache-dir', ENV_INFO.cacheDir,
        '--language', language,
        '--model', model,
        '--line-preset', ['as_heard', 'phrase', 'short_1_2'].includes(linePreset) ? linePreset : 'as_heard',
      ];

      if (isVocals) pyArgs.push('--skip-demucs');
      if (lowercase) pyArgs.push('--lowercase');
      if (noPunct) pyArgs.push('--no-punct');
      if (numbersToWords) pyArgs.push('--numbers-to-words');

      if (effectiveMode === 'demucs_only') {
        pyArgs.push('--demucs-only');
      } else if (effectiveMode === 'ctc') {
        if (!lyrics) return sendJson(res, 400, { error: 'Для режима CTC нужен текст песни (lyrics)' });
        fs.writeFileSync(lyricsPath, lyrics + '\n', 'utf8');
        pyArgs.push('--engine', 'ctc', '--lyrics', lyricsPath, '--out-words', wordsPath, '--out-srt', srtPath);
      } else {
        // draft: Demucs + Whisper -> lyrics.txt + words.json + subtitles.srt
        pyArgs.push('--draft', '--out-lyrics', lyricsPath, '--out-words', wordsPath, '--out-srt', srtPath);
      }

      const optsSummary = [
        `режим: ${effectiveMode.toUpperCase()}`,
        `пресет: ${linePreset}`,
        isVocals ? 'готовый вокал' : 'Demucs',
        lowercase ? 'lowercase' : null,
        noPunct ? 'без знаков' : 'со знаками',
        numbersToWords ? 'цифры→текст' : 'цифры как есть',
      ].filter(Boolean).join(', ');

      const job = {
        id: jobId,
        dir: jobDir,
        sourceName: filename,
        mixFilename,
        isVocalsInput: isVocals,
        language,
        mode: effectiveMode,
        status: 'queued',
        stage: 'queued',
        stageText: 'Запуск обработки...',
        error: null,
        logs: [`▶ Задача #${jobId}: ${filename} (${optsSummary})`],
        files: {},
        _proc: null,
      };
      jobs.set(jobId, job);
      spawnAlignProcess(job, pyArgs);
      return sendJson(res, 200, jobPublicView(job));
    }

    // 3. Перевыравнивание уже выделенного вокала по новому/правленному тексту (CTC за ~25 с, БЕЗ Demucs!)
    const realignMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/realign$/);
    if (req.method === 'POST' && realignMatch) {
      const job = jobs.get(realignMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Задача не найдена' });
      if (job.status === 'running') return sendJson(res, 409, { error: 'Задача ещё выполняется' });

      const raw = await readBodyBuffer(req, 5 * 1024 * 1024);
      const body = JSON.parse(raw.toString('utf8'));
      const lyrics = String(body.lyrics || '').trim();
      const language = String(body.language || job.language || 'ru');
      const linePreset = ['as_heard', 'phrase', 'short_1_2'].includes(body.linePreset) ? body.linePreset : 'as_heard';
      const lowercase = Boolean(body.lowercase);
      const noPunct = body.noPunct !== undefined ? Boolean(body.noPunct) : true;
      const numbersToWords = body.numbersToWords !== undefined ? Boolean(body.numbersToWords) : true;
      if (!lyrics) return sendJson(res, 400, { error: 'Текст песни пуст' });

      const vocalsPath = path.join(job.dir, 'vocals.wav');
      if (!fs.existsSync(vocalsPath)) {
        return sendJson(res, 400, { error: 'vocals.wav ещё не создан' });
      }

      const lyricsPath = path.join(job.dir, 'lyrics.txt');
      const wordsPath = path.join(job.dir, 'words.json');
      const srtPath = path.join(job.dir, 'subtitles.srt');
      fs.writeFileSync(lyricsPath, lyrics + '\n', 'utf8');

      job.mode = 'ctc';
      job.language = language;
      job.stage = 'align';
      job.stageText = 'Перевыравниваю слова и слоги (Meta MMS_FA CTC)...';
      job.logs.push('---');
      job.logs.push('⚡ Перевыравнивание CTC по обновлённому тексту (без повторного Demucs)...');

      const pyArgs = [
        '--audio', vocalsPath,
        '--vocals', vocalsPath,
        '--skip-demucs',
        '--cache-dir', ENV_INFO.cacheDir,
        '--engine', 'ctc',
        '--lyrics', lyricsPath,
        '--language', language,
        '--line-preset', linePreset,
        '--out-words', wordsPath,
        '--out-srt', srtPath,
      ];
      if (lowercase) pyArgs.push('--lowercase');
      if (noPunct) pyArgs.push('--no-punct');
      if (numbersToWords) pyArgs.push('--numbers-to-words');
      spawnAlignProcess(job, pyArgs);
      return sendJson(res, 200, jobPublicView(job));
    }

    // 4. Проверка статуса задачи
    const statusMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)$/);
    if (req.method === 'GET' && statusMatch) {
      const job = jobs.get(statusMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Задача не найдена' });
      return sendJson(res, 200, jobPublicView(job));
    }

    // 5. Отмена задачи
    const cancelMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/cancel$/);
    if (req.method === 'POST' && cancelMatch) {
      const job = jobs.get(cancelMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Задача не найдена' });
      if (job._proc) {
        try { job._proc.kill(); } catch (_) {}
        job.status = 'error';
        job.stage = 'cancelled';
        job.error = 'Остановлено пользователем';
        job.logs.push('⏹ Задача остановлена пользователем.');
      }
      return sendJson(res, 200, jobPublicView(job));
    }

    // 6. Выдача файлов задачи
    const fileMatch = pathname.match(/^\/api\/jobs\/([a-f0-9]+)\/file\/([^/]+)$/);
    if (req.method === 'GET' && fileMatch) {
      const job = jobs.get(fileMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Задача не найдена' });
      const key = fileMatch[2];
      const download = urlObj.searchParams.get('download') === '1';
      let target = null;
      let dlName = key;
      if (key === 'mix') {
        target = path.join(job.dir, job.mixFilename);
        dlName = job.sourceName;
      } else if (['vocals.wav', 'words.json', 'subtitles.srt', 'lyrics.txt'].includes(key)) {
        target = path.join(job.dir, key);
        const stem = path.parse(job.sourceName).name;
        if (key === 'vocals.wav') dlName = `${stem}_vocals.wav`;
        else if (key === 'subtitles.srt') dlName = `${stem}.srt`;
        else if (key === 'words.json') dlName = `${stem}_words.json`;
        else if (key === 'lyrics.txt') dlName = `${stem}_lyrics.txt`;
      } else {
        return sendJson(res, 403, { error: 'Недопустимое имя файла' });
      }
      return serveFile(req, res, target, download ? dlName : null);
    }

    // 7. Статика public/
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.resolve(PUBLIC_DIR, rel);
    if (!safePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    return serveFile(req, res, safePath);
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

// Автовыбор свободного порта (как в NS-Broken-Robot) + опциональное --open на фактическом порту
const shouldOpenBrowser = process.argv.includes('--open');

function openBrowserUrl(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (_) {}
}

function startListening(port, retries = 15) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && retries > 0) {
      startListening(port + 1, retries - 1);
    } else {
      console.error('❌ Ошибка запуска сервера:', err.message);
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    const url = `http://127.0.0.1:${addr.port}/`;
    console.log('');
    console.log('==============================================================');
    console.log(`  NS SUBTITLE TRANSCRIBER STUDIO v1.1`);
    console.log(`  Web UI:  ${url}`);
    console.log(`  Python:  ${ENV_INFO.pythonBin || 'НЕ НАЙДЕН (запусти setup-python.bat)'}`);
    console.log(`  Cache:   ${ENV_INFO.cacheDir}`);
    console.log(`  FFmpeg:  ${ENV_INFO.hasFfmpeg ? 'OK' : 'не найден (нужен для mp3/m4a)'}`);
    console.log('==============================================================');
    console.log('');
    if (shouldOpenBrowser) openBrowserUrl(url);
  });
}

startListening(parsePort());
