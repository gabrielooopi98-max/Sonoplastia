# Fase 0: captura passiva do tráfego AX Control ↔ Duonn Axios 32

**Para quem:** o técnico de som, que opera o netbook e a mesa, e quem vai analisar os arquivos depois.

**Objetivo:** gravar a conversa entre o AX Control e a mesa **sem enviar nada para a mesa**. Com isso
descobrimos o que a Axios 32 transmite de verdade: canais, nomes, ganho, fader, EQ, dinâmica, pan, envios e medidores.

Nesta fase o ISA **não participa**. Ele não conecta na mesa e nenhum código dele fala com a mesa.

O técnico **não precisa programar nem editar arquivos**. Tudo é feito com dois cliques em arquivos `.bat`, na
ordem, seguindo o que aparece na tela. Os comandos manuais ficaram no [Apêndice A](#apêndice-a-comandos-manuais-só-se-os-bat-falharem),
só para o caso de os `.bat` falharem.

### O pacote em uma página

| Onde roda | Arquivo | O que faz |
|---|---|---|
| **seu PC**, antes | `AUTOTESTE-PKTMON.bat` | Confere que gravar → converter → analisar funciona neste Windows (4 pings no seu roteador; sem mesa) |
| netbook | `netbook/LEIA-ME.txt` | Instruções curtas para o técnico |
| netbook | `netbook/1-VERIFICAR.bat` | Confere Windows, pktmon e espaço em disco. Só lê |
| netbook | `netbook/2-DESCOBRIR-MESA.bat` | Mostra com quem o AX Control conversa e grava o IP da mesa. Só olha |
| netbook | `netbook/3-GRAVAR-TESTES.bat` | Conduz os 20 testes, marca os horários e anota os valores |
| netbook | `netbook/4-EMPACOTAR-E-COPIAR.bat` | Gera o `.zip` com MANIFESTO (hash), confere o `.zip` por dentro e abre a pasta para o envio **manual** pelo Google Drive |
| netbook | `netbook/APAGAR-GRAVACOES.bat` | Só depois de você confirmar o recebimento: apaga as gravações do netbook |
| netbook | `netbook/PARAR-AGORA.bat` | Emergência: para a gravação, remove o filtro e **confere** que o pktmon soltou os arquivos |
| **seu PC**, depois | `ANALISAR.bat` | Abre o `.zip`, confere a cópia, converte e gera o relatório |

---

## 0. Regras de segurança (leia antes de começar)

Durante toda a Fase 0:

- **Nada é enviado para a mesa** por nenhum programa nosso. O `pktmon` (ou o Wireshark) só **registra** o que o
  netbook já envia e recebe. É como gravar uma ligação telefônica sem falar nada.
- **Nenhuma conexão nova** com a Axios 32, **nenhuma varredura** de rede, **nenhuma configuração** alterada.
  O `2-DESCOBRIR-MESA` só lê a lista de conexões que o Windows já tem abertas.
- **Nada é instalado** no netbook. O `pktmon` já vem no Windows 10 atualizado e no Windows 11. Ele existe desde o
  Windows 10 1809, mas as opções de gravação usadas aqui só nas versões mais novas: o `1-VERIFICAR` confere isso
  direto no pktmon do netbook.
- A gravação é **passiva**: o pktmon copia os pacotes que já passam pela placa de rede. Ele não envia pacotes e não muda a configuração de rede;
  o comando usado não pede modo promíscuo. O filtro limita a gravação ao IP da mesa.
- **Nunca** em culto. Só em ensaio ou com a igreja vazia.
- **Antes de começar**, o técnico **salva uma cena** no AX Control (ex.: "ANTES-ISA") para poder restaurar tudo.
- Todas as alterações são feitas **pelo técnico, à mão, no AX Control**, uma por vez, num **canal livre** (sem nada
  ligado nele). Ninguém mais mexe em nada.
- **Não mexer em:** phantom power (+48 V), roteamento, master principal, cenas (chamar ou salvar por cima), Wi-Fi ou
  rede da mesa, firmware.
- **Não abrir** a tela de rede/Wi-Fi do AX Control durante a gravação: ela pode transmitir a senha do Wi-Fi da mesa.
  O analisador esconde o que parece senha, mas é melhor nem gravar.
- **Proibido** ping em sequência para a mesa, "scanner de rede", nmap ou qualquer programa que vasculhe portas.
- Os arquivos gravados têm o IP da mesa e os nomes dos canais: **nunca** vão para o GitHub (o `.gitignore` bloqueia)
  nem para grupos e redes sociais.
- O envio pelo **Google Drive é manual**, feito pelo técnico no navegador. Nenhum script faz upload, entra na conta
  Google ou guarda senha. O `.zip` é compartilhado **só** com o responsável pelo ISA (sem link público) e apagado do
  Drive depois da análise.

### Quando PARAR na hora

Feche a janela e dê dois cliques em **`PARAR-AGORA.bat`** se acontecer **qualquer** uma destas coisas:

- o AX Control desconectar, travar ou ficar lento;
- a mesa demorar para responder ou fizer algo inesperado;
- o técnico achar que algo está estranho.

O `PARAR-AGORA` para a gravação, remove o filtro e **confere** que o pktmon soltou os arquivos `.etl` (enquanto
grava, ele os mantém abertos). Se ainda estiverem presos, ele manda reiniciar o netbook. Se o PARAR-AGORA for usado
com o `3-GRAVAR-TESTES` ainda aberto, o próximo teste **não começa**: sem o filtro, o pktmon gravaria todo o tráfego do
netbook.

No fim de cada teste o `3-GRAVAR-TESTES` pergunta "O AX Control continuou funcionando NORMALMENTE?". Responder **N**
encerra a sessão inteira e registra o que aconteceu. Uma pane observada **também é resultado**.

---

## 1. O que vai precisar

| Item | Para quê |
|---|---|
| Netbook do técnico, com o AX Control conectado à mesa | É onde a gravação acontece |
| Internet no netbook e uma conta Google (do técnico ou da igreja) | Baixar as ferramentas e, no fim, enviar o `.zip` pelo Google Drive, **à mão, pelo navegador** |
| O seu e-mail do Google | O técnico compartilha o `.zip` só com você |
| Um **canal livre** na mesa, sem nada ligado e com phantom desligado | Todos os testes de alteração são feitos nele |
| Folha de registro (seção 7), opcional | O `3-GRAVAR-TESTES` já anota horários e valores; a folha serve de reserva e para as observações |
| Para o teste da USB (seção 5): o computador com o ISA, o cabo USB da mesa, um celular com um arquivo de **ruído rosa** e um cabo para ligar o celular numa entrada de linha | Descobrir se a USB entrega o som antes ou depois do EQ |

---

## 2. Preparação (num dia antes do ensaio, com calma)

### 2.1 No seu computador: testar as ferramentas

1. Dê dois cliques em **`AUTOTESTE-PKTMON.bat`** (pede administrador). Ele grava 4 pings para o **seu roteador**,
   converte e analisa. Tem que terminar com `[OK]`. Isso prova que as **ferramentas** funcionam; não diz nada sobre
   a Axios 32.
2. (Opcional, para quem mexe no código) os testes automáticos do analisador, com dados **sintéticos**:

   ```
   cd investigacao\axios32-fase0
   node --test "testes/*.test.mjs"
   ```

### 2.2 Levar as ferramentas para o netbook

Só a pasta **`investigacao/axios32-fase0/netbook/`** vai para o netbook: ele não precisa do resto do projeto nem do
Node.js.

1. No seu PC: botão direito na pasta `netbook` → **Enviar para → Pasta compactada**. Envie esse `.zip` para o seu
   Google Drive e compartilhe com a conta Google do técnico.
2. No netbook, o técnico baixa o `.zip` e faz **botão direito → Extrair tudo → Área de Trabalho** (o LEIA-ME explica).
   Se ele tentar rodar um `.bat` de dentro do `.zip` sem extrair, o `.bat` avisa e não faz nada.
3. Arquivos vindos da internet podem mostrar o aviso "O Windows protegeu o computador" na primeira vez: **Mais
   informações → Executar assim mesmo**. Nada é instalado.

(Se for mais prático, um pen drive continua servindo para levar a pasta; ele só não é mais obrigatório.)

### 2.3 Rodar `1-VERIFICAR.bat` no netbook

Ele confere a versão do Windows, se o `pktmon` existe, se há filtros antigos e se há espaço em disco, e grava
`C:\ISA-fase0\verificacao.txt`. Não muda nada.

- Tudo `[OK]`: pronto para o dia do ensaio.
- **"pktmon não existe"** (Windows 7, 8, 8.1 ou Windows 10 muito antigo) ou **"versão antiga"**: atualize o Windows
  num dia sem ensaio, ou use o Plano B (2.4).

### 2.4 Plano B: Wireshark (só se o pktmon não existir)

O Wireshark instala um driver de captura (Npcap). **Instalar esse driver pode derrubar a rede por um instante**, e
há relatos de placas que se comportam mal com ele. Por isso:

- Instale **num dia sem ensaio nem culto**. Depois abra o AX Control e confirme que ele conecta normalmente.
- Escolha a versão certa em <https://www.wireshark.org/download.html>:
  - Windows 32 bits: última versão da série **3.6**.
  - Windows 8.1: série **4.0**.
  - Windows 7: série **3.2** (a última com suporte oficial).
- Na instalação do Npcap, **NÃO marque** "Support raw 802.11 traffic (and monitor mode)". O modo monitor tira a placa
  Wi-Fi da rede.
- Não é preciso instalar o USBPcap.

Com o Wireshark os `.bat` de gravação não servem; siga o [Apêndice A.4](#a4-gravar-com-o-wireshark-plano-b). Sem as
marcações de horário dos `.bat`, o analisador **estima** as fases pelo ritmo do roteiro e nenhuma conclusão passa da
confiança MÉDIA.

---

## 3. No dia: os quatro passos no netbook

Antes: AX Control **aberto e conectado**, **cena salva**, **canal livre** escolhido, internet no netbook para o envio
no final.

Em cada `.bat` o Windows pergunta "Deseja permitir...?": clique em **Sim** (o `pktmon` exige administrador).

### 3.1 `2-DESCOBRIR-MESA.bat`

Mostra as conexões que **já existem** entre este netbook e endereços da rede local, com o nome do programa. O técnico
digita o número da linha do AX Control. Se o AX Control não aparecer (pode usar UDP), dá para digitar o IP da mesa
lido na tela da própria mesa.

Ele grava `C:\ISA-fase0\mesa.txt` com o IP, a porta, o programa e a placa de rede (cabo ou Wi-Fi).

### 3.2 `3-GRAVAR-TESTES.bat`

1. Pergunta se a cena foi salva e qual é o canal livre.
2. Cria um filtro do `pktmon` **só com o IP da mesa**: nada do resto do netbook é gravado.
3. Para cada teste da seção 4: mostra o que fazer e espera **ENTER** (ou **P** para pular, **S** para sair). Liga a
   gravação, conta os tempos em que **não se mexe em nada**, avisa a hora de **alterar** e de **desfazer**, e
   pergunta os valores. O técnico aperta ENTER **logo depois** de cada alteração: é essa marca de horário que permite
   achar a mensagem certa depois.
4. Para a gravação, pergunta se o AX Control continuou normal e converte o arquivo para `.pcapng`.
5. No fim, ao sair com **S** ou se algo der errado, para a gravação e remove o filtro. **Exceção:** se a janela for
   fechada no **X** no meio de um teste, o Windows encerra o script antes disso e a gravação continua: nesse caso,
   rode o `PARAR-AGORA`.

Dá para parar e continuar outro dia: rode de novo e pule (P) os testes já feitos (ele avisa quais já foram gravados).

### 3.3 `4-EMPACOTAR-E-COPIAR.bat`

1. Cria `MANIFESTO.txt` com o tamanho e o hash SHA-256 de cada arquivo.
2. Junta tudo em `C:\ISA-fase0-ENVIAR\ISA-fase0-AAAAMMDD-HHMM.zip`.
3. **Abre o `.zip` e confere cada arquivo dentro dele contra o MANIFESTO.** Se algo não bater, o `.zip` é descartado.
4. Mostra nome, tamanho e um **código** (os 12 primeiros caracteres do hash SHA-256 do `.zip`) e abre a pasta com o
   arquivo selecionado.
5. **Não envia nada e não apaga nada.** Não há upload automático e nenhuma senha ou credencial do Google passa
   pelos scripts.

### 3.4 Enviar pelo Google Drive (à mão, pelo navegador)

O técnico segue o LEIA-ME: entra em `drive.google.com` com a conta Google dele, arrasta o `.zip`, espera "Upload
concluído", confere nome e tamanho e **compartilha só com você** (como "Leitor", sem "Qualquer pessoa com o link").
Se quiser, ele escreve o código na mensagem do compartilhamento.

### 3.5 Confirmar e só então apagar

As gravações ficam no netbook (`C:\ISA-fase0` e `C:\ISA-fase0-ENVIAR`) até você confirmar. Rode o `ANALISAR`
(seção 6): se ele disser **"Todos os arquivos conferem com o MANIFESTO"** (e, se o técnico mandou, o código bater),
avise o técnico. Só então ele roda `APAGAR-GRAVACOES.bat`, que pergunta de novo antes de apagar.

### Onde ficam os arquivos

| Local | Conteúdo |
|---|---|
| `C:\ISA-fase0\` | `NN-teste.etl` (gravação bruta), `NN-teste.pcapng` (convertida), `NN-teste.marcas.json` (horários e valores), `mesa.txt`, `testes.json`, `verificacao.txt`, `registro.log`, `MANIFESTO.txt` |
| `C:\ISA-fase0-ENVIAR\` | o `.zip` pronto |
| Google Drive (conta do técnico) | a cópia enviada, compartilhada só com você. Apague do Drive depois da análise |
| seu PC | `investigacao/axios32-fase0/capturas/<nome do zip>/` e, dentro, `resultado/` |

---

## 4. Testes controlados

### Ritmo de cada teste (o `3-GRAVAR-TESTES` conduz)

1. Gravação ligada.
2. **10 s parado**, sem mexer em nada.
3. O técnico faz **a alteração** e aperta ENTER.
4. **10 s parado.**
5. O técnico **desfaz**, voltando exatamente ao valor anterior, e aperta ENTER.
6. **10 s parado.**
7. Gravação desligada.

Fazer e desfazer dá duas mudanças em horários conhecidos. É isso que permite achar a mensagem certa no meio das
outras, e é o que o analisador exige para dar confiança **ALTA** (valor A → B → A, dentro das janelas marcadas).

Use **sempre o mesmo canal livre** e valores **redondos e fáceis de reconhecer**.

| Arquivo | O que fazer (no canal livre, pelo AX Control) | Valores sugeridos |
|---|---|---|
| `00-repouso` | **60 s sem tocar em nada**, AX Control na tela principal. É a base de comparação. | — |
| `01-fader` | Fader | o atual → −10 dB → volta |
| `02-ganho` | Ganho (pré) | o atual → +10 dB acima → volta |
| `03-mute` | Mute | liga → desliga |
| `04-eq-ganho` | Ganho de **uma** banda do EQ (anote qual) | 0 dB → +6 dB → 0 dB |
| `05-eq-freq` | Frequência dessa mesma banda | ex.: 1 kHz → 2 kHz → 1 kHz |
| `06-eq-q` | Q / largura dessa banda (se existir) | ex.: 1,0 → 2,0 → 1,0 |
| `07-eq-grave` | Ganho da banda mais grave | 0 → +6 → 0 |
| `08-eq-agudo` | Ganho da banda mais aguda | 0 → +6 → 0 |
| `09-hpf-liga` | Liga/desliga o HPF (passa-altas) | desligado → ligado → desligado |
| `10-hpf-freq` | Frequência do HPF | ex.: 80 Hz → 160 Hz → 80 Hz |
| `11-comp` | Threshold do compressor | ex.: −10 → −20 → −10 dB |
| `12-comp-ratio` | Ratio do compressor | ex.: 2:1 → 4:1 → 2:1 |
| `13-gate` | Threshold do gate | ex.: −60 → −40 → −60 dB |
| `14-pan` | Pan | centro → todo à esquerda → centro |
| `15-aux` | Envio do canal para o AUX 1 | o atual → −10 dB → volta |
| `16-fx` | Envio do canal para o efeito 1 | o atual → −10 dB → volta |
| `17-nome` | Renomear o canal livre | nome atual → `TESTE` → nome atual |
| `18-telas` | **Sem alterar nada**: trocar de tela no AX Control quando pedido (mixer → canal → EQ → dinâmica → envios → mixer) | — |

Se a mesa ou o app **não tiver** algum desses recursos, pule (P) e anote "não existe". Isso também é resultado.

### Opcional: `19-reconexao`, só se o técnico concordar

O script pede para **fechar o AX Control**, abrir de novo, esperar ele conectar e carregar tudo, e aguarda 20 s.

Para que serve: ao conectar, o app costuma pedir **todos** os valores de uma vez. Esse é exatamente o "retrato
inicial" da mixagem que o ISA vai precisar.

O risco é o mesmo de fechar e abrir o app num dia comum, coisa que o técnico já faz. Se ele não reconectar, o
técnico reconecta como de costume. Faça **só com a mesa livre**.

### Ao terminar

O técnico confere se o canal livre voltou ao que era. Se algo ficou diferente, ele decide se chama a cena
"ANTES-ISA".

---

## 5. Teste do áudio USB: antes ou depois do processamento?

**Por que importa:** se a USB entrega o som **antes** do EQ, o ISA ouve o som cru e pode sugerir um corte que o
técnico já fez. Se entrega **depois**, o ISA ouve o resultado da mixagem.

**Este teste não usa rede.** Usa o computador com o ISA ligado na USB da mesa. O resultado vai para a configuração
"A USB da mesa entrega o som antes ou depois do EQ?" do ISA.

### Preparação

- **Caixas e amplificadores desligados**, ou o master no mínimo. O ruído rosa não precisa tocar na igreja.
- Celular tocando **ruído rosa** (um arquivo baixado antes, sem internet) ligado numa **entrada de linha** do canal
  livre, com phantom **desligado**.
- No canal livre: EQ, HPF, compressor e gate **desligados**; fader em 0 dB; mute desligado.
- Ganho até o medidor da mesa ficar mais ou menos no meio.
- Abra o ISA (iniciar.bat), clique em Iniciar e descubra **qual canal do ISA** se mexe com o ruído. Anote: "canal N do
  ISA = canal livre da mesa".
- No ISA, selecione esse canal para ver o espectro dele.

Antes de começar, **olhe** (sem alterar) se a mesa tem alguma tela de "USB", "Direct Out", "Ponto de envio" ou
"Pre/Post". Se tiver, **fotografe**. Pode ser que a resposta esteja escrita ali.

### Passos

Para cada linha: faça a alteração, espere 5 s, anote o que o ISA mostra (nível em dBFS e forma do espectro) e tire
um print (`Win + Shift + S`). Depois **desfaça** antes do próximo passo.

| # | Alteração no canal livre | O que observar no ISA |
|---|---|---|
| U1 | Ganho +6 dB | O nível subiu ~6 dB? |
| U2 | HPF ligado em 200 Hz | Os graves abaixo de 200 Hz caíram no espectro? |
| U3 | EQ: −12 dB em 1 kHz, Q estreito | Apareceu um "buraco" perto de 1 kHz? |
| U4 | Compressor: threshold bem baixo, ratio alto | O nível caiu? |
| U5 | Gate: threshold acima do nível do ruído | O sinal sumiu? |
| U6 | Fader em −20 dB | O nível caiu ~20 dB? |
| U7 | Mute ligado | O sinal sumiu? |

### Como ler o resultado

| Se o ISA mudou em… | Então a USB pega o som… |
|---|---|
| só U1 | logo depois do pré-amplificador, **antes** de todo o processamento |
| U1 a U3, mas não U4/U5 | **depois do EQ**, antes da dinâmica |
| U1 a U5, mas não U6/U7 | depois de todo o processamento, **antes do fader** |
| todos | **depois do fader e do mute**: o ISA ouve exatamente o que está na mixagem |
| outra combinação | anote tudo; analisamos juntos |

---

## 6. No seu computador: analisar

1. Abra o Google Drive ("Compartilhados comigo") e **baixe** o `.zip`. Ele vai para `Downloads`. Não precisa extrair.
2. **Arraste o `.zip` em cima de `ANALISAR.bat`** (ou dê dois cliques e escolha o `.zip`).
3. Ele:
   - extrai em `investigacao/axios32-fase0/capturas/<nome do zip>/` (pasta que **nunca vai para o GitHub**);
   - mostra o **código do pacote**: tem que ser igual ao que o técnico viu no netbook (se ele mandou);
   - confere cada arquivo pelo `MANIFESTO.txt`. Se aparecer "Diferente do original", baixe o `.zip` de novo;
   - converte para `.pcapng` qualquer `.etl` que tenha ficado sem converter (pode pedir administrador);
   - roda o analisador, que **só lê arquivos** e não abre conexão nenhuma;
   - abre o relatório no Bloco de Notas.

Resultados, em `capturas/<nome do zip>/resultado/`:

| Arquivo | O que é |
|---|---|
| `relatorio-automatico.md` | Relatório legível, com cada afirmação marcada como [MEDIDO], [INFERIDO], [HIPÓTESE] ou [INFORMADO] |
| `resumo.json` | O mesmo, para programas (é o que a integração futura do ISA vai ler) |
| `mensagens/<arquivo>.jsonl` | Cada mensagem reconstruída, com hora, sentido e bytes (o que parece senha vem com `*`) |

### Limitações conhecidas do analisador

- **.etl** é lido só depois de convertido para `.pcapng` (o netbook converte; o `ANALISAR` converte o que faltar).
- **Conexão criptografada (TLS / wss://):** é reconhecida e avisada, mas o conteúdo não pode ser lido numa gravação
  passiva. Nesse caso a Fase 0 só mostra tamanhos e horários.
- **WebSocket comprimido** (extensão permessage-deflate): avisado, conteúdo não decodificado.
- **Gravação que começa com a conexão já aberta** (o normal): o analisador acha o início dos quadros nas fronteiras dos
  pacotes; mensagens que começaram antes da gravação são descartadas.
- **Pacote perdido na captura:** vira um "buraco" declarado; nada é inventado no lugar. Pacotes cortados
  (sem `--pkt-size 0`) geram aviso forte.
- **Retransmissões TCP e pacotes registrados em dobro** são descartados e contados no relatório.
- **Formato que não é WebSocket nem HTTP:** cada pacote TCP vira uma "mensagem" (aproximação declarada no relatório).
- Os testes automáticos usam **dados sintéticos**: provam que o analisador funciona, **não** que ele entende a Axios 32.

Leve também: as anotações e prints do teste USB, a foto da tela de roteamento/USB da mesa (se houver), a versão do
AX Control (tela "Sobre") e a versão do firmware da mesa (tela da mesa). O relatório automático, cruzado com isso,
vira o relatório final ([RELATORIO.md](RELATORIO.md)).

---

## 7. Folha de registro (imprimir; opcional, de reserva)

Data: ____/____/______ · Responsável: ____________________ · Ensaio? ( ) sim ( ) mesa livre

Windows do netbook (winver): ____________ · Ferramenta: ( ) pktmon ( ) Wireshark versão ______

IP:porta da mesa: ______________________ · Placa: ( ) cabo ( ) Wi-Fi · Nome: ______________

Versão do AX Control: ____________ · Firmware da mesa: ____________ · Cena salva como: ______________

Canal livre usado: ______ · Nome original do canal: ______________

| Arquivo | Hora início | Parâmetro (e banda, se EQ) | Valor antes | Valor durante | Voltou para | AX Control normal? | Observações |
|---|---|---|---|---|---|---|---|
| 00-repouso | | — | — | — | — | | |
| 01-fader | | | | | | | |
| 02-ganho | | | | | | | |
| 03-mute | | | | | | | |
| 04-eq-ganho | | | | | | | |
| 05-eq-freq | | | | | | | |
| 06-eq-q | | | | | | | |
| 07-eq-grave | | | | | | | |
| 08-eq-agudo | | | | | | | |
| 09-hpf-liga | | | | | | | |
| 10-hpf-freq | | | | | | | |
| 11-comp | | | | | | | |
| 12-comp-ratio | | | | | | | |
| 13-gate | | | | | | | |
| 14-pan | | | | | | | |
| 15-aux | | | | | | | |
| 16-fx | | | | | | | |
| 17-nome | | | | | | | |
| 18-telas | | (ordem das telas) | | | | | |
| 19-reconexao (opcional) | | | | | | | |

Teste USB: canal do ISA = ______ · U1 ___ U2 ___ U3 ___ U4 ___ U5 ___ U6 ___ U7 ___ (mudou: S/N)

Incidentes (o que, quando, o que foi feito): ________________________________________________

---

## Apêndice A: comandos manuais (só se os `.bat` falharem)

Tudo num Prompt de Comando **como administrador** (Menu Iniciar → `cmd` → botão direito → Executar como
administrador), no netbook, com o AX Control aberto e conectado.

### A.1 Descobrir o IP da mesa (só olhar)

```
netstat -ano | findstr ESTABLISHED
```

Cada linha mostra `endereço local`, `endereço remoto`, estado e o **número do processo (PID)**. Para saber qual é a
do AX Control (troque 1234 pelo PID):

```
tasklist /FI "PID eq 1234"
```

O **endereço remoto** da linha do AX Control é o **IP:porta da mesa** (ex.: `192.168.0.50:8088`). A placa certa é a
do `ipconfig` com IPv4 na mesma faixa. Crie `C:\ISA-fase0\mesa.txt` com uma linha `IP=192.168.0.50`.

### A.2 Gravar com o pktmon

```
pktmon filter list
```

Deve dizer que **não há filtros**. Se houver algum, **pare**: alguém usa o pktmon nesse netbook e o
`pktmon filter remove` apagaria os filtros dessa pessoa.

```
pktmon filter add ISA-MESA -i 192.168.0.50
pktmon start --capture --comp nics --pkt-size 0 --file-name C:\ISA-fase0\00-repouso.etl
```

… faz o teste da seção 4 (contando os tempos no celular) …

```
pktmon stop
```

- `--pkt-size 0` grava o pacote inteiro. Sem isso, o pktmon guarda só os primeiros 128 bytes e perdemos os dados
  (o analisador avisa: "pacotes CORTADOS na gravação").
- `--comp nics` grava só na placa de rede, para não sair cada pacote repetido.
- Repita `start`/`stop` com o nome de cada teste.

Ao terminar: `pktmon filter remove` e `pktmon filter list` (deve estar vazio).

### A.3 Converter e analisar no seu computador

Dentro da pasta com os `.etl` (Prompt como administrador):

```
for %f in (*.etl) do pktmon etl2pcap %f --out %~nf.pcapng
```

Depois, da pasta do projeto (o IP é opcional se houver `mesa.txt`):

```
node investigacao/axios32-fase0/analisar-captura.mjs investigacao/axios32-fase0/capturas/MINHA-PASTA --mesa 192.168.0.50
```

Sem os arquivos `.marcas.json` as fases são **estimadas** e a confiança máxima é MÉDIA.

### A.4 Gravar com o Wireshark (Plano B)

1. Capture → Options.
2. Escolha a placa da mesa.
3. **Desmarque** "Enable promiscuous mode on all interfaces".
4. Em "capture filter" escreva `host 192.168.0.50` (troque pelo IP da mesa).
5. Start → faça o teste → Stop → File → Save As → `C:\ISA-fase0\00-repouso.pcapng` (um arquivo por teste, com os
   nomes da seção 4).
6. No fim, botão direito em `C:\ISA-fase0` → **Enviar para → Pasta compactada**, envie esse `.zip` pelo Google Drive
   do mesmo jeito (seção 3.4) e, no seu PC, arraste o `.zip` baixado em cima de `ANALISAR.bat`. Sem MANIFESTO, o
   `ANALISAR` avisa que não consegue conferir a cópia.
