@echo off
rem Inicia o ISA: liga o servidor local e abre o navegador.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao foi encontrado. Instale a versao LTS em https://nodejs.org e tente de novo.
  pause
  exit /b 1
)
rem O servidor usa recursos do Node.js 16 ou mais novo.
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 16 ? 0 : 1)"
if errorlevel 1 (
  echo.
  echo Este computador tem o Node.js antigo:
  node --version
  echo O ISA precisa do Node.js 16 ou mais novo. Instale a versao LTS em https://nodejs.org
  echo Se este Windows for antigo demais para o Node.js, use a versao online do ISA, explicada no README.
  pause
  exit /b 1
)
start "" http://127.0.0.1:5173
node server.js
pause
