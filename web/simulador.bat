@echo off
rem Inicia o SIMULADOR de mesa Axios (NAO e a mesa real), para testar o copiloto.
rem No ISA, tela Mesa, conecte no IP 127.0.0.1.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao foi encontrado. Instale em https://nodejs.org e tente de novo.
  pause
  exit /b 1
)
node server/axios/simulator.js
pause
