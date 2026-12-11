# Integração ISA ↔ Axios 32: leitura pela rede (só leitura)

**Situação (11/12/2026):** o ISA **lê** a Duonn Axios 32 pela rede, direto do navegador, ao lado do AX Control.
Ele **nunca envia mudança**. Nada é instalado no netbook: liga o computador, abre o AX Control, abre o ISA
(GitHub Pages) e ele conecta sozinho. Tudo foi testado com uma **mesa simulada**. A primeira conexão com a
mesa real ainda precisa ser conferida (seção 7).

Mudança de plano: a versão anterior desta página previa gravar o tráfego no netbook (Fase 0) antes de qualquer
conexão. O pedido passou a ser "sem abrir ou baixar pastas no netbook". Por isso a confirmação do formato saiu
das gravações e foi para dentro do ISA: a tela **Mesa → Conferir a leitura** (seção 5).

---

## 1. Como funciona

```
mesa ⇄ WebSocket ws://IP:8088 (só pedidos de leitura) ⇄ navegador
        connection.js ─► Axios32Source ─► retrato app.mesa ─► Revisão dos ajustes
                                                          └─► anotações do áudio (canal ligado à USB)
```

- O navegador fala com a mesa pelo mesmo caminho da página web da própria mesa: **WebSocket na porta 8088**
  (o programa oficial para Windows usa UDP 8086, que o navegador não abre).
- Quadro: `0x80 | LEN | CMD | dados | CRC16-MODBUS` (CRC em big-endian, LEN = dados + 3).
- O ISA envia **só três comandos**, todos de leitura:

| Comando | O que pede | Por quê |
|---|---|---|
| `0x00` INFO | identificação (família, modelo, nome) | conferir que é uma Axios 32 (modelo `0x27`) antes de ler qualquer ajuste |
| `0x06` READ | valores de 1 a 60 IDs | ganho, fader, mute, HPF, EQ, compressor, gate… dos 32 canais |
| `0x2E` NAME | nome de um canal | nomes como aparecem no AX Control |

- A mesa avisa sozinha quando algo muda (`0x25`, por exemplo um fader mexido no AX Control). O ISA só atualiza o
  valor e **nunca responde** a esses avisos.

Arquivos: `web/js/mixer/axios32/` (`protocol.js`, `map.js`, `connection.js`, `source.js`, `ticker-worker.js`),
`web/js/ui/mesa.js` (tela Mesa), `web/js/analysis/mixer-review.js` e `mixer-context.js` (recomendações).

## 2. De onde veio o protocolo

| Fonte | O que deu |
|---|---|
| Gravação da página web de uma Axios 16E (mesmo protocolo) | formato do quadro e CRC; os quadros reais estão em `web/tests/axios32.test.js` |
| Programa oficial da Axios 32 para Windows, **analisado sem executar** | identificação do modelo (`0x27`) e um pedido de leitura pronto, que confere com o CRC |
| Código aberto (MIT) para a Axios 24, módulo do Companion e Axioscontrol | posição dos parâmetros de cada canal (ID = `0x3F + 72 × canal + parâmetro`) e a codificação de cada valor |

O **AX Control não foi analisado**: os termos de uso dele proíbem engenharia reversa. O protocolo é da mesa, e
as fontes acima bastaram.

Medidores (níveis) pela rede **ficaram de fora**: não foi possível achar com segurança os IDs dos medidores da 32.

## 3. Garantias de só leitura

- `assertReadRequest()` confere **todo** quadro logo antes de `ws.send()`: só passa `0x00`, `0x06` ou `0x2E`,
  com LEN, CRC e dados válidos. Qualquer outro comando gera erro e não sai.
- `protocol.js` não exporta nenhuma função que monte quadro genérico; os testes conferem a lista de exportações.
- A mesa simulada (`web/tests/sim/`) registra qualquer quadro que não seja leitura. Testes e verificações no
  Chrome exigem **zero**.
- Nenhum valor lido é aplicado em lugar nenhum: ele só aparece na tela e nas recomendações.

## 4. Cuidados para não atrapalhar a mesa nem o AX Control

- Leitura inicial: até 10 pedidos por segundo (cerca de 6 s). Depois, cerca de 4 por segundo: mute, fader e ganho
  a cada 1 s; o resto em rodízio (cerca de 7 s por volta); nomes a cada 60 s.
