// "Entender e resolver": para cada alerta, por que acontece, como confirmar
// no ouvido e o passo a passo na mesa.
//
// O passo a passo se adapta ao que a mesa TEM (Ajustes → Minha mesa):
// filtro passa-altas por canal, EQ paramétrico por canal e EQ gráfico nas
// saídas. As fichas da Duonn Axios 32 que encontramos não confirmam esses
// recursos, então o padrão é "não sei": o texto traz a forma principal e a
// alternativa.
//
// Todo texto aqui é conhecimento de mixagem ao vivo, não medição. As
// medições (frequência, quantidade, Q) vêm do achado (alert.fix).

import { fmtEqHz, fmtNum } from '../dsp/units.js';
import { escapeHtml } from '../ui/dom.js';

export const MIXER_DEFAULT = Object.freeze({ hpf: 'naosei', peq: 'naosei', geq: 'naosei' });

/** Recursos da mesa configurados pelo operador (sim | nao | naosei). */
export function mixerCaps(settings) {
  return { ...MIXER_DEFAULT, ...(settings?.mixer ?? {}) };
}

const lower1 = (s) => s.charAt(0).toLowerCase() + s.slice(1);

/** Texto conforme a mesa tem (sim), não tem (nao) ou não se sabe (naosei). */
export function byCap(value, yes, no) {
  if (value === 'sim') return yes;
  if (value === 'nao') return no;
  return `${yes} <span class="alt">Se a mesa não tiver: ${lower1(no)}</span>`;
}

/** Passos na mesa para aplicar uma correção (fix). */
export function fixSteps(fix, caps, name) {
  if (!fix) return [];
  const N = `<b>${escapeHtml(name)}</b>`;
  const hz = fmtEqHz(fix.freq);
  const q = fix.q ? fmtNum(fix.q, 1) : '';
  switch (fix.kind) {
    case 'hpf':
      return [
        byCap(
          caps.hpf,
          `Ative o filtro passa-altas (HPF / low cut) do canal ${N} em <b>${hz}</b>.`,
          `Use a banda mais grave do EQ do canal ${N} em modo prateleira (shelf), cortando 6 a 10 dB abaixo de ${hz}.`,
        ),
      ];
    case 'lpf':
      return [
        `Se o canal ${N} tiver filtro passa-baixas (LPF / high cut), ajuste em <b>${hz}</b>. Se não tiver, use a banda mais aguda do EQ em prateleira (shelf), cortando 3 a 6 dB acima de ${hz}.`,
      ];
    case 'cut':
      return [
        byCap(
          caps.peq,
          `No EQ do canal ${N}, use uma banda paramétrica: frequência <b>${hz}</b>, ganho <b>−${-fix.gainDb} dB</b>, Q <b>${q}</b>.`,
          `Corte ${-fix.gainDb} dB na banda do EQ do canal ${N} mais próxima de ${hz}.`,
        ),
      ];
    case 'boost':
      return [
        byCap(
          caps.peq,
          `No EQ do canal ${N}, use uma banda paramétrica: frequência <b>${hz}</b>, ganho <b>+${fix.gainDb} dB</b>, Q <b>${q}</b>.`,
          `Reforce ${fix.gainDb} dB na banda do EQ do canal ${N} mais próxima de ${hz}.`,
        ),
        'Reforce pouco: cada dB a mais aproxima o canal da microfonia.',
      ];
    case 'notch':
      return [
        byCap(
          caps.geq,
          `No EQ gráfico da saída onde o apito acontece (PA ou retorno), corte <b>${-fix.gainDb} dB</b> na banda de <b>${fmtEqHz(fix.geqBand)}</b>.`,
          `No EQ do canal ${N}, corte ${-fix.gainDb} dB em ${hz} com o filtro mais estreito disponível (Q 8 ou mais).`,
        ),
      ];
    case 'hum':
      return [
        `Só como paliativo, se não achar a causa: ${byCap(
          caps.peq,
          `cortes estreitos (Q 8 a 10) de 6 a 10 dB em ${fix.freqs.join(', ')} Hz no EQ do canal ${N}.`,
          `filtro passa-altas acima de 80 Hz no canal ${N} (tira os 60 Hz, mas não os múltiplos).`,
        )}`,
      ];
    default:
      return [];
  }
}

/** Como confirmar no ouvido, por tipo de correção. */
function earForFix(fix) {
  switch (fix?.kind) {
    case 'hpf':
      return 'Ouça o canal em solo (PFL / Solo) no fone e suba o filtro devagar até o som começar a "afinar"; então volte um pouco. Se o timbre não mudou e o ronco sumiu, está no ponto.';
    case 'lpf':
      return 'Compare com o filtro ligado e desligado: o chiado deve sumir sem o instrumento perder o ataque.';
    case 'cut':
      return `Faça a varredura: no EQ, um reforço temporário de +6 dB com Q estreito em ${fmtEqHz(fix.freq)}, movendo a frequência um pouco para os lados. Onde o problema ficar mais evidente é o ponto certo. Então troque o reforço pelo corte sugerido.`;
    case 'boost':
      return 'Aplique o reforço e compare ligando e desligando o EQ do canal. Se ficou mais claro sem ficar áspero, mantenha.';
    default:
      return '';
  }
}

