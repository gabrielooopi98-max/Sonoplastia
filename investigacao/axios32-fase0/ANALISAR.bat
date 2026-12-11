@echo off
setlocal
rem ISA Fase 0 - analisar o pacote trazido do netbook (roda no SEU computador).
rem Uso: arraste o arquivo ISA-fase0-....zip para cima deste arquivo, ou de dois cliques e escolha o .zip.
rem So le arquivos: nao conecta em nada.
cd /d "%~dp0"
title ISA Fase 0 - Analisar
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\analisar.ps1" -Zip "%~1"
echo.
pause
