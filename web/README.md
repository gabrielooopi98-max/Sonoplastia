# ISA Web: Assistente de Som (versão navegador)

Analisa em tempo real o áudio que chega ao computador (por exemplo, pela USB da
Duonn Axios 32) e mostra medidores, espectro e recomendações baseadas em
**medições reais**. Sem entrada de áudio, nada é exibido nem inventado.

Por padrão ele **só escuta**. Opcionalmente, o **copiloto** pode ajustar ganho e
fader da mesa pela rede, sempre dentro de limites de segurança (ver abaixo).

## Como abrir

1. Precisa do [Node.js](https://nodejs.org) instalado (já está neste PC).
2. Dê dois cliques em **`iniciar.bat`**. O navegador abre em `http://127.0.0.1:5173`.
3. Clique em **Permitir acesso ao áudio**, escolha a entrada e clique em **Iniciar análise**.
4. Dê nome e tipo a cada canal (Voz, Violão, Guitarra, Baixo, Teclado, Bumbo,
   Caixa, Chimbal, Playback, Retorno). Digitando o nome ("Bumbo", "Kick",
   "Violão"…), o tipo é escolhido sozinho.

Use Chrome ou Edge. Abrir o `index.html` direto (duplo clique) **não funciona**:
o navegador só libera o áudio em `http://127.0.0.1` ou `https://`.

Testes automáticos (DSP, protocolo, política de segurança, copiloto com o
simulador): `npm test`.

## Copiloto da mesa

Tela **Mesa**. Fluxo: conectar pelo IP → ligar canais USB aos canais da mesa →
verificação guiada (uma vez por mesa/firmware) → escolher o modo.

- **Desligado** (padrão): nada é enviado à mesa.
- **Assistido**: botão *Aplicar* nas anotações de nível; nada muda sem clique.
- **Automático**: só reduz o ganho em clipping persistente (2 s+) e microfonia
  crescendo; uma ação por alerta.

Limites fixos (`server/copilot/policy.js`): só reduz; só ganho e fader; até
3 dB por ação e 6 dB por canal; 5 s entre ajustes no canal; operador mexeu →
automático fica 30 s longe do canal; 6 ações automáticas em 5 min desligam o
automático; análise parada por 3 s, queda da mesa ou qualquer falha também.
Esc ou *Parar copiloto* desliga na hora. Cada mudança é feita em rampa e
conferida relendo a mesa. Tudo fica em `data/copiloto-registro.jsonl`.

⚠️ O protocolo da Axios **não é oficial** (engenharia reversa feita numa
Axios 24) e **ainda não foi testado numa Axios 32 real**. Por isso a
verificação guiada é obrigatória.

**Simulador** para aprender e testar sem a mesa: `simulador.bat` (ou
`npm run simulador`) e conectar em `127.0.0.1`. No terminal do simulador,
`f 3 -10` simula o operador mexendo no fader do canal 3.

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
| 32 canais simultâneos | ❌ o navegador costuma entregar só 2 (Etapa 4: app desktop) |
| Chat com IA | ❌ Etapa 6 |
| Copiloto: ganho e fader pela rede (assistido/automático) | ✅ testado com o simulador; ⚠️ não testado na Axios 32 real |
| Leitura dos nomes dos canais da mesa | ✅ testado com o simulador |
| EQ, envios para retorno pela rede | ❌ ainda não mapeados no protocolo |

## Mapa do código

```
web/
├── index.html              estrutura da página
├── css/styles.css          tema escuro
├── server.js               servidor local (só 127.0.0.1) + API do copiloto
├── server/
│   ├── api.js              rotas /api (protegidas contra outros sites)
│   ├── axios/
│   │   ├── protocol.js     quadros, CRC, mapa de parâmetros (não oficial)
│   │   ├── client.js       conexão WebSocket com a mesa
│   │   └── simulator.js    SIMULADOR de mesa (para testes)
│   └── copilot/
│       ├── policy.js       limites de segurança (função pura)
│       ├── service.js      aplica, confere, desfaz, vigia, registra
│       └── storage.js      verificação e registro em data/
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
│   │   └── alerts.js       histerese (alertas não piscam)
│   ├── copilot/            cliente da API e ações por tipo de alerta
│   └── ui/                 medidores, espectro, assistente, mesa, histórico, ajustes
└── tests/                  testes (DSP, protocolo, política, copiloto)
```

### Sugestão de ordem de leitura

1. `config.js`: os números que governam tudo.
2. `audio/level-processor.js`: como medir pico, RMS e clipping.
3. `dsp/feedback.js`: o algoritmo mais interessante do projeto.
4. `analysis/rules.js`: como uma medição vira recomendação.
5. `main.js`: como as peças se conectam.

Dica: com o ISA rodando, aperte **F12 → Console** e digite `__isa` para
inspecionar o estado ao vivo (níveis, espectro, alertas).
