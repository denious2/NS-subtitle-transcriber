@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==============================================================
echo  NS Subtitle Transcriber — установка Python-окружения (.venv_audio)
echo  Требуется Python 3.10+ (CPU PyTorch, Demucs, Whisper, torchaudio)
echo ==============================================================
echo.

if not exist ".venv_audio\Scripts\python.exe" (
  echo [1/3] Создаю виртуальное окружение .venv_audio ...
  python -m venv --system-site-packages .venv_audio
  if errorlevel 1 (
    echo [ERROR] Не удалось создать .venv_audio. Убедись, что Python 3.10+ установлен и добавлен в PATH.
    pause
    exit /b 1
  )
)

echo [2/3] Обновляю pip ...
.venv_audio\Scripts\python.exe -m pip install --upgrade pip

echo [3/3] Устанавливаю PyTorch/torchaudio (если отсутствуют), Demucs, faster-whisper, stable-ts, soundfile ...
.venv_audio\Scripts\python.exe -c "import torch, torchaudio" 2>nul
if errorlevel 1 (
  .venv_audio\Scripts\python.exe -m pip install --default-timeout=180 --retries 10 torch torchaudio --index-url https://download.pytorch.org/whl/cpu
)
.venv_audio\Scripts\python.exe -m pip install --default-timeout=180 --retries 10 --resume-retries 10 demucs faster-whisper stable-ts soundfile

if errorlevel 1 (
  echo.
  echo [ERROR] Ошибка установки зависимостей.
  pause
  exit /b 1
)

echo.
echo [OK] Готово! Теперь запускай start.bat
pause