/** Conteúdo das regras que valem para qualquer canal (e as gerais). */
const RULE_INFO = {
  clipping: {
    why: 'O sinal passou do máximo que o conversor digital representa (0 dBFS). A forma de onda é "cortada" e vira distorção, que nenhum ajuste depois (fader, EQ) consegue consertar.',
    ear: 'Distorção soa áspera e "rachada" nos momentos mais fortes (refrão, grito, batida). Ouça o canal em solo no fone para ter certeza.',
    steps: ({ N, settings }) => [
      `Reduza o GAIN (ganho de entrada) do canal ${N} de 3 em 3 dB até os picos ficarem entre −12 e −6 dBFS no medidor do ISA.`,
      'Se o ganho já está no mínimo e ainda distorce: ligue o PAD (atenuador) do canal, se houver, ou peça para baixar o volume na fonte (teclado, playback, amplificador) ou afastar o microfone.',
      'Recupere o volume no fader, não no ganho.',
      ...(settings?.tapPoint === 'pos'
        ? ['A captura está marcada como pós-fader: confira também se o fader ou reforços de EQ estão altos demais.']
        : []),
      'Clique no LED de CLIP da faixa para apagá-lo e acompanhe por alguns minutos.',
    ],
  },
  headroom: {
    why: 'Os picos estão chegando a menos de 3 dB do máximo. Num momento mais forte (refrão, grito, batida) o canal vai distorcer.',
    ear: 'Ainda não há distorção audível. Preste atenção nos momentos mais fortes.',
    steps: ({ N }) => [
      `Reduza 2 a 4 dB o GAIN do canal ${N}.`,
      'No próximo ensaio, ajuste o ganho com a pessoa cantando ou tocando no volume MAIS FORTE do culto, não no mais fraco.',
    ],
  },
  'nivel-baixo': {
    why: 'Com ganho baixo na entrada, é preciso subir muito o fader, e junto sobe o chiado do pré-amplificador e dos cabos.',
    ear: 'Em solo no fone, o canal tem chiado de fundo perceptível quando você sobe o volume.',
    steps: ({ N }) => [
      'Peça para a pessoa falar, cantar ou tocar no volume normal do culto.',
      `Suba o GAIN do canal ${N} até os picos chegarem perto de −12 dBFS no medidor do ISA.`,
      'Se for microfone condensador (de mesa, lapela ou coral), confira se o phantom +48 V está ligado.',
      'Depois, baixe o fader se o volume ficou alto. O ganho define a qualidade; o fader, o volume.',
    ],
  },
  microfonia: {
    why: 'O som do PA ou do retorno volta para o microfone e é amplificado de novo, em ciclo. Apita na frequência em que sala, microfone e caixa somam mais.',
    ear: 'Um apito ou "uivo" numa nota só, que cresce. Se for grave, soa como um "hummm" que vai inchando.',
    steps: ({ N, fix, caps }) => [
      `Agora: abaixe 3 a 6 dB o envio do canal ${N} para o retorno mais próximo. Se o apito parar, a microfonia é no retorno; se não, abaixe o fader principal: aí ela é no PA.`,
      ...fixSteps(fix, caps, N.replace(/<\/?b>/g, '')),
      'Posicione o retorno ATRÁS do microfone: a parte de trás de uma cápsula cardioide é a que menos capta.',
      'Peça para a pessoa ficar mais perto do microfone: assim dá para usar menos ganho.',
      'No ensaio, anote as frequências que mais apitam (Histórico → Resumo) e deixe cortes fixos nelas.',
    ],
  },
  zumbido: {
    why: 'Zumbido em 60 Hz e múltiplos vem da rede elétrica: laço de terra (equipamentos ligados em tomadas de circuitos diferentes), cabo com a malha rompida, cabo de áudio passando junto de cabo de força ou dimmer de luz.',
    ear: 'Um "hummm" grave e constante, que continua mesmo quando ninguém fala ou toca. Mexa no fader do canal: se o zumbido muda junto, ele vem deste canal.',
    steps: ({ N, fix, caps }) => [
      `Troque o cabo do canal ${N} por outro e veja se o zumbido some.`,
      'Se for instrumento (violão, guitarra, teclado), passe por uma DI com chave GROUND LIFT e experimente ligar e desligar a chave.',
      'Ligue o instrumento ou amplificador na mesma régua (mesmo circuito elétrico) da mesa.',
      'Afaste os cabos de áudio dos cabos de energia e de dimmers. Se precisar cruzar, cruze em ângulo reto.',
      'Nunca tire o pino terra da tomada para "resolver" zumbido: é risco de choque.',
      ...fixSteps(fix, caps, N.replace(/<\/?b>/g, '')),
    ],
  },
  'playback-alto': {
    why: 'O playback está bem mais alto que a voz principal. A letra fica difícil de entender, e quem canta tende a forçar a voz.',
    ear: 'Do meio da igreja, a letra das vozes fica difícil de entender quando o playback entra.',
    steps: () => [
      'Abaixe o fader do playback 3 dB ou suba a voz principal 2 a 3 dB.',
      'Confira do meio da igreja: a letra precisa ser entendida.',
      'Se acontece em toda música, ajuste o nível de saída do computador ou aparelho do playback antes do culto.',
    ],
  },
};

/**
 * Conteúdo de "Entender e resolver" de um alerta.
 * @returns {{why:string, ear:string, steps:string[]}} HTML seguro (nomes escapados)
 */
export function explainAlert(alert, { channelName, settings }) {
  const caps = mixerCaps(settings);
  const name = channelName ?? 'Geral';
  const N = `<b>${escapeHtml(name)}</b>`;
  const info = RULE_INFO[alert.ruleId];
  if (info) {
    return {
      why: info.why,
      ear: info.ear,
      steps: info.steps({ N, fix: alert.fix, caps, settings }),
    };
  }
  // Regras de timbre (vêm do perfil do instrumento).
  return {
    why: alert.why ?? '',
    ear: earForFix(alert.fix),
    steps: [
      ...fixSteps(alert.fix, caps, name),
      'Volte ao ISA: em poucos segundos a média do timbre se atualiza e, se o ajuste resolveu, o alerta some.',
    ],
  };
}
