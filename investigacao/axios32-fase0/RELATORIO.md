# Fase 0: relatório da investigação (Duonn Axios 32 × AX Control)

**Situação: AGUARDANDO CAPTURAS.** Nenhum tráfego real da Axios 32 foi analisado ainda. Tudo abaixo está
**DESCONHECIDO** até ser preenchido com evidência das gravações (ROTEIRO.md) e da folha de registro.

Regras deste relatório:

- Só entra o que foi visto no tráfego **real** da Axios 32.
- O protocolo publicado para a Axios 24 é uma **hipótese** até o CRC conferir nas gravações da 32.
- Simuladores e capturas sintéticas não contam como evidência. O relatório automático diz no topo se os dados são
  reais ou sintéticos; se disser "DADOS SINTÉTICOS", nada dele entra aqui.
- Uma mensagem só é chamada de **leitura** ou **escrita** com evidência de comportamento (ver abaixo). Sem isso, fica
  "função DESCONHECIDA".

### Como preencher

1. Rode `ANALISAR.bat` com o `.zip` do netbook (ROTEIRO, seção 6).
2. Abra `capturas/<pacote>/resultado/relatorio-automatico.md`. Cada linha ali vem marcada:
   - **[MEDIDO]**: contado ou lido diretamente nos bytes gravados;
   - **[INFERIDO]**: conclusão a partir do comportamento (horários, repetição, pares pergunta/resposta);
   - **[HIPÓTESE]**: vem da estrutura publicada da Axios 24 e só vale se o CRC conferir;
   - **[INFORMADO]**: digitado pelo técnico (IP, valores antes/durante).
3. Copie para cá só o que for [MEDIDO] ou [INFERIDO] com confiança ALTA ou MÉDIA, citando arquivo e instante.
   [HIPÓTESE] fica como hipótese até ser confirmado por um teste.

### Níveis de confiança do analisador

| Nível | Quando |
|---|---|
| **ALTA** | Valor fez A → B → A (alterou e desfez), as mudanças caíram só dentro das janelas marcadas pelo técnico, as marcações batem com o relógio da gravação e existe o arquivo de repouso para comparar |
| **MÉDIA** | Mudou dentro das janelas, mas falta uma das condições acima (ex.: não voltou ao valor original, fases estimadas sem marcação, sem repouso) |
| **BAIXA** | Mudou, mas fora das janelas em que o técnico mexeu, ou o teste não tem fases para comparar |

Valores que variam nos trechos em que ninguém mexe (ou no repouso) são tratados como **medidores** e saem da lista
de candidatos.

| # | Pergunta | Resposta | Confiança | Evidência (arquivo, instante) |
|---|---|---|---|---|
| 1 | Protocolo de comunicação (TCP/UDP, WebSocket, formato próprio) | DESCONHECIDO | | |
| 2 | IP e porta da mesa | DESCONHECIDO | | |
| 3 | Modelo e firmware anunciados pela mesa | DESCONHECIDO | | |
| 4 | Estrutura das mensagens (a estrutura da Axios 24 confere?) | DESCONHECIDO | | |
| 5 | Quantos canais e seus nomes | DESCONHECIDO | | |
| 6 | Parâmetros identificados | nenhum confirmado | | |
| 7 | Parâmetros ainda desconhecidos | todos | | |
| 8 | Alterações no AX Control são reconhecíveis? Quantas mensagens por alteração? | DESCONHECIDO | | |
| 9 | Mensagens de leitura (o app pergunta) × envios espontâneos da mesa | DESCONHECIDO | | |
| 10 | Dá para ler sem interferir no AX Control? | DESCONHECIDO (precisa de teste com 2 clientes, fase separada) | | |
| 11 | O que ainda falta testar | ver abaixo | | |
| 12 | Arquitetura proposta | ver [INTEGRACAO.md](INTEGRACAO.md) (depende de 1–10) | | |

## Parâmetros (preencher por teste)

| Parâmetro | Teste | Identificado? | Como aparece (comando/ID/byte) | Codificação do valor | Mensagens por alteração | Confiança | Confirmado por |
|---|---|---|---|---|---|---|---|
| Nome do canal | 17-nome | DESCONHECIDO | | | | | |
| Fader | 01-fader | DESCONHECIDO | | | | | |
| Ganho | 02-ganho | DESCONHECIDO | | | | | |
| Mute | 03-mute | DESCONHECIDO | | | | | |
| EQ: ganho da banda | 04, 07, 08 | DESCONHECIDO | | | | | |
| EQ: frequência | 05-eq-freq | DESCONHECIDO | | | | | |
| EQ: Q | 06-eq-q | DESCONHECIDO | | | | | |
| HPF liga/desliga | 09-hpf-liga | DESCONHECIDO | | | | | |
| HPF frequência | 10-hpf-freq | DESCONHECIDO | | | | | |
| Compressor threshold | 11-comp | DESCONHECIDO | | | | | |
| Compressor ratio | 12-comp-ratio | DESCONHECIDO | | | | | |
| Gate threshold | 13-gate | DESCONHECIDO | | | | | |
| Pan | 14-pan | DESCONHECIDO | | | | | |
| Envio AUX | 15-aux | DESCONHECIDO | | | | | |
| Envio FX | 16-fx | DESCONHECIDO | | | | | |
| Medidores | 00-repouso | DESCONHECIDO | | | | | |
| Leitura inicial completa | 19-reconexao | DESCONHECIDO | | | | | |

## Áudio USB: ponto de captura

| Passo | Mudou no ISA? |
|---|---|
| U1 ganho | DESCONHECIDO |
| U2 HPF | DESCONHECIDO |
| U3 EQ | DESCONHECIDO |
| U4 compressor | DESCONHECIDO |
| U5 gate | DESCONHECIDO |
| U6 fader | DESCONHECIDO |
| U7 mute | DESCONHECIDO |

Conclusão: DESCONHECIDO.

## O que já se sabe que falta (Fase 1, separada)

- Conexão simultânea: se a mesa aceita um segundo cliente (o ISA) sem derrubar ou deixar lento o AX Control. Testar
  com a mesa livre, com o técnico junto e só com comandos de leitura confirmados na Fase 0.
- Se a mesa avisa os outros clientes quando um deles altera algo, ou se é preciso reler periodicamente.
- Carga: com que frequência dá para ler sem atrapalhar a mesa.
