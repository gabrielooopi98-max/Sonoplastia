@echo off
rem Inicia o ISA: liga o servidor local e abre o navegador.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao foi encontrado. Instale a versao LTS em https://nodejs.org e tente de novo.
  pause
  exit /b 1
)
rem O copiloto da mesa precisa do Node.js 22 ou mais novo (WebSocket embutido).
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo.
  echo Este computador tem o Node.js antigo:
  node --version
  echo O ISA precisa do Node.js 22 ou mais novo. Instale a versao LTS em https://nodejs.org
  echo Observacao: o Node.js 22 exige Windows 10 ou 11.
  pause
  exit /b 1
)
start "" http://127.0.0.1:5173
node server.js
pause
