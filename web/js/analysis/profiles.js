// Perfis de análise por tipo de fonte (voz, violão, bumbo...).
//
// Por que perfis? Cada fonte ocupa regiões diferentes do espectro e tem
// problemas típicos diferentes. Muito grave é normal num bumbo e é problema
// numa voz. O perfil define:
//   - bands: as regiões do espectro que importam para aquela fonte;
//   - ref:   a região de referência (as outras são comparadas com ela);
//   - rules: comparações que indicam um problema, e o ajuste sugerido;
//   - feedback: se faz sentido procurar microfonia nesse tipo de canal;
//   - hum: se faz sentido procurar zumbido de 60 Hz (fora: baixo, bumbo e
//     teclado, que têm notas legítimas perto de 60 Hz).
//
// Cada regra traz também:
//   - fix: o tipo de correção na mesa ('hpf', 'cut', 'boost', 'lpf'). Para
//     'cut', a frequência e o Q vêm da MEDIÇÃO (onde está o excesso);
//   - why: por que esse problema costuma acontecer.
//
// As comparações usam o NÍVEL MÉDIO de cada região (potência média por faixa
// da FFT), que corresponde à "altura" que você vê no gráfico do espectro.
//
// TODOS os limiares de timbre são HEURÍSTICOS: pontos de partida baseados em
// práticas comuns de mixagem ao vivo. Eles serão calibrados com gravações
// reais da igreja (Etapa 8).
//
// Voz, violão, guitarra e teclado usam as mesmas 5 regiões (como os
// botões de um EQ de 4 bandas, mais o sub):
//   Sub 20–80 Hz · Grave 80–250 Hz · Médio-grave 250 Hz–1 kHz ·
//   Médio-agudo 1–4 kHz · Agudo 4–12 kHz
// A REFERÊNCIA é o médio-grave. Ela não pode conter outra região: comparar
// uma parte com o todo do qual ela faz parte dá uma escala quase travada
// (o médio-agudo, dentro de "250 Hz–4 kHz", nunca passaria de +1 dB).
//
// Como achamos os limiares da voz: calculamos quanto cada região dá numa voz
// "média" (espectro médio de fala da norma ANSI S3.5, valores aproximados,
// 1 m de distância) e colocamos o limiar a uma margem desse valor típico:
//   região        típico   limiar
//   grave           0 dB    +6 dB  (excesso)
//   médio-agudo   −14 dB   −22 / −6 dB (sem presença / estridente)
//   agudo         −30 dB   −38 / −15 dB (abafada / sibilância)
// Os limiares dos instrumentos foram convertidos da referência antiga
// ("médios", 250 Hz–4 kHz) supondo um espectro de ruído rosa.

export const GROUPS = [
  { id: 'vozes', label: 'Vozes', color: '#6aa8ff' },
  { id: 'instrumentos', label: 'Instrumentos', color: '#b48cff' },
  { id: 'bateria', label: 'Bateria', color: '#cfa57a' },
  { id: 'mix', label: 'Playback e retornos', color: '#8a929c' },
  { id: 'outros', label: 'Outros', color: '#8a929c' },
];

const band = (name, f0, f1) => ({ name, range: [f0, f1] });

/** As 5 regiões comuns de voz e instrumentos melódicos. */
const melodicBands = () => ({
  sub: band('Sub', 20, 80),
  grave: band('Grave', 80, 250),
  medioGrave: band('Médio-grave', 250, 1000),
  medioAgudo: band('Médio-agudo', 1000, 4000),
  agudo: band('Agudo', 4000, 12000),
});

