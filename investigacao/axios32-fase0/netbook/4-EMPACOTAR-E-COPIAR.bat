@echo off
setlocal
rem ISA Fase 0 - Empacotar para enviar pelo Google Drive
rem Gera o .zip em C:\ISA-fase0-ENVIAR e confere. O envio ao Google Drive e feito a mao, pelo navegador.
rem Pede permissao de administrador (o pktmon exige) e chama ferramentas\fase0.ps1.
rem Nao envia nada para a mesa: so registra o trafego que o netbook ja troca com ela.
cd /d "%~dp0"
if not exist "%~dp0ferramentas\fase0.ps1" (
  echo.
  echo  Nao encontrei a pasta "ferramentas" ao lado deste arquivo.
  echo  Se a pasta veio do Google Drive como .zip: clique com o botao direito
  echo  no .zip, escolha "Extrair tudo" e rode os arquivos da pasta extraida.
  echo.
  pause
  exit /b
)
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
title ISA Fase 0 - Empacotar para o Google Drive
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ferramentas\fase0.ps1" -Etapa empacotar
echo.
pause
