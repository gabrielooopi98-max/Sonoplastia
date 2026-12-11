# ISA - Fase 0: AUTOTESTE das ferramentas no SEU computador (não envolve a mesa).
#
# Antes do dia na igreja, confere que a cadeia inteira funciona neste Windows:
#   pktmon (gravar) -> etl2pcap (converter) -> analisar-captura.mjs (ler).
# Para ter o que gravar, manda 4 pings para o SEU roteador (o mesmo que o
# Windows usa para acessar a internet). Nada é enviado para nenhum outro lugar.
#
# Resultado: só diz se as FERRAMENTAS funcionam. Não diz nada sobre a Axios 32.

$ErrorActionPreference = 'Stop'
$Raiz = Split-Path $PSScriptRoot -Parent
$Dir = Join-Path $Raiz 'capturas\autoteste-pktmon'

function Write-Ok([string]$t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Write-Erro([string]$t) { Write-Host "  [FALHOU] $t" -ForegroundColor Red }
function Invoke-Pktmon([string[]]$a) {
    $ErrorActionPreference = 'Continue'
    $s = & pktmon @a 2>&1 | Out-String
    return [pscustomobject]@{ Codigo = $LASTEXITCODE; Saida = $s.Trim() }
}

Write-Host ''
Write-Host '  ISA Fase 0 - Autoteste das ferramentas (pktmon + conversão + analisador)' -ForegroundColor Cyan
Write-Host ''

$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Erro 'Precisa de administrador (use o .bat).'; exit 1 }
if (-not (Get-Command pktmon -ErrorAction SilentlyContinue)) { Write-Erro 'pktmon não existe neste Windows.'; exit 1 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Erro 'Node.js não instalado.'; exit 1 }

$gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1).NextHop
if (-not $gw -or $gw -eq '0.0.0.0') { Write-Erro 'Não achei o roteador deste computador (está sem rede?).'; exit 1 }

$f = Invoke-Pktmon @('filter', 'list')
if ($f.Saida -match '\d+\.\d+\.\d+\.\d+') {
    Write-Host '  Já existem filtros do pktmon neste computador:' -ForegroundColor Yellow
    Write-Host $f.Saida
    if ((Read-Host '  Eles serão apagados no fim. Continuar? (s/N)').Trim().ToUpper() -ne 'S') { exit 1 }
}

if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$etl = Join-Path $Dir '00-autoteste.etl'
$pcap = Join-Path $Dir '00-autoteste.pcapng'

Invoke-Pktmon @('stop') | Out-Null
try {
    $r = Invoke-Pktmon @('filter', 'add', 'ISA-AUTOTESTE', '-i', $gw)
    if ($r.Codigo -ne 0) { throw "filtro: $($r.Saida)" }
    $r = Invoke-Pktmon @('start', '--capture', '--comp', 'nics', '--pkt-size', '0', '--file-name', $etl)
    if ($r.Codigo -ne 0) { throw "pktmon start: $($r.Saida)" }
    Write-Ok 'Gravação iniciada (mesmos parâmetros usados no netbook).'
    & ping -n 4 $gw | Out-Null
    Start-Sleep -Seconds 1
} finally {
    Invoke-Pktmon @('stop') | Out-Null
    Invoke-Pktmon @('filter', 'remove') | Out-Null
}
Write-Ok 'Gravação parada e filtro removido.'

Invoke-Pktmon @('etl2pcap', $etl, '--out', $pcap) | Out-Null
if (-not (Test-Path $pcap)) { Write-Erro 'A conversão etl2pcap não gerou o .pcapng.'; exit 1 }
Write-Ok ('Conversão OK ({0:N0} bytes).' -f (Get-Item $pcap).Length)

& node (Join-Path $Raiz 'analisar-captura.mjs') $Dir | Out-Null
$rel = Join-Path $Dir 'resultado\relatorio-automatico.md'
if (-not (Test-Path $rel)) { Write-Erro 'O analisador não gerou o relatório.'; exit 1 }
$texto = Get-Content $rel -Raw -Encoding UTF8
if ($texto -match '\|\s*00-autoteste\.pcapng\s*\|\s*\w+\s*\|\s*(\d+)\s*\|' -and [int]$Matches[1] -gt 0) {
    $n = [int]$Matches[1]
    if ($texto -match '(\d+) ICMP' -and [int]$Matches[1] -ge 4) {
        Write-Ok "O analisador leu a gravação do pktmon: $n pacotes, $($Matches[1]) deles ICMP (os pings)."
        Write-Host ''
        Write-Host '  AUTOTESTE APROVADO: as ferramentas funcionam juntas neste Windows.' -ForegroundColor Green
    } else {
        Write-Erro "O analisador leu $n pacotes, mas não reconheceu os pings. Mande o relatório para análise: $rel"
    }
} else {
    Write-Erro "O analisador não leu nenhum pacote. Relatório: $rel"
}