export const PROFILES = {
  voz: {
    label: 'Voz',
    group: 'vozes',
    feedback: true,
    hum: true,
    ref: 'medioGrave',
    bands: melodicBands(),
    rules: [
      {
        id: 'ronco', label: 'Ronco / pancadas', band: 'sub', cmp: 'above', db: -12, severity: 'atencao',
        title: 'Muita energia abaixo de 80 Hz na voz',
        fix: { kind: 'hpf', freq: 100 },
        why: 'Pancadas no microfone, respiração, vento e vibração do pedestal ou do palco geram energia abaixo de 80 Hz. A voz quase não tem nada útil ali, e essa energia consome potência do PA e deixa o som pesado.',
        action: 'Ative o filtro passa-altas (HPF / low cut) do canal em torno de 100 Hz. Voz quase não tem conteúdo útil nessa região; ali ficam pancadas no microfone, vento e ronco.',
      },
      {
        id: 'graves', label: 'Excesso de grave', band: 'grave', cmp: 'above', db: 6, severity: 'sugestao',
        title: 'A voz parece ter excesso de grave',
        fix: { kind: 'cut' },
        why: 'Quanto mais perto da boca, mais um microfone direcional reforça o grave (efeito de proximidade). Também acontece com vozes graves e com o microfone encostado no queixo.',
        action: 'Peça para afastar um pouco o microfone da boca (efeito de proximidade) ou corte 2 a 3 dB entre 150 e 250 Hz. Confirme no ouvido.',
      },
      {
        id: 'sem-presenca', label: 'Sem presença', band: 'medioAgudo', cmp: 'below', db: -22, severity: 'sugestao',
        title: 'Voz sem presença (médio-grave dominando)',
        fix: { kind: 'boost', freq: 3000 },
        why: 'A clareza das palavras (as consoantes) fica entre 1 e 4 kHz. Quando o médio-grave domina, a voz soa fechada e some quando a banda toca.',
        action: 'A voz pode soar "fechada" ou "de caixa". Corte 2 a 3 dB entre 300 e 600 Hz ou reforce 2 a 3 dB entre 2 e 4 kHz. Confira também se o cantor está falando de frente para o microfone.',
      },
      {
        id: 'estridente', label: 'Estridente', band: 'medioAgudo', cmp: 'above', db: -6, severity: 'sugestao',
        title: 'Voz estridente (médio-agudo forte)',
        fix: { kind: 'cut' },
        why: 'O ouvido é mais sensível justamente entre 1 e 4 kHz: excesso ali soa agressivo e cansa. Pode vir de EQ exagerado, de microfone muito brilhante ou do cantor gritando perto da cápsula.',
        action: 'Se a voz estiver cansando o ouvido ou "gritando", corte 2 a 3 dB entre 2 e 4 kHz, com filtro de largura média.',
      },
      {
        id: 'abafada', label: 'Voz abafada', band: 'agudo', cmp: 'below', db: -38, severity: 'sugestao',
        title: 'A voz parece abafada',
        fix: { kind: 'boost', freq: 5000 },
        why: 'Sem agudo, a voz perde o ar e a clareza. Causas comuns: falar fora do eixo do microfone, mão cobrindo o globo, espuma grossa ou microfone gasto.',
        action: 'Verifique a posição do microfone (falar de frente para a cápsula) e a espuma/globo. Se precisar, reforce 2 a 3 dB entre 4 e 6 kHz.',
      },
      {
        id: 'sibilancia', label: 'Agudo forte', band: 'agudo', cmp: 'above', db: -15, severity: 'sugestao',
        title: 'Agudo forte na voz (sibilância)',
        fix: { kind: 'cut' },
        why: 'Os "S" e "X" concentram energia entre 5 e 8 kHz. Microfones brilhantes e EQ com muito agudo exageram isso.',
        action: 'Se os "S" estiverem incomodando, corte 2 a 3 dB entre 5 e 8 kHz ou use um de-esser, se a mesa tiver.',
      },
    ],
  },

  violao: {
    label: 'Violão',
    group: 'instrumentos',
    feedback: true, // a caixa acústica do violão ressoa com o PA e o retorno
    hum: true,
    ref: 'medioGrave',
    bands: melodicBands(),
    rules: [
      {
        id: 'ronco', label: 'Ronco', band: 'sub', cmp: 'above', db: -12, severity: 'atencao',
        title: 'Energia abaixo de 80 Hz no violão',
        fix: { kind: 'hpf', freq: 80 },
        why: 'Abaixo do Mi grave (82 Hz) o violão não tem notas. Essa energia vem de batidas no tampo e da caixa do violão ressoando com o som da igreja (é o começo de uma microfonia grave).',
        action: 'Ative o HPF entre 70 e 90 Hz. A nota mais grave do violão (Mi) fica em 82 Hz; abaixo disso só há ronco, batidas no tampo e realimentação.',
      },
      {
        id: 'embolado', label: 'Embolado', band: 'grave', cmp: 'above', db: 4, severity: 'sugestao',
        title: 'Violão embolado (excesso de grave)',
        fix: { kind: 'cut' },
        why: 'Captação piezo e microfone apontado para a boca do violão reforçam a ressonância do corpo entre 150 e 250 Hz, que embola com o baixo e com as vozes.',
        action: 'Corte 2 a 4 dB entre 150 e 250 Hz. É comum com captação piezo ou com o microfone apontado para a boca do violão.',
      },
      {
        id: 'sem-brilho', label: 'Sem brilho', band: 'agudo', cmp: 'below', db: -32, severity: 'sugestao',
        title: 'Violão sem brilho',
        fix: { kind: 'boost', freq: 6000 },
        why: 'Cordas velhas, captação de baixa qualidade ou o EQ do próprio violão com agudo baixo deixam o violão sem definição.',
        action: 'Reforce 2 a 3 dB entre 5 e 8 kHz. Se não resolver, verifique a captação e o estado das cordas.',
      },
    ],
  },

  guitarra: {
    label: 'Guitarra',
    group: 'instrumentos',
    feedback: false, // notas sustentadas e microfonia proposital enganariam o detector
    hum: true, // amplificador e pedais são fontes comuns de zumbido
    ref: 'medioGrave',
    bands: melodicBands(),
    rules: [
      {
        id: 'ronco', label: 'Grave inútil', band: 'sub', cmp: 'above', db: -14, severity: 'sugestao',
        title: 'Energia abaixo de 80 Hz na guitarra',
        fix: { kind: 'hpf', freq: 90 },
        why: 'A guitarra não precisa dessa região: ali ela só disputa espaço com o baixo e o bumbo e embola a mixagem.',
        action: 'Ative o HPF entre 80 e 100 Hz. Abaixo disso a guitarra só disputa espaço com o baixo e o bumbo.',
      },
      {
        id: 'embolada', label: 'Embolada', band: 'grave', cmp: 'above', db: 2, severity: 'sugestao',
        title: 'Guitarra embolada',
        fix: { kind: 'cut' },
        why: 'Amplificador perto do chão ou da parede e captadores graves reforçam 150–300 Hz, que mascara o baixo e o violão.',
        action: 'Corte 2 a 3 dB entre 150 e 300 Hz para abrir espaço para o baixo e o violão.',
      },
      {
        id: 'chiado', label: 'Chiado', band: 'agudo', cmp: 'above', db: -18, severity: 'sugestao',
        title: 'Chiado ou agudo áspero na guitarra',
        fix: { kind: 'lpf', freq: 8000 },
        why: 'Guitarra distorcida gera ruído e "fritura" acima de 6 kHz, com pouco conteúdo musical.',
        action: 'Use um filtro passa-baixas (LPF / high cut) entre 7 e 9 kHz ou corte 2 a 3 dB nessa região. Acima de ~6 kHz a guitarra distorcida tem pouco conteúdo musical.',
      },
    ],
  },

  baixo: {
    label: 'Baixo',
    group: 'instrumentos',
    feedback: false,
    ref: 'fundamental',
    bands: {
      subsonico: band('Subsônico', 20, 35),
      fundamental: band('Fundamental', 40, 250),
      definicao: band('Definição', 700, 3000),
    },
    rules: [
      {
        id: 'subsonico', label: 'Subsônico', band: 'subsonico', cmp: 'above', db: -6, severity: 'sugestao',
        title: 'Energia abaixo de 35 Hz no baixo',
        fix: { kind: 'hpf', freq: 30 },
        why: 'Abaixo de ~35 Hz quase nenhuma caixa de som reproduz. Essa energia só consome potência dos amplificadores e pode fazer os falantes "baterem".',
        action: 'Ative o HPF entre 30 e 35 Hz. Essa região gasta potência dos amplificadores e quase não é ouvida. Em baixo de 5 cordas (Si grave ≈ 31 Hz), use 25 a 28 Hz.',
      },
      {
        id: 'sem-definicao', label: 'Sem definição', band: 'definicao', cmp: 'below', db: -35, severity: 'sugestao',
        title: 'Baixo sem definição',
        fix: { kind: 'boost', freq: 1000 },
        why: 'Sem a região de 700 Hz a 3 kHz, o baixo some em caixas pequenas e nos retornos, e o músico tende a aumentar o volume.',
        action: 'Reforce 2 a 3 dB entre 800 Hz e 1,5 kHz. Isso ajuda o baixo a aparecer em caixas menores e nos retornos sem aumentar o volume.',
      },
    ],
  },

  teclado: {
    label: 'Teclado',
    group: 'instrumentos',
    feedback: false,
    ref: 'medioGrave',
    bands: melodicBands(),
    rules: [
      {
        id: 'graves-com-baixo', label: 'Grave disputando com o baixo', band: 'sub', cmp: 'above', db: 3, severity: 'sugestao',
        requiresType: 'baixo',
        title: 'Teclado com muito grave junto com o baixo',
        fix: { kind: 'hpf', freq: 100 },
        why: 'A mão esquerda do piano e os pads ocupam a mesma região do baixo. Os dois juntos embolam o grave da igreja.',
        action: 'Se a mão esquerda ou os pads disputam com o baixo, use HPF entre 80 e 120 Hz no teclado. Combine com o tecladista antes.',
      },
    ],
  },

  bumbo: {
    label: 'Bumbo',
    group: 'bateria',
    feedback: false,
    ref: 'peso',
    bands: {
      peso: band('Peso', 45, 100),
      papelao: band('Papelão', 250, 500),
      ataque: band('Ataque', 2000, 5000),
    },
    rules: [
      {
        id: 'papelao', label: 'Som de papelão', band: 'papelao', cmp: 'above', db: -8, severity: 'sugestao',
        title: 'Bumbo com som de papelão',
        fix: { kind: 'cut' },
        why: 'A região de 300 a 400 Hz dá o som "de caixa de papelão" e embola com o grave dos outros instrumentos.',
        action: 'Corte 3 a 6 dB entre 300 e 400 Hz, com filtro de largura média.',
      },
      {
        id: 'sem-ataque', label: 'Sem ataque', band: 'ataque', cmp: 'below', db: -38, severity: 'sugestao',
        title: 'Bumbo sem ataque',
        fix: { kind: 'boost', freq: 4000 },
        why: 'O ataque (a batida do pedal na pele) fica entre 2 e 5 kHz. Sem ele, o bumbo vira só um "tum" sem definição.',
        action: 'Reforce 2 a 4 dB entre 3 e 5 kHz para o bumbo aparecer na mixagem. Microfone mais perto do ponto de batida também aumenta o ataque.',
      },
    ],
  },

  caixa: {
    label: 'Caixa',
    group: 'bateria',
    feedback: false,
    ref: 'corpo',
    bands: {
      vazamento: band('Vazamento', 20, 80),
      corpo: band('Corpo', 150, 250),
      estalo: band('Estalo', 2000, 5000),
    },
    rules: [
      {
        id: 'vazamento-bumbo', label: 'Vazamento do bumbo', band: 'vazamento', cmp: 'above', db: -10, severity: 'sugestao',
        title: 'Vazamento de bumbo no microfone da caixa',
        fix: { kind: 'hpf', freq: 90 },
        why: 'O microfone da caixa capta o bumbo ao lado. Esse grave vazado embola e atrapalha o controle de volume dos dois.',
        action: 'Ative o HPF entre 80 e 100 Hz na caixa. O corpo da caixa fica acima disso.',
      },
      {
        id: 'sem-estalo', label: 'Sem estalo', band: 'estalo', cmp: 'below', db: -28, severity: 'sugestao',
        title: 'Caixa sem estalo',
        fix: { kind: 'boost', freq: 4000 },
        why: 'O estalo da esteira e da pele fica entre 2 e 5 kHz. Microfone muito de lado ou longe perde essa região.',
        action: 'Reforce 2 a 3 dB entre 3 e 5 kHz. Se o microfone estiver muito de lado, aponte-o para a pele, perto do aro.',
      },
    ],
  },

  chimbal: {
    label: 'Chimbal',
    group: 'bateria',
    feedback: false,
    ref: 'brilho',
    bands: {
      vazamento: band('Vazamento', 40, 300),
      brilho: band('Brilho', 3000, 12000),
    },
    rules: [
      {
        id: 'vazamento', label: 'Vazamento de bumbo e caixa', band: 'vazamento', cmp: 'above', db: -3, severity: 'sugestao',
        title: 'Vazamento de bumbo e caixa no chimbal',
        fix: { kind: 'hpf', freq: 300 },
        why: 'O microfone do chimbal capta bumbo e caixa. Abaixo de ~300 Hz, no chimbal, só há vazamento.',
        action: 'Ative o HPF entre 250 e 400 Hz no chimbal. O som útil do chimbal está acima de ~3 kHz.',
      },
    ],
  },

  instrumento: { label: 'Outro instrumento', group: 'instrumentos', feedback: false },
  playback: { label: 'Playback', group: 'mix', color: '#3cc4a6', feedback: false },
  retorno: { label: 'Retorno (aux)', group: 'mix', color: '#e07bd0', feedback: true, hum: true },
  outro: { label: 'Outro', group: 'outros', feedback: false },
};

