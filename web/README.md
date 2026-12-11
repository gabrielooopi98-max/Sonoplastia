# ISA Web: Assistente de Som (versão navegador)

Analisa em tempo real o áudio que chega ao computador (por exemplo, pela USB da
Duonn Axios 32) e mostra medidores, espectro e recomendações baseadas em
**medições reais**. Sem entrada de áudio, nada é exibido nem inventado.

Ele **só escuta e recomenda**: não tem nenhuma conexão de controle com a mesa.
Quem decide e aplica cada ajuste é o operador. Pela rede, ele pode **ler** os
ajustes da Axios 32 ao lado do AX Control (tela **Mesa**), sem nunca enviar
mudança: detalhes em
[investigacao/axios32-fase0/INTEGRACAO.md](../investigacao/axios32-fase0/INTEGRACAO.md).

## Como abrir

1. Precisa do [Node.js](https://nodejs.org) 16 ou mais novo (já está neste PC).
   Sem Node, use a versão online (veja o README da pasta de cima).
2. Dê dois cliques em **`iniciar.bat`**. O navegador abre em `http://127.0.0.1:5173`.
3. Clique em **Permitir acesso ao áudio**, escolha a entrada e clique em **Iniciar análise**.
4. Dê nome e tipo a cada canal (Voz, Violão, Guitarra, Baixo, Teclado, Bumbo,
   Caixa, Chimbal, Playback, Retorno). Digitando o nome ("Bumbo", "Kick",
   "Violão"…), o tipo é escolhido sozinho.

Use Chrome ou Edge. Abrir o `index.html` direto (duplo clique) **não funciona**:
o navegador só libera o áudio em `http://127.0.0.1` ou `https://`.

Testes automáticos do processamento de sinal e das regras: `npm test`
(precisa do Node.js 18 ou mais novo).

## O que é real e o que ainda não existe

| Recurso | Situação |
|---|---|
| Medidores de pico e RMS, LED de clip | ✅ medição exata, amostra por amostra (AudioWorklet) |
| Detecção de clipping | ✅ 3+ amostras seguidas acima de −0,1 dBFS |
| Analisador de espectro | ✅ FFT de 8192 pontos |
| Timbre por tipo de fonte: voz, violão, guitarra, baixo, teclado, bumbo, caixa, chimbal | ✅ medido; ⚠️ limiares heurísticos, a calibrar |
| Tipo do canal reconhecido pelo nome ("Bumbo", "Kick", "Violão"…) | ✅ |
| Possível microfonia (voz, violão, retorno) | ✅ medido; testado com sinal conhecido; ⚠️ pode confundir nota pura muito longa |
| Playback × vozes | ✅ só com captura pós-fader (configurar em Ajustes) |
| Histórico + exportação CSV/JSON | ✅ |
| Leitura da Axios 32 pela rede: nomes, mute, ganho, fader, HPF, EQ, compressor, gate | ✅ só leitura; testada com mesa simulada; ⚠️ conferir com o AX Control na primeira conexão (tela Mesa) |
| Revisão dos ajustes lidos (HPF desligado na voz, reforço grande de EQ, ganho/fader nos extremos) | ✅ só com valores conferidos |
| Fileira dos 32 canais na tela Mesa (nome, mute, +48 V, HPF, EQ, comp., gate, posição do fader, ganho) em bancos de 8/16 | ✅ só o que foi lido pela rede; sem medidor de nível |
| Medidores da mesa pela rede | ❌ IDs dos medidores da Axios 32 não confirmados |
| 32 canais simultâneos | ❌ o navegador costuma entregar só 2 (Etapa 4: app desktop) |
| Chat com IA | ❌ Etapa 6 |
| Ajustar a mesa sozinho | ❌ fora do projeto por decisão: o ISA só recomenda |

## Mapa do código

```
web/
├── index.html              estrutura da página
├── css/styles.css          tema escuro
├── server.js               servidor local mínimo (só 127.0.0.1)
├── js/
│   ├── config.js           TODOS os limiares, comentados
│   ├── main.js             liga tudo: áudio → análise → tela
│   ├── audio/
│   │   ├── engine.js       abre a entrada e monta o grafo Web Audio
│   │   └── level-processor.js  roda na thread de áudio: pico, RMS, clipping
│   ├── dsp/                funções puras de processamento de sinal
│   │   ├── units.js        dB, formatação
│   │   ├── bands.js        energia por banda
│   │   └── feedback.js     detecção de picos e rastreamento (microfonia)
│   ├── analysis/
│   │   ├── profiles.js     perfis por instrumento: regiões, limiares, sugestões
│   │   ├── channel-state.js  o que o ISA lembra de cada canal
│   │   ├── rules.js        medições → achados com evidência
│   │   ├── alerts.js       histerese (alertas não piscam)
│   │   ├── mixer-review.js   revisão dos ajustes lidos da mesa (sem áudio)
│   │   └── mixer-context.js  acrescenta às anotações os ajustes do canal na mesa
│   ├── mixer/              retrato da mesa (só leitura)
│   │   ├── snapshot.js     valor + fonte + certeza de cada parâmetro
│   │   ├── sources.js      contrato de fonte só de leitura e a fonte do operador
│   │   └── axios32/        leitura da Axios 32 pela rede (WebSocket 8088)
│   │       ├── protocol.js   quadros e CRC; só monta pedidos de leitura
│   │       ├── map.js        onde fica cada ajuste de canal e como decodificar
│   │       ├── connection.js conexão, agenda de pedidos, quedas e permissões
│   │       ├── ticker-worker.js  relógio da leitura (segue com a janela escondida)
│   │       └── source.js     o que entra no retrato, conforme a conferência
│   └── ui/                 medidores, espectro, assistente, mesa, histórico, ajustes
└── tests/                  testes (DSP, regras, retrato e Axios 32)
    └── sim/                mesa Axios 32 SIMULADA (dados inventados) para testes
```

### Testar a tela Mesa sem a mesa

```
node tests/sim/servidor-simulado.mjs
```

Ele sobe uma Axios 32 **simulada** (dados inventados) em `ws://127.0.0.1:18088`.
No ISA aberto pelo `iniciar.bat`, vá em **Mesa**, digite `127.0.0.1:18088` e
clique em **Conectar**. O terminal avisa se o ISA mandar qualquer coisa que não
seja pedido de leitura.

### Sugestão de ordem de leitura

1. `config.js`: os números que governam tudo.
2. `audio/level-processor.js`: como medir pico, RMS e clipping.
3. `dsp/feedback.js`: o algoritmo mais interessante do projeto.
4. `analysis/rules.js`: como uma medição vira recomendação.
5. `main.js`: como as peças se conectam.

Dica: com o ISA rodando, aperte **F12 → Console** e digite `__isa` para
inspecionar o estado ao vivo (níveis, espectro, alertas).