- No máximo 4 pedidos esperando resposta. Pedido sem resposta em 3 s é descartado (na leitura inicial, é
  repetido uma vez).
- A mesa derruba cliente parado há uns 5 s, então o ISA nunca fica sem pedir nada enquanto está conectado.
- Mesa calada por 6 s: o ISA larga a conexão e tenta de novo depois de 2, 4, 8, 15 e 30 s.
- **Para de vez** (e não volta sozinho) se a mesa não for uma Axios 32, se responder menos de 90% da leitura
  inicial ou se mais de 10% dos valores saírem das faixas esperadas (por exemplo, outro firmware).
- Relógio da leitura num **Worker**: com a janela do ISA escondida atrás do AX Control, o Chrome segura os timers
  da página e a mesa derrubaria a conexão (seção 6).

## 5. Conferência com o AX Control (substitui as gravações da Fase 0)

Na tela **Mesa → Conferir a leitura**, o operador compara um canal com o AX Control, grupo por grupo: nomes;
mute, fader e ganho; HPF; EQ; compressor e gate; +48 V e pan.

| Marcação | Certeza no retrato | Efeito |
|---|---|---|
| A conferir (padrão) | `hipotese` | aparece na tela e nas anotações como "leitura ainda não conferida"; **não muda** nenhuma recomendação |
| Confere | `confirmado` | passa a ajustar as recomendações (ex.: "o HPF já está em 100 Hz") e entra na Revisão dos ajustes |
| Não confere | (fora) | deixa de ser usado; na tabela aparece "×" |

A leitura da mesa nunca cria nem esconde alertas do áudio: ela só acrescenta contexto.

## 6. Navegador (medido no Chrome 158)

| Situação | Resultado |
|---|---|
| Site https (GitHub Pages) → `ws://` de IP privado (192.168.x, 10.x, 172.16–31.x) | funciona depois de **Permitir** no aviso de "acesso à rede local" (fica salvo) |
| Permissão bloqueada | conexão recusada; o ISA explica como liberar e reconecta sozinho quando liberada |
| IP "da internet", como **172.14.x.x** (Wi-Fi da própria mesa) | bloqueado antes de tentar (conteúdo não seguro). Saída: mesa no roteador pelo cabo, ou "Conteúdo não seguro → Permitir" nas configurações do site |
| Nome sem ponto (ex.: `axios32`) | bloqueado; o ISA só aceita IP numérico |
| Aba escondida (AX Control por cima) | timers da página: **1 disparo por minuto**, mesmo com WebSocket aberto. Timer no Worker: **10 por segundo**. Com o Worker, a conexão ficou de pé por 90 s escondida, a cerca de 3,8 pedidos/s, sem perda |
| ISA aberto pelo `iniciar.bat` (página local) | não pede permissão de rede local |

O Chrome marca `ws://` vindo de página https como "inseguro, obsoleto". Se um dia isso virar bloqueio, a saída é
abrir o ISA pelo `iniciar.bat`, porque página local não tem essa restrição.

## 7. Primeira conexão com a mesa real (fora do culto)

1. Abra o AX Control e confira que ele está conectado normalmente.
2. No ISA: **Mesa** → IP da mesa → **Conectar** → **Permitir** no aviso do navegador.
3. Durante uns 5 minutos, mexa no AX Control como sempre. Se ele ficar lento, travar ou desconectar, clique em
   **Desconectar** no ISA e copie o **Diagnóstico da conexão**.
4. Em **Conferir a leitura**, compare canal a canal e marque cada grupo.
5. Se aparecer "Valores fora do esperado" ou "Esta mesa não é uma Axios 32", o ISA já parou sozinho: copie o
   Diagnóstico.

O que só a mesa real responde: quantos aparelhos ela aceita ao mesmo tempo; se o firmware da igreja usa o mesmo
mapa (a conferência e a checagem de faixas protegem contra isso); se ela envia os avisos `0x25` para todos os
aparelhos conectados.

## 8. O que NÃO será feito

- Nenhum comando de escrita. O ISA continua **só recomendando**; quem mexe é o operador.
- Nenhuma engenharia reversa do AX Control.
- Nenhum IP, nome de canal ou gravação da igreja no repositório público. A mesa simulada usa dados inventados.
