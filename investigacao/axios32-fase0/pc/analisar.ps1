# ISA - Fase 0: analisar o pacote trazido do netbook (roda no SEU computador).
#
# 1. Abre o .zip baixado do Google Drive (ou uma pasta já extraída).
# 2. Confere cada arquivo pelo MANIFESTO (hash SHA-256): a cópia chegou inteira?
# 3. Converte .etl -> .pcapng com o pktmon, se ainda não foi convertido.
# 4. Roda o analisador (só lê arquivos; nenhuma rede) e abre o relatório.
#
# Tudo fica em investigacao/axios32-fase0/capturas/, pasta que o .gitignore
# mantém FORA do GitHub (o repositório é público).

# Opções (para testes; o técnico não precisa delas):
#   -SemAbrir   não abre o Bloco de Notas no fim
#   -Destino    pasta onde extrair (padrão: capturas/ desta investigação)
# Código de saída: 0 = tudo certo; 1 = não analisou; 2 = analisou, mas a cópia não confere com o MANIFESTO.

param([string]$Zip, [switch]$SemAbrir, [string]$Destino)

$ErrorActionPreference = 'Stop'
$Raiz = Split-Path $PSScriptRoot -Parent
$Capturas = if ($Destino) { $Destino } else { Join-Path $Raiz 'capturas' }
$ruins = 0

function Write-Ok([string]$t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Write-Aviso([string]$t) { Write-Host "  [ATENÇÃO] $t" -ForegroundColor Yellow }
function Write-Erro([string]$t) { Write-Host "  [PROBLEMA] $t" -ForegroundColor Red }

Write-Host ''
Write-Host '  ISA Fase 0 - Analisar as gravações' -ForegroundColor Cyan
Write-Host ''

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Erro 'O Node.js não está instalado neste computador (https://nodejs.org).'
    exit 1
}

# ---------- 1. escolher o pacote
if (-not $Zip) {
    Add-Type -AssemblyName System.Windows.Forms
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Title = 'Escolha o pacote da Fase 0 (ISA-fase0-....zip)'
    $dlg.Filter = 'Pacote da Fase 0 (*.zip)|*.zip'
    if ($dlg.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { Write-Aviso 'Nenhum arquivo escolhido.'; exit 1 }
    $Zip = $dlg.FileName
}
if (-not (Test-Path $Zip)) { Write-Erro "Não encontrei: $Zip"; exit 1 }

New-Item -ItemType Directory -Force -Path $Capturas | Out-Null
if ((Get-Item $Zip).PSIsContainer) {
    $dest = (Resolve-Path $Zip).Path
} else {
    $dest = Join-Path $Capturas ([IO.Path]::GetFileNameWithoutExtension($Zip))
    # Mesmo código que o 4-EMPACOTAR mostrou no netbook: se bater, o arquivo do Drive é idêntico ao original.
    $codigo = (Get-FileHash $Zip -Algorithm SHA256).Hash.Substring(0, 12).ToUpper()
    Write-Ok "Código do pacote: $codigo (compare com o código que o técnico viu no netbook, se ele mandou)"
    Expand-Archive -Path $Zip -DestinationPath $dest -Force
    Write-Ok "Pacote extraído em $dest"
}

# ---------- 2. conferir o MANIFESTO
$manifesto = Join-Path $dest 'MANIFESTO.txt'
if (Test-Path $manifesto) {
    foreach ($linha in (Get-Content $manifesto -Encoding UTF8)) {
        if ($linha -notmatch '^([0-9a-f]{64})\s+(\d+)\s+(.+)$') { continue }
        $arq = Join-Path $dest $Matches[3].Trim()
        $esperado = $Matches[1]
        if (-not (Test-Path $arq)) { Write-Erro "Faltando: $($Matches[3])"; $ruins++; continue }
        if ((Get-FileHash $arq -Algorithm SHA256).Hash.ToLower() -ne $esperado) { Write-Erro "Diferente do original: $($Matches[3])"; $ruins++ }
    }
    if ($ruins -eq 0) { Write-Ok 'Todos os arquivos conferem com o MANIFESTO (cópia íntegra).' }
    else { Write-Aviso "$ruins arquivo(s) com problema: baixe o pacote de novo do Google Drive (ou peça para o técnico enviar outra vez)." }
} else {
    Write-Aviso 'Sem MANIFESTO.txt: não dá para conferir se a cópia está inteira.'
}

# ---------- 3. converter .etl -> .pcapng
$pendentes = @(Get-ChildItem $dest -Filter '*.etl' | Where-Object { -not (Test-Path ($_.FullName -replace '\.etl$', '.pcapng')) })
if ($pendentes.Count -gt 0) {
    if (-not (Get-Command pktmon -ErrorAction SilentlyContinue)) {
        Write-Erro 'Há arquivos .etl para converter, mas este Windows não tem o pktmon (precisa do Windows 10 1809+).'
    } else {
        foreach ($e in $pendentes) {
            $ErrorActionPreference = 'Continue'
            & pktmon etl2pcap $e.FullName --out ($e.FullName -replace '\.etl$', '.pcapng') 2>&1 | Out-Null
            $ErrorActionPreference = 'Stop'
        }
        $pendentes = @($pendentes | Where-Object { -not (Test-Path ($_.FullName -replace '\.etl$', '.pcapng')) })
        if ($pendentes.Count -gt 0) {
            Write-Aviso 'A conversão precisa de administrador: o Windows vai pedir permissão.'
            $lista = ($pendentes | ForEach-Object { "'" + $_.FullName + "'" }) -join ','
            $cmd = "foreach (`$f in @($lista)) { pktmon etl2pcap `$f --out (`$f -replace '\.etl$', '.pcapng') | Out-Null }"
            Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $cmd
        }
        $falta = @(Get-ChildItem $dest -Filter '*.etl' | Where-Object { -not (Test-Path ($_.FullName -replace '\.etl$', '.pcapng')) })
        if ($falta.Count -eq 0) { Write-Ok 'Arquivos .etl convertidos para .pcapng.' } else { Write-Erro ("Não converteram: {0}" -f (($falta | ForEach-Object Name) -join ', ')) }
    }
}

# ---------- 4. analisar
Write-Host ''
$ErrorActionPreference = 'Continue'
& node (Join-Path $Raiz 'analisar-captura.mjs') $dest
$codigoNode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$relatorio = Join-Path $dest 'resultado\relatorio-automatico.md'
if ($codigoNode -ne 0 -or -not (Test-Path $relatorio)) {
    Write-Erro 'O analisador não gerou o relatório (veja a mensagem acima).'
    exit 1
}
Write-Host ''
Write-Ok "Relatório: $relatorio"
Write-Host '  Ele contém dados da rede da igreja: NÃO publique. Para análise, compartilhe a pasta "resultado" só com quem preparou a Fase 0.' -ForegroundColor Yellow
if (-not $SemAbrir) { Start-Process notepad.exe $relatorio }
if ($ruins -gt 0) { exit 2 }
exit 0
