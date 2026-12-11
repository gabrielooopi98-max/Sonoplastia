# Integração futura ISA ↔ Axios 32: o que já está pronto e o que espera a Fase 0

**Situação:** o ISA **não conecta** na mesa e **não tem nenhum comando de escrita**. Esta página descreve a estrutura
preparada no ISA e o que só pode ser feito depois de analisarmos as gravações **reais** da Fase 0.

---

## 1. Já existe no ISA (sem conexão com a mesa)

| Peça | Arquivo | O que faz hoje |
|---|---|---|
| Retrato da mesa | `web/js/mixer/snapshot.js` | Guarda, parâmetro a parâmetro, **o valor, a fonte** (operador ou mesa), **a certeza** (confirmado, informado, hipótese) e o horário. Avisa quem se inscreveu quando um valor efetivo muda. Recusa parâmetros fora da lista conhecida. |
| Contrato de fonte | `web/js/mixer/sources.js` | `assertReadOnly()` recusa qualquer fonte com método de escrita (`send`, `write`, `set…`, `apply`, `recall`…). `pull()` passa os valores de uma fonte para o retrato. |
| Fonte do operador | `OperatorSource` em `sources.js` | Nomes e tipos de canal digitados no ISA, "Minha mesa" e o ponto de captura. Valores padrão ("Canal 3", "não sei") **não** entram. |
| Entrega à análise | `web/js/main.js` | A cada análise, `ctx.mixer` aponta para o retrato. **Nenhuma regra o usa ainda**: as sugestões continuam idênticas. |
| Testes | `web/tests/mixer.test.js` | Prioridade entre fontes, divergência, avisos de mudança, recusa de escrita e de parâmetros desconhecidos. |

No navegador, `__isa.mixer.toJSON()` (F12 → Console) mostra o retrato atual.

### Regras do retrato

- **confirmado** só pode vir de uma fonte `mesa`, e só depois que a Fase 0 confirmar o formato daquele parâmetro com
  confiança ALTA nas gravações reais.
- O que o operador digita é sempre **informado**.
- Leitura da mesa por formato ainda não confirmado é **hipótese** e nunca passa por cima do que o operador informou.
- Quando as fontes discordam, vale a mais certa, mas as outras versões continuam guardadas (`versions()`,
  `conflict()`), para o ISA poder mostrar a divergência em vez de escondê-la.

---

## 2. O que cada resultado da Fase 0 libera

| Evidência da Fase 0 (relatório automático + RELATORIO.md) | Libera |
|---|---|
| Protocolo, IP e porta da mesa ([MEDIDO]) | Escolher como a fonte de rede vai receber os dados (seção 3) |
| Estrutura das mensagens (a da Axios 24 confere ou não) | Escrever o decodificador. Sem isso, nada é lido |
| Parâmetro identificado com confiança **ALTA** (A → B → A nas janelas) | Incluir **esse** parâmetro no decodificador como `confirmado` |
| Parâmetro só com MÉDIA/BAIXA | Fica fora, ou entra como `hipotese`, sem influenciar sugestões |
| Envio espontâneo da mesa × só responde a pedidos | Se basta ouvir ou se é preciso perguntar (e com que frequência) |
| Leitura inicial (teste 19-reconexao) | Montar o retrato completo ao conectar: canais, nomes, valores |
| Teste USB (U1–U7) | Saber se o áudio que o ISA ouve é antes ou depois do EQ/fader, e portanto se o ISA deve descontar o EQ atual antes de sugerir um corte |
| AX Control normal em todos os testes | Condição para qualquer passo seguinte |

---

## 3. Arquitetura proposta (a decidir com as evidências)

O navegador não abre conexões TCP/UDP comuns, então a fonte de rede, se existir, rodará no `web/server.js`
(Node, no mesmo computador) e entregará ao navegador **apenas leituras**, já decodificadas.

```
mesa ──(rede)──► [fonte de rede: só leitura, no server.js] ──► retrato (snapshot.js) ──► ctx.mixer ──► regras
                                                                   ▲
operador (nomes, tipos, Minha mesa) ── OperatorSource ─────────────┘
```

Duas formas possíveis, ainda **sem decisão**:

| Forma | Como | Prós | Contras / o que precisa antes |
|---|---|---|---|
| **A. Ouvir** | Ler passivamente o tráfego que o AX Control já troca (como na Fase 0) | Nenhuma conexão nova com a mesa | Só funciona se o ISA rodar no mesmo netbook do AX Control; depende do pktmon em tempo real |
| **B. Segundo cliente** | O ISA abre a própria conexão e só **pergunta** (leitura) | Independe do AX Control | Exige um teste separado (Fase 1) provando que a mesa aceita dois clientes sem afetar o AX Control; só com mensagens de leitura confirmadas |

Qualquer das duas segue as regras: só leitura (`assertReadOnly`), limite de frequência, desligar ao primeiro sinal
de problema no AX Control, e nenhum IP ou nome de canal no repositório público.

---

## 4. O que NÃO será feito

- Nenhum comando de escrita, em nenhuma fase planejada. O ISA continua **só recomendando**; quem mexe é o técnico.
- Nenhuma conexão com a mesa antes de analisarmos juntos as evidências reais da Fase 0.
- O protocolo publicado da Axios 24 não será tratado como válido para a 32 sem o CRC e os testes conferirem.
- Capturas sintéticas e simuladores não contam como compatibilidade.
