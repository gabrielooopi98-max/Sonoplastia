@echo off
setlocal
rem ISA Fase 0 - testa pktmon + conversao + analisador NESTE computador, antes do dia na igreja.
rem Manda 4 pings para o seu proprio roteador. Nao envolve a mesa.
cd /d "%~dp0"
rem Ja e administrador? (fltmc so funciona como administrador.) "elevado" evita pedir duas vezes.
if /i "%~1"=="elevado" goto :admin
fltmc >nul 2>&1
if errorlevel 1 (
  echo.
  echo  O Windows vai pedir permissao de administrador. Clique em SIM.
  set "ISA_BAT=%~f0"
  powershell -NoProfile -Command "try { Start-Process -FilePath $env:ISA_BAT -ArgumentList 'elevado' -Verb RunAs -ErrorAction Stop } catch { exit 1 }"
  if errorlevel 1 (
    echo.
    echo  A permissao foi negada: nada foi feito. Rode de novo e clique em SIM.
    pause
  )
  exit /b
)
:admin
title ISA Fase 0 - Autoteste
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\autoteste-pktmon.ps1"
echo.
pause