// Completa cada perfil com id, cor do grupo e lista de bandas pronta.
for (const [id, p] of Object.entries(PROFILES)) {
  p.id = id;
  p.color ??= GROUPS.find((g) => g.id === p.group).color;
  p.rules ??= [];
  p.hum ??= false;
  p.bands ??= null;
  p.bandList = p.bands ? Object.entries(p.bands).map(([key, b]) => ({ key, ...b })) : [];
  p.ranges = p.bands ? Object.fromEntries(p.bandList.map((b) => [b.key, b.range])) : null;
}

export function getProfile(id) {
  return PROFILES[id] ?? PROFILES.outro;
}

/** "80–250 Hz", "4–12 kHz", "250 Hz–4 kHz" */
export function rangeText([f0, f1]) {
  const k = (f) => (f / 1000).toLocaleString('pt-BR');
  if (f1 < 1000) return `${f0}–${f1} Hz`;
  if (f0 >= 1000) return `${k(f0)}–${k(f1)} kHz`;
  return `${f0} Hz–${k(f1)} kHz`;
}

// Palavras do nome do canal que indicam o tipo (sem acentos, minúsculas).
const NAME_HINTS = {
  voz: ['voz', 'vozes', 'vocal', 'vocais', 'vox', 'pastor', 'pastora', 'pregador', 'pregadora', 'ministro', 'ministra', 'cantor', 'cantora', 'back', 'backing', 'coral', 'lider'],
  violao: ['violao', 'violoes', 'acustico', 'nylon'],
  guitarra: ['guitarra', 'gtr', 'guit', 'guitar'],
  baixo: ['baixo', 'contrabaixo', 'bass', 'bx'],
  teclado: ['teclado', 'teclas', 'piano', 'key', 'keys', 'synth', 'orgao'],
  bumbo: ['bumbo', 'bombo', 'kick', 'bd'],
  caixa: ['caixa', 'snare', 'sn', 'cx'],
  chimbal: ['chimbal', 'chimbau', 'ximbal', 'hihat', 'hat', 'hh'],
  playback: ['playback', 'pb', 'vs', 'track', 'tracks'],
  retorno: ['retorno', 'retornos', 'monitor', 'iem', 'ear', 'aux'],
};
const HINT_INDEX = new Map(Object.entries(NAME_HINTS).flatMap(([type, words]) => words.map((w) => [w, type])));

/**
 * Sugere o tipo a partir do nome digitado ("Violão Pedro" → violao,
 * "Kick" → bumbo). Devolve null se nenhuma palavra for reconhecida.
 */
export function suggestTypeFromName(name) {
  const tokens = String(name)
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // remove acentos
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const t of tokens) {
    const type = HINT_INDEX.get(t);
    if (type) return type;
  }
  return null;
}
