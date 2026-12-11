# ISA - Fase 0: captura PASSIVA do tráfego AX Control <-> Duonn Axios 32.
#
# O que este script faz: usa o pktmon (que já vem no Windows 10/11) para
# REGISTRAR o tráfego que o netbook já troca com a mesa. Ele NÃO envia nada
# para a mesa, NÃO abre conexão com ela, NÃO instala nada e NÃO varre a rede.
# A única "consulta" é a lista de conexões do próprio netbook (netstat).
#
# Chamado pelos arquivos .bat da pasta acima (não precisa abrir este arquivo).

param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('verificar', 'descobrir', 'gravar', 'parar', 'empacotar', 'apagar')]
    [string]$Etapa
)

$ErrorActionPreference = 'Stop'
$Pasta = 'C:\ISA-fase0'
$PastaEnviar = 'C:\ISA-fase0-ENVIAR'
$MesaTxt = Join-Path $Pasta 'mesa.txt'
$Registro = Join-Path $Pasta 'registro.log'
$FiltroNome = 'ISA-MESA'
$TestesJson = Join-Path $PSScriptRoot 'testes.json'

# ------------------------------------------------------------------ utilidades
function Write-Titulo([string]$t) {
    Write-Host ''
    Write-Host ('=' * 70) -ForegroundColor DarkCyan
    Write-Host "  $t" -ForegroundColor Cyan
    Write-Host ('=' * 70) -ForegroundColor DarkCyan
}
function Write-Ok([string]$t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Write-Aviso([string]$t) { Write-Host "  [ATENÇÃO] $t" -ForegroundColor Yellow }
function Write-Erro([string]$t) { Write-Host "  [PROBLEMA] $t" -ForegroundColor Red }
function Write-Info([string]$t) { Write-Host "  $t" }

function Add-Registro([string]$t) {
    if (-not (Test-Path $Pasta)) { New-Item -ItemType Directory -Force -Path $Pasta | Out-Null }
    Add-Content -Path $Registro -Value ('{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'), $t) -Encoding UTF8
}

