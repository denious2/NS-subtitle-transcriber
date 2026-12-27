#!/usr/bin/env node
/**
 * NS Subtitle Transcriber — CLI-утилита (работает полностью локально без браузера)
 *
 * Примеры:
 *   1. Авто-черновик с нуля (Demucs + Whisper -> vocals.wav + lyrics.txt + subtitles.srt + words.json):
 *      node cli.js --audio song.mp3 --out ./out
 *   2. Фонемное выравнивание по готовому тексту (Demucs + Meta MMS_FA CTC, точность 15-40 мс):
 *      node cli.js --audio song.mp3 --lyrics lyrics.txt --out ./out
 *   3. Вход уже является дорожкой вокала (пропустить Demucs):
 *      node cli.js --audio vocals.wav --skip-demucs --lyrics lyrics.txt --out ./out
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const args = process.argv.slice(2);

function getFlag(name, fallback = null) {
  const i = args.indexOf(name);
  return (i >= 0 && i + 1 < args.length) ? args[i + 1] : fallback;
}
const hasFlag = (name) => args.includes(name);

function printHelp() {
  console.log(`
NS Subtitle Transcriber CLI v1.0 (100% локально на CPU)

Использование:
  node cli.js --audio <файл.mp3|.wav> [флаги]

Флаги:
  --audio <путь>       Входной аудиофайл (песня или готовый вокал) [обязательно]
  --lyrics <путь>      Готовый текст песни (.txt) -> запускает фонемный CTC Meta MMS_FA (15-40 мс)
                       (Если не указан -> запускает локальный Whisper --draft и создаёт lyrics.txt сам)
  --out <папка>        Папка вывода (по умолчанию: ./out/<имя_трека>)
  --skip-demucs        Входной файл уже вокал — пропустить Demucs
  --demucs-only        Только выделить vocals.wav
  --force-demucs       Пересчитать vocals.wav заново
  --language <код>     Язык: ru (по умолч.), en, de, fr, es, auto
  --model <имя>        Модель Whisper для черновика: turbo (по умолч.), medium, small
  --line-preset <тип>  Разбивка строк: as_heard (по умолч.) | phrase | short_1_2
  --lowercase          Без больших букв (по умолчанию выкл)
  --keep-punct         Оставить знаки препинания (по умолчанию убираются)
  --keep-numbers       Оставить цифры цифрами (по умолчанию преобразуются в слова)
`);
}

if (hasFlag('--help') || hasFlag('-h') || !args.length) {
  printHelp();
  process.exit(0);
}

const audioIn = getFlag('--audio');
if (!audioIn) {
  console.error('❌ Укажи входной файл: --audio <путь>');
  process.exit(1);
}
const audioPath = path.resolve(audioIn);
if (!fs.existsSync(audioPath)) {
  console.error('❌ Файл не найден:', audioPath);
  process.exit(1);
}

const candidatesPy = [
  process.env.NS_TRANSCRIBE_PYTHON,
  path.join(__dirname, '.venv_audio', 'Scripts', 'python.exe'),
  path.join(__dirname, '.venv_audio', 'bin', 'python'),
  path.resolve(__dirname, '..', '..', 'Icar-VB', '.venv_audio', 'Scripts', 'python.exe'),
  path.resolve(__dirname, '..', '..', 'Icar-VB', '.venv_audio', 'bin', 'python'),
].filter(Boolean);

const pyBin = candidatesPy.find((p) => fs.existsSync(p));
if (!pyBin) {
  console.error('❌ Python-окружение (.venv_audio) не найдено. Запусти setup-python.bat.');
  process.exit(1);
}

const candidatesCache = [
  process.env.NS_TRANSCRIBE_MODELS_CACHE,
  fs.existsSync(path.join(__dirname, '.models_cache')) ? path.join(__dirname, '.models_cache') : null,
  fs.existsSync(path.resolve(__dirname, '..', '..', 'Icar-VB', '.models_cache'))
    ? path.resolve(__dirname, '..', '..', 'Icar-VB', '.models_cache')
    : null,
].filter(Boolean);
const cacheDir = candidatesCache[0] || path.join(__dirname, '.models_cache');

const stem = path.parse(audioPath).name;
const outDir = path.resolve(getFlag('--out', path.join(__dirname, 'out', stem)));
fs.mkdirSync(outDir, { recursive: true });

const vocalsPath = path.join(outDir, 'vocals.wav');
const wordsPath = path.join(outDir, 'words.json');
const srtPath = path.join(outDir, 'subtitles.srt');
const lyricsOutPath = path.join(outDir, 'lyrics.txt');

const pyArgs = [
  path.join(__dirname, 'python', 'align_vocals.py'),
  '--audio', audioPath,
  '--vocals', vocalsPath,
  '--cache-dir', cacheDir,
  '--language', getFlag('--language', 'ru'),
  '--model', getFlag('--model', 'turbo'),
  '--line-preset', getFlag('--line-preset', 'as_heard'),
];

if (hasFlag('--skip-demucs')) pyArgs.push('--skip-demucs');
if (hasFlag('--force-demucs')) pyArgs.push('--force-demucs');
if (hasFlag('--lowercase')) pyArgs.push('--lowercase');
if (!hasFlag('--keep-punct')) pyArgs.push('--no-punct');
if (!hasFlag('--keep-numbers')) pyArgs.push('--numbers-to-words');

const lyricsIn = getFlag('--lyrics');
if (hasFlag('--demucs-only')) {
  pyArgs.push('--demucs-only');
} else if (lyricsIn) {
  const lp = path.resolve(lyricsIn);
  if (!fs.existsSync(lp)) {
    console.error('❌ Файл текста не найден:', lp);
    process.exit(1);
  }
  pyArgs.push('--engine', 'ctc', '--lyrics', lp, '--out-words', wordsPath, '--out-srt', srtPath);
} else {
  pyArgs.push('--draft', '--out-lyrics', lyricsOutPath, '--out-words', wordsPath, '--out-srt', srtPath);
}

console.log(`🎙️  NS Subtitle Transcriber CLI -> ${outDir}`);
const res = spawnSync(pyBin, pyArgs, { cwd: outDir, stdio: 'inherit' });
process.exit(res.status || 0);
