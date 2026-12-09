@echo off
cd /d "%~dp0"

echo ============================================================
echo   AgenticCore - Veille et Sentiment de Marche (Projet #41)
echo ============================================================
echo.

if not exist ".\agentiqueProject\Scripts\activate.bat" (
    echo [ERREUR] Environnement virtuel introuvable : .\agentiqueProject\Scripts\activate.bat
    pause
    exit /b 1
)

call ".\agentiqueProject\Scripts\activate.bat"

echo [INFO] Chargement de FinBERT et demarrage de FastAPI sur http://127.0.0.1:8000 ...
echo [INFO] Le navigateur s'ouvrira automatiquement des que l'API sera prete.
echo.

start "" powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 60; $i++) { try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process 'http://127.0.0.1:8000'; break } } catch {}; Start-Sleep -Seconds 1 }"

uvicorn backend.api:app --reload --port 8000