function Test-Admin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Horário UTC com milissegundos: o mesmo relógio que o pktmon usa nos pacotes.
function Get-Agora { return (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'") }

function Invoke-Pktmon([string[]]$Argumentos) {
    $ErrorActionPreference = 'Continue'   # pktmon escreve avisos no stderr: não é erro do script
    $saida = & pktmon @Argumentos 2>&1 | Out-String
    $codigo = $LASTEXITCODE
    Add-Registro ("pktmon {0} -> código {1}" -f ($Argumentos -join ' '), $codigo)
    return [pscustomobject]@{ Codigo = $codigo; Saida = $saida.Trim() }
}

function Wait-Contagem([int]$Segundos, [string]$Mensagem) {
    for ($i = $Segundos; $i -gt 0; $i--) {
        Write-Host -NoNewline ("`r  {0}  ... {1,3} s " -f $Mensagem, $i) -ForegroundColor Gray
        Start-Sleep -Seconds 1
    }
    Write-Host ("`r  {0}  ... pronto.      " -f $Mensagem) -ForegroundColor Gray
}

function Read-SimNao([string]$Pergunta, [bool]$Padrao) {
    $dica = 'S/N'
    if ($Padrao) { $dica = 'S/n' } else { $dica = 's/N' }
    while ($true) {
        $r = (Read-Host "  $Pergunta ($dica)").Trim().ToUpper()
        if ($r -eq '') { return $Padrao }
        if ($r -eq 'S' -or $r -eq 'SIM') { return $true }
        if ($r -eq 'N' -or $r -eq 'NAO' -or $r -eq 'NÃO') { return $false }
    }
}

function Test-IpPrivado([string]$ip) {
    return ($ip -match '^10\.' -or $ip -match '^192\.168\.' -or $ip -match '^172\.(1[6-9]|2\d|3[01])\.' -or $ip -match '^169\.254\.')
}

function Test-IpValido([string]$ip) {
    if ($ip -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$') { return $false }
    foreach ($n in 1..4) { if ([int]$Matches[$n] -gt 255) { return $false } }
    return $true
}

function Get-Mesa {
    if (-not (Test-Path $MesaTxt)) { return $null }
    $linha = Get-Content $MesaTxt -Encoding UTF8 | Where-Object { $_ -match '^IP=' } | Select-Object -First 1
    if (-not $linha) { return $null }
    return ($linha -replace '^IP=', '').Trim()
}

function Test-TemFiltros([string]$saida) {
    # Sem filtros, o pktmon mostra uma frase só. Com filtros, mostra uma tabela com IPs/portas.
    $linhas = @($saida -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
    return ($saida -match '\d+\.\d+\.\d+\.\d+' -or $linhas.Count -gt 2)
}

function Test-Pktmon {
    return [bool](Get-Command pktmon -ErrorAction SilentlyContinue)
}

# O pktmon existe desde o Windows 10 1809, mas as opções usadas aqui
# (--capture, --comp, --pkt-size) e a conversão para pcapng só vieram depois.
# Em vez de adivinhar pela versão, conferimos se a ajuda do pktmon cita as opções
# (os nomes das opções não são traduzidos, mesmo com o Windows em português).
function Test-PktmonSuporta {
    if (-not (Test-Pktmon)) { return $false }
    $h = Invoke-Pktmon @('start', 'help')
    return ($h.Saida -match '--capture' -and $h.Saida -match '--comp' -and $h.Saida -match '--pkt-size')
}

# Enquanto o pktmon grava, ele mantém o arquivo .etl aberto. Se conseguimos
# abrir o arquivo com exclusividade, a gravação PAROU de fato.
function Test-ArquivoLivre([string]$Caminho) {
    if (-not (Test-Path $Caminho)) { return $true }
    for ($i = 0; $i -lt 4; $i++) {
        try {
            $fs = [IO.File]::Open($Caminho, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
            $fs.Close()
            return $true
        } catch {
            Start-Sleep -Milliseconds 750
        }
    }
    return $false
}

function Get-EtlPresos {
    if (-not (Test-Path $Pasta)) { return @() }
    return @(Get-ChildItem $Pasta -Filter '*.etl' -File | Where-Object { -not (Test-ArquivoLivre $_.FullName) } | ForEach-Object Name)
}

function Stop-Tudo {
    Invoke-Pktmon @('stop') | Out-Null
    Invoke-Pktmon @('filter', 'remove') | Out-Null
}

# ------------------------------------------------------------------ 1. verificar
function Invoke-Verificar {
    Write-Titulo 'ISA Fase 0 - 1. Verificar o netbook'
    Write-Info 'Só leitura: nada é instalado nem alterado, e nada é enviado para a mesa.'
    New-Item -ItemType Directory -Force -Path $Pasta | Out-Null
    $relato = New-Object System.Collections.Generic.List[string]
    $tudoOk = $true

    $os = Get-CimInstance Win32_OperatingSystem
    $build = [int]$os.BuildNumber
    $bits = '32 bits'
    if ([Environment]::Is64BitOperatingSystem) { $bits = '64 bits' }
    Write-Info ("Windows: {0} (compilação {1}, {2})" -f $os.Caption, $build, $bits)
    $relato.Add("Windows: $($os.Caption) build $build $bits")

    if (Test-Admin) { Write-Ok 'Rodando como administrador.' } else { Write-Erro 'Não está como administrador.'; $tudoOk = $false }

    if ($build -lt 17763 -or -not (Test-Pktmon)) {
        Write-Erro 'O pktmon não existe neste Windows (precisa do Windows 10 atualizado ou do Windows 11).'
        Write-Info 'Use o Plano B do ROTEIRO.md (Wireshark, instalado num dia SEM ensaio).'
        $relato.Add('pktmon: NÃO disponível')
        $tudoOk = $false
    } elseif (-not (Test-PktmonSuporta)) {
        Write-Erro 'O pktmon deste Windows é uma versão antiga, sem as opções de gravação usadas aqui.'
        Write-Info 'Atualize o Windows (Windows Update) num dia sem ensaio, ou use o Plano B do ROTEIRO.md.'
        $relato.Add('pktmon: versão antiga (sem --capture/--pkt-size)')
        $tudoOk = $false
    } else {
        Write-Ok 'pktmon disponível (já vem no Windows).'
        $relato.Add('pktmon: disponível')
        $conv = Invoke-Pktmon @('etl2pcap', 'help')
        if ($conv.Saida -match 'pcap') {
            Write-Ok 'Conversão para pcapng disponível neste netbook.'
            $relato.Add('etl2pcap: disponível')
        } else {
            Write-Aviso 'A conversão para pcapng não existe aqui. Sem problema: ela será feita no computador de análise.'
            $relato.Add('etl2pcap: não disponível (converter no PC)')
        }
        $f = Invoke-Pktmon @('filter', 'list')
        if (Test-TemFiltros $f.Saida) {
            Write-Aviso 'Já existem filtros do pktmon neste netbook (alguém usa o pktmon). Mostre isto a quem preparou a Fase 0:'
            Write-Host $f.Saida
            $relato.Add("filtros existentes: $($f.Saida)")
        } else {
            Write-Ok 'Nenhum filtro do pktmon configurado.'
        }
    }

    $livreMb = [math]::Round((Get-PSDrive C).Free / 1MB)
    if ($livreMb -ge 500) { Write-Ok "Espaço livre no disco C: $livreMb MB." } else { Write-Erro "Pouco espaço no disco C: $livreMb MB (precisa de 500 MB)."; $tudoOk = $false }
    $relato.Add("espaço livre C: $livreMb MB")

    $relato | Set-Content -Path (Join-Path $Pasta 'verificacao.txt') -Encoding UTF8
    Add-Registro 'verificação concluída'
    Write-Host ''
    if ($tudoOk) { Write-Ok 'TUDO PRONTO. Próximo passo: 2-DESCOBRIR-MESA.' } else { Write-Erro 'Há itens a resolver antes da gravação (veja acima).' }
}

# ------------------------------------------------------------------ 2. descobrir a mesa
function Invoke-Descobrir {
    Write-Titulo 'ISA Fase 0 - 2. Descobrir o IP da mesa'
    Write-Info 'Deixe o AX Control ABERTO e CONECTADO à mesa.'
    Write-Info 'Aqui só lemos a lista de conexões deste netbook. Nada é enviado para a mesa.'
    New-Item -ItemType Directory -Force -Path $Pasta | Out-Null

    $lista = @()
    $conexoes = @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Where-Object { Test-IpPrivado $_.RemoteAddress })
    foreach ($c in $conexoes) {
        $nome = '(desconhecido)'
        $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($p) { $nome = $p.ProcessName }
        $chave = "$nome|$($c.RemoteAddress)|$($c.RemotePort)"
        if (-not ($lista | Where-Object { $_.Chave -eq $chave })) {
            $lista += [pscustomobject]@{ Chave = $chave; Programa = $nome; Ip = $c.RemoteAddress; Porta = $c.RemotePort }
        }
    }

    $escolha = $null
    if ($lista.Count -gt 0) {
        Write-Host ''
        Write-Host '   N   Programa                         Endereço na rede local' -ForegroundColor Cyan
        for ($i = 0; $i -lt $lista.Count; $i++) {
            Write-Host ('  {0,2}   {1,-32} {2}:{3}' -f ($i + 1), $lista[$i].Programa, $lista[$i].Ip, $lista[$i].Porta)
        }
        Write-Host ''
        Write-Info 'Procure a linha do AX Control (o nome do programa costuma lembrar "AX", "Axios" ou "Control").'
        while ($true) {
            $r = (Read-Host '  Digite o NÚMERO da linha do AX Control (ou 0 se ele não aparece)').Trim()
            if ($r -match '^\d+$' -and [int]$r -ge 0 -and [int]$r -le $lista.Count) { break }
        }
        if ([int]$r -gt 0) { $escolha = $lista[[int]$r - 1] }
    } else {
        Write-Aviso 'Nenhuma conexão TCP com a rede local foi encontrada (o AX Control pode usar UDP).'
    }

    if (-not $escolha) {
        Write-Info 'Sem problema: veja o IP na tela de REDE da própria mesa (só olhe, não altere nada).'
        while ($true) {
            $ip = (Read-Host '  Digite o IP da mesa (exemplo: 192.168.0.50)').Trim()
            if (Test-IpValido $ip) { break }
            Write-Aviso 'Formato inválido. Use quatro números separados por ponto.'
        }
        $escolha = [pscustomobject]@{ Programa = '(informado à mão)'; Ip = $ip; Porta = '' }
    }

    $placa = '(desconhecida)'
    $tipo = ''
    try {
        $rota = Find-NetRoute -RemoteIPAddress $escolha.Ip -ErrorAction Stop | Where-Object { $_.InterfaceAlias } | Select-Object -First 1
        if ($rota) {
            $placa = $rota.InterfaceAlias
            $ad = Get-NetAdapter -InterfaceAlias $placa -ErrorAction SilentlyContinue
            if ($ad) { $tipo = "$($ad.PhysicalMediaType) - $($ad.InterfaceDescription)" }
        }
    } catch { }

    @(
        "IP=$($escolha.Ip)",
        "PORTA=$($escolha.Porta)",
        "PROGRAMA=$($escolha.Programa)",
        "PLACA=$placa",
        "TIPO_PLACA=$tipo",
        "DESCOBERTO_EM=$(Get-Agora)"
    ) | Set-Content -Path $MesaTxt -Encoding UTF8
    Add-Registro "mesa: $($escolha.Ip):$($escolha.Porta) via $placa ($($escolha.Programa))"

    Write-Host ''
    Write-Ok ("Mesa: {0}  porta {1}  (programa: {2})" -f $escolha.Ip, $escolha.Porta, $escolha.Programa)
    Write-Ok ("Placa de rede usada: {0} {1}" -f $placa, $tipo)
    Write-Ok "Salvo em $MesaTxt. Próximo passo: 3-GRAVAR-TESTES."
}

# ------------------------------------------------------------------ 3. gravar
function Start-Gravacao([string]$etl) {
    $r = Invoke-Pktmon @('start', '--capture', '--comp', 'nics', '--pkt-size', '0', '--file-name', $etl)
    if ($r.Codigo -ne 0) {
        Write-Erro 'O pktmon não conseguiu iniciar a gravação:'
        Write-Host $r.Saida
        throw 'pktmon start falhou'
    }
}

function Save-Marcas($m, [string]$arquivo) {
    ($m | ConvertTo-Json -Depth 5) | Set-Content -Path (Join-Path $Pasta "$arquivo.marcas.json") -Encoding UTF8
}

function Convert-Gravacao([string]$arquivo) {
    $etl = Join-Path $Pasta "$arquivo.etl"
    $pcap = Join-Path $Pasta "$arquivo.pcapng"
    if (-not (Test-Path $etl)) { return }
    Invoke-Pktmon @('etl2pcap', $etl, '--out', $pcap) | Out-Null
    if (Test-Path $pcap) {
        $tam = (Get-Item $pcap).Length
        if ($tam -lt 400) {
            Write-Aviso 'Quase nada foi gravado neste teste. O IP da mesa está certo? (rode 2-DESCOBRIR-MESA de novo)'
            Add-Registro "${arquivo}: pcapng com só $tam bytes"
        } else {
            Write-Ok ("Gravado: {0}.pcapng ({1:N0} KB)" -f $arquivo, ($tam / 1KB))
        }
    } else {
        Write-Info ("Gravado: {0}.etl (a conversão será feita no computador de análise)" -f $arquivo)
    }
}

function Invoke-Teste($t) {
    $etl = Join-Path $Pasta "$($t.arquivo).etl"
    if (Test-Path $etl) { Remove-Item $etl -Force }
    $pcap = Join-Path $Pasta "$($t.arquivo).pcapng"
    if (Test-Path $pcap) { Remove-Item $pcap -Force }

    $m = [ordered]@{ teste = $t.arquivo; parametro = $t.parametro; tipo = $t.tipo }
    Start-Gravacao $etl
    $script:Gravando = $true
    $m.inicio = Get-Agora
    Write-Host ''
    Write-Host '  >>> GRAVANDO <<<' -ForegroundColor Red

    switch ($t.tipo) {
        'repouso' {
            Wait-Contagem ([int]$t.segundos) 'NÃO mexa em nada'
        }
        'alteracao' {
            Wait-Contagem 10 'NÃO mexa em nada'
            $m.valorAntes = Read-Host '  Sem mexer: qual é o valor ATUAL deste parâmetro? (ex.: -5 dB; ENTER para pular)'
            $m.pedidoAlteracao = Get-Agora
            Write-Host ''
            Write-Host ("  >>> FAÇA A ALTERAÇÃO AGORA no AX Control: {0} ({1})" -f $t.instrucao, $t.sugestao) -ForegroundColor Yellow
            Read-Host '      Aperte ENTER logo que terminar' | Out-Null
            $m.alteracao = Get-Agora
            $m.valorDurante = Read-Host '  Para qual valor você mudou? (ENTER para pular)'
            Wait-Contagem 10 'NÃO mexa em nada'
            $m.pedidoDesfazer = Get-Agora
            Write-Host ''
            $volta = $m.valorAntes
            if (-not $volta) { $volta = 'o valor anterior' }
            Write-Host "  >>> DESFAÇA AGORA: volte exatamente para $volta" -ForegroundColor Yellow
            Read-Host '      Aperte ENTER logo que terminar' | Out-Null
            $m.desfeito = Get-Agora
            Wait-Contagem 10 'NÃO mexa em nada'
        }
        'telas' {
            Wait-Contagem 5 'NÃO mexa em nada'
            $eventos = @()
            foreach ($tela in $t.telas) {
                Read-Host "  Abra a tela '$tela' no AX Control e aperte ENTER" | Out-Null
                $eventos += [ordered]@{ rotulo = "tela: $tela"; t = (Get-Agora) }
                Wait-Contagem 8 'Aguarde, sem alterar valores'
            }
            $m.eventos = $eventos
        }
        'reconexao' {
            Wait-Contagem 5 'NÃO mexa em nada'
            $eventos = @()
            Read-Host '  FECHE o AX Control e aperte ENTER' | Out-Null
            $eventos += [ordered]@{ rotulo = 'AX Control fechado'; t = (Get-Agora) }
            Wait-Contagem 5 'Aguarde'
            Read-Host '  ABRA o AX Control de novo. Quando ele terminar de conectar e carregar, aperte ENTER' | Out-Null
            $eventos += [ordered]@{ rotulo = 'AX Control conectado'; t = (Get-Agora) }
            Wait-Contagem 20 'Aguarde'
            $m.eventos = $eventos
        }
    }

    Invoke-Pktmon @('stop') | Out-Null
    $m.fim = Get-Agora
    if (-not (Test-ArquivoLivre $etl)) {
        throw 'O pktmon não liberou o arquivo da gravação depois de parar. Rode PARAR-AGORA.'
    }
    $script:Gravando = $false
    Write-Host '  Gravação parada (conferido).' -ForegroundColor Gray
    $m.axControlNormal = Read-SimNao 'O AX Control continuou funcionando NORMALMENTE?' $true
    if (-not $m.axControlNormal) { $m.observacao = Read-Host '  O que aconteceu? (resumo curto)' }
    Save-Marcas $m $t.arquivo
    Add-Registro ("teste {0} gravado; AX Control normal: {1}" -f $t.arquivo, $m.axControlNormal)
    Convert-Gravacao $t.arquivo
    return [bool]$m.axControlNormal
}

function Invoke-Gravar {
    Write-Titulo 'ISA Fase 0 - 3. Gravar os testes'
    $ip = Get-Mesa
    if (-not $ip) { Write-Erro 'Primeiro rode 2-DESCOBRIR-MESA.'; return }
    if (-not (Test-PktmonSuporta)) { Write-Erro 'pktmon não disponível ou antigo demais (veja 1-VERIFICAR).'; return }
    Write-Info "Mesa: $ip. Será gravado SOMENTE o tráfego com esse endereço."
    Write-Info 'Regras: um canal LIVRE, phantom desligado, cena salva antes, nunca durante o culto.'
    Write-Info 'Se o AX Control travar, desconectar ou ficar lento: responda N no fim do teste e tudo para.'
    Write-Info 'Em emergência, feche esta janela e rode PARAR-AGORA.'
    if (-not (Read-SimNao 'O técnico salvou uma CENA de segurança no AX Control e escolheu um canal LIVRE?' $false)) {
        Write-Aviso 'Salve a cena e escolha o canal livre antes de continuar.'
        return
    }
    $canal = Read-Host '  Qual canal livre será usado? (número)'
    Add-Registro "canal livre: $canal"
    Copy-Item $TestesJson (Join-Path $Pasta 'testes.json') -Force

    Invoke-Pktmon @('stop') | Out-Null   # garante que nenhuma gravação antiga ficou ligada
    $f = Invoke-Pktmon @('filter', 'list')
    if (Test-TemFiltros $f.Saida) {
        Write-Aviso 'Já existem filtros do pktmon neste netbook:'
        Write-Host $f.Saida
        if (-not (Read-SimNao 'Eles serão APAGADOS ao final (o pktmon não apaga só um). Continuar?' $false)) { return }
    }
    $r = Invoke-Pktmon @('filter', 'add', $FiltroNome, '-i', $ip)
    if ($r.Codigo -ne 0) { Write-Erro 'Não foi possível criar o filtro:'; Write-Host $r.Saida; return }

    $testes = Get-Content $TestesJson -Raw -Encoding UTF8 | ConvertFrom-Json
    $feitos = @()
    $script:Gravando = $false
    try {
        foreach ($t in $testes) {
            Write-Titulo ("Teste {0}  -  {1}" -f $t.arquivo, $t.parametro)
            Write-Info ("O que fazer: {0}" -f $t.instrucao)
            if ($t.sugestao) { Write-Info ("Valores sugeridos: {0}, e depois voltar." -f $t.sugestao) }
            if ($t.tipo -eq 'alteracao') { Write-Info "Sempre no canal livre ($canal)." }
            $jaFeito = Test-Path (Join-Path $Pasta "$($t.arquivo).marcas.json")
            if ($jaFeito) { Write-Aviso 'Este teste já foi gravado antes.' }
            if ($t.opcional -and -not (Read-SimNao 'Este teste é OPCIONAL. Fazer agora?' $false)) { continue }
            $op = (Read-Host '  [ENTER] começar   [P] pular   [S] sair').Trim().ToUpper()
            if ($op -eq 'S') { break }
            if ($op -eq 'P') { continue }
            # Sem o filtro, o pktmon gravaria TODO o tráfego do netbook. Se ele sumiu
            # (ex.: PARAR-AGORA usado com esta janela aberta), a sessão termina aqui.
            $fl = Invoke-Pktmon @('filter', 'list')
            if ($fl.Saida -notmatch [regex]::Escape($FiltroNome) -and $fl.Saida -notmatch [regex]::Escape($ip)) {
                Write-Erro 'O filtro da mesa não está mais ativo (o PARAR-AGORA foi usado?). Nada mais será gravado nesta sessão.'
                Write-Info 'Para continuar, feche esta janela e abra o 3-GRAVAR-TESTES de novo.'
                break
            }
            $normal = Invoke-Teste $t
            $feitos += $t.arquivo
            if (-not $normal) {
                Write-Erro 'AX Control com problema: a investigação PAROU aqui, como manda o roteiro.'
                Write-Info 'Anote o que aconteceu e avise quem preparou a Fase 0. Os arquivos já gravados estão salvos.'
                break
            }
        }
    } finally {
        if ($script:Gravando) { Invoke-Pktmon @('stop') | Out-Null }
        Invoke-Pktmon @('filter', 'remove') | Out-Null
        Add-Registro ('sessão encerrada; testes: {0}' -f ($feitos -join ', '))
    }
    Write-Titulo 'Fim da gravação'
    Write-Ok ("Testes gravados nesta sessão: {0}" -f ($feitos -join ', '))
    Write-Ok "Arquivos em $Pasta. Filtro do pktmon removido."
    Write-Info 'Próximo passo: 4-EMPACOTAR-E-COPIAR.'
}

# ------------------------------------------------------------------ parar
function Invoke-Parar {
    Write-Titulo 'ISA Fase 0 - PARAR AGORA'
    Stop-Tudo
    Add-Registro 'PARAR-AGORA executado'
    # Conferência: nenhum arquivo de gravação pode continuar aberto pelo pktmon.
    $presos = Get-EtlPresos
    if ($presos.Count -gt 0) {
        Add-Registro ("PARAR-AGORA: arquivos ainda em uso: {0}" -f ($presos -join ', '))
        Write-Erro ("A gravação ainda parece ativa ({0})." -f ($presos -join ', '))
        Write-Info 'Reinicie o netbook, rode o PARAR-AGORA de novo e depois abra o AX Control como de costume.'
        return
    }
    $f = Invoke-Pktmon @('filter', 'list')
    if ($f.Saida -match [regex]::Escape($FiltroNome)) {
        Write-Aviso 'O filtro do pktmon ainda aparece na lista. Rode o PARAR-AGORA de novo.'
        return
    }
    Write-Ok 'Gravação parada (conferido) e filtro removido. O netbook voltou ao normal.'
}

# ------------------------------------------------------------------ 4. empacotar
# Confere cada arquivo DENTRO do .zip contra o MANIFESTO. Devolve a lista de problemas.
function Test-ZipConfere([string]$Zip, [string]$Manifesto) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $problemas = New-Object System.Collections.Generic.List[string]
    $z = [System.IO.Compression.ZipFile]::OpenRead($Zip)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $nomes = @($z.Entries | ForEach-Object FullName)
        if ($nomes -notcontains 'MANIFESTO.txt') { $problemas.Add('MANIFESTO.txt não está no .zip') }
        foreach ($linha in (Get-Content $Manifesto -Encoding UTF8)) {
            if ($linha -notmatch '^([0-9a-f]{64})\s+(\d+)\s+(.+)$') { continue }
            $nome = $Matches[3].Trim()
            $esperado = $Matches[1]
            $e = $z.GetEntry($nome)
            if (-not $e) { $problemas.Add("faltando no .zip: $nome"); continue }
            $st = $e.Open()
            try { $h = (($sha.ComputeHash($st) | ForEach-Object { $_.ToString('x2') }) -join '') } finally { $st.Close() }
            if ($h -ne $esperado) { $problemas.Add("diferente no .zip: $nome") }
        }
    } finally {
        $sha.Dispose()
        $z.Dispose()
    }
    return ,$problemas
}

function Invoke-Empacotar {
    Write-Titulo 'ISA Fase 0 - 4. Empacotar (para enviar pelo Google Drive)'
    Write-Info 'Nada é enviado daqui: o envio para o Google Drive é feito por você, pelo navegador.'
    if (-not (Test-Path $Pasta)) { Write-Erro "A pasta $Pasta não existe (nada foi gravado)."; return }
    Invoke-Pktmon @('stop') | Out-Null   # por garantia: nada gravando enquanto empacota
    $presos = Get-EtlPresos
    if ($presos.Count -gt 0) {
        Write-Erro ("Uma gravação ainda está em andamento ({0}). Rode o PARAR-AGORA e tente de novo." -f ($presos -join ', '))
        return
    }

    $manifesto = Join-Path $Pasta 'MANIFESTO.txt'
    $arquivos = Get-ChildItem $Pasta -File | Where-Object { $_.Name -ne 'MANIFESTO.txt' }
    $linhas = foreach ($a in $arquivos) { '{0}  {1,12}  {2}' -f (Get-FileHash $a.FullName -Algorithm SHA256).Hash.ToLower(), $a.Length, $a.Name }
    $linhas | Set-Content -Path $manifesto -Encoding UTF8
    Write-Ok ("{0} arquivos listados no MANIFESTO (com hash para conferir depois)." -f $arquivos.Count)

    New-Item -ItemType Directory -Force -Path $PastaEnviar | Out-Null
    $zip = Join-Path $PastaEnviar ('ISA-fase0-{0}.zip' -f (Get-Date -Format 'yyyyMMdd-HHmm'))
    Compress-Archive -Path (Join-Path $Pasta '*') -DestinationPath $zip -Force

    # O .zip ficou certo? Abre o .zip e confere arquivo por arquivo.
    $problemas = Test-ZipConfere $zip $manifesto
    if ($problemas.Count -gt 0) {
        Remove-Item $zip -Force
        Write-Erro 'O .zip não ficou igual aos arquivos gravados. Ele foi descartado; rode este passo de novo.'
        $problemas | ForEach-Object { Write-Info "  $_" }
        Add-Registro ("zip descartado: {0}" -f ($problemas -join '; '))
        return
    }
    $item = Get-Item $zip
    $codigo = (Get-FileHash $zip -Algorithm SHA256).Hash.Substring(0, 12).ToUpper()
    Add-Registro ("pacote {0}: {1} bytes, código {2} (conferido)" -f $item.Name, $item.Length, $codigo)

    Write-Host ''
    Write-Ok 'Pacote criado e CONFERIDO (cada arquivo dentro do .zip bate com o MANIFESTO).'
    Write-Host ''
    Write-Host ('    Arquivo:  {0}' -f $item.Name) -ForegroundColor White
    Write-Host ('    Pasta:    {0}' -f $PastaEnviar) -ForegroundColor White
    $tamanho = if ($item.Length -ge 1MB) { '{0:N1} MB' -f ($item.Length / 1MB) } else { '{0:N0} KB' -f [math]::Ceiling($item.Length / 1KB) }
    Write-Host ('    Tamanho:  {0}' -f $tamanho) -ForegroundColor White
    Write-Host ('    Código:   {0}   (opcional: escreva na mensagem do compartilhamento)' -f $codigo) -ForegroundColor White
    Write-Host ''
    Write-Titulo 'AGORA, ENVIE PELO GOOGLE DRIVE (passo a passo também no LEIA-ME)'
    Write-Info '1. Uma janela com o arquivo já selecionado vai abrir.'
    Write-Info '2. Abra o navegador e entre em drive.google.com (na sua conta Google).'
    Write-Info '3. Arraste o arquivo .zip para dentro da página do Google Drive.'
    Write-Info '4. Espere aparecer "Upload concluído" (ou "1 upload concluído").'
    Write-Info '5. Confira se o arquivo aparece no Drive com o mesmo nome e mais ou menos o mesmo tamanho.'
    Write-Info '6. Botão direito no arquivo > Compartilhar > digite SÓ o e-mail do responsável pelo ISA > Enviar.'
    Write-Info '   NÃO use "Qualquer pessoa com o link".'
    Write-Host ''
    Write-Aviso 'NÃO apague nada deste netbook ainda. Só rode o APAGAR-GRAVACOES depois que o'
    Write-Aviso 'responsável pelo ISA confirmar que recebeu o arquivo e que ele abriu certo.'
    Start-Process explorer.exe ('/select,"{0}"' -f $zip)
}

# ------------------------------------------------------------------ apagar (só depois da confirmação)
function Invoke-Apagar {
    Write-Titulo 'ISA Fase 0 - Apagar as gravações deste netbook'
    $existe = @($Pasta, $PastaEnviar | Where-Object { Test-Path $_ })
    if ($existe.Count -eq 0) { Write-Ok 'Não há gravações neste netbook. Nada a fazer.'; return }
    foreach ($p in $existe) {
        Write-Info ("{0}  ({1} arquivos)" -f $p, @(Get-ChildItem $p -File -Recurse).Count)
    }
    Write-Host ''
    Write-Aviso 'Só continue se o RESPONSÁVEL PELO ISA já confirmou que recebeu o .zip e que ele abriu certo.'
    if (-not (Read-SimNao 'O responsável pelo ISA confirmou o recebimento?' $false)) {
        Write-Info 'Tudo bem: nada foi apagado. Rode de novo depois da confirmação.'
        return
    }
    Invoke-Pktmon @('stop') | Out-Null
    $presos = Get-EtlPresos
    if ($presos.Count -gt 0) { Write-Erro 'Uma gravação ainda está em andamento. Rode o PARAR-AGORA antes.'; return }
    foreach ($p in $existe) { Remove-Item $p -Recurse -Force }
    Write-Ok 'Gravações e pacote apagados deste netbook.'
    Write-Info 'O arquivo no Google Drive continua lá; o responsável pelo ISA apaga quando terminar a análise.'
}

# ------------------------------------------------------------------ início
try {
    if (-not (Test-Admin)) { Write-Erro 'Este passo precisa de administrador. Use o arquivo .bat (ele pede a permissão).'; exit 1 }
    switch ($Etapa) {
        'verificar' { Invoke-Verificar }
        'descobrir' { Invoke-Descobrir }
        'gravar' { Invoke-Gravar }
        'parar' { Invoke-Parar }
        'empacotar' { Invoke-Empacotar }
        'apagar' { Invoke-Apagar }
    }
} catch {
    Write-Erro $_.Exception.Message
    Add-Registro ("erro: {0}" -f $_.Exception.Message)
    if ($Etapa -eq 'gravar') {
        try { Stop-Tudo } catch { }
        Write-Info 'Por segurança, a gravação foi parada e o filtro removido.'
    }
    exit 1
}
