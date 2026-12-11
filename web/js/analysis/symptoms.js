// Diagnóstico por sintoma: o operador parte do que está OUVINDO.
//
// Cada sintoma traz:
//   - hear:   como o problema soa;
//   - rules:  quais alertas do ISA medem esse problema (para mostrar, ao
//             vivo, se o ISA está vendo isso agora);
//   - first:  o que fazer imediatamente;
//   - causes: causas mais comuns, da mais provável para a menos;
//   - steps:  passo a passo na mesa (adaptado a Ajustes → Minha mesa);
//   - blind:  o que o ISA NÃO consegue ver sobre esse problema.
//
// É conhecimento de mixagem ao vivo, não medição: as medições aparecem no
// bloco "Agora no ISA" da tela.

import { byCap } from './explain.js';

const isTone = (...ids) => ids.map((id) => `timbre-${id}`);

export const SYMPTOMS = [
  {
    id: 'microfonia',
    title: 'Apito ou microfonia',
    hear: 'Um apito agudo ou um "uivo" grave que surge sozinho e vai crescendo.',
    rules: ['microfonia'],
    first: 'Abaixe o envio do canal para o retorno (ou o fader, se for no PA) até o apito parar. Corrija com calma depois.',
    causes: [
      'Microfone apontado para uma caixa de PA ou de retorno.',
      'Retorno alto demais para o tamanho do palco.',
      'Pessoa longe do microfone, o que obriga a subir muito o ganho ou o fader.',
      'Reforço de EQ (no canal ou na saída) justamente na frequência que apita.',
      'Violão com captação ressoando com o som do palco (microfonia grave).',
    ],
    steps: (c) => [
      'Descubra de onde vem: abaixe o envio para o retorno. Se parar, é o retorno. Se não, abaixe o fader principal: é o PA.',
      'Veja no ISA a frequência medida (linha vermelha no espectro e no alerta).',
      byCap(c.geq, 'No EQ gráfico da saída que apita, corte 3 a 6 dB na banda mais próxima dessa frequência.', 'No EQ do canal, corte 3 a 6 dB nessa frequência com Q estreito (8 ou mais).'),
      'Coloque o retorno atrás do microfone: a parte de trás da cápsula cardioide é a que menos capta.',
      'Peça para a pessoa chegar mais perto do microfone: dá para usar menos ganho.',
      'No ensaio, anote as frequências que mais apitam (Histórico → Resumo) e deixe cortes fixos nelas.',
    ],
    blind: 'O ISA só vê microfonia nos canais de voz, violão e retorno que chegam pela entrada de áudio. O cabo de rede não leva som.',
  },
  {
    id: 'distorcao',
    title: 'Som distorcido ou estourado',
    hear: 'Som áspero, "rachado", principalmente nos momentos mais fortes.',
    rules: ['clipping', 'headroom'],
    first: 'Reduza o GAIN do canal que distorce 3 a 6 dB.',
    causes: [
      'Ganho de entrada alto demais.',
      'Fonte de linha (teclado, playback, celular) entrando com volume máximo na saída do aparelho.',
      'Cantor muito perto do microfone num trecho forte.',
      'Distorção depois da mesa: saída master, amplificador ou caixa no limite (o ISA não vê).',
    ],
    steps: () => [
      'Encontre o canal: o ISA acende o LED de CLIP da faixa e mostra um alerta crítico.',
      'Reduza o GAIN até os picos ficarem entre −12 e −6 dBFS.',
      'Se o ganho está no mínimo: ligue o PAD, se houver, ou baixe o volume na fonte (teclado, computador, amplificador).',
      'Recupere o volume no fader.',
      'Se o ISA não mostra clipping mas o som distorce no PA, o problema está depois da mesa: confira o master e os amplificadores.',
    ],
    blind: 'O ISA mede só o som que chega à entrada de áudio dele, não a saída para o PA nem os amplificadores.',
  },
  {
    id: 'voz-embolada',
    title: 'Voz embolada ou abafada',
    hear: 'A voz soa "de dentro de uma caixa", pesada ou sem brilho.',
    rules: isTone('voz-graves', 'voz-abafada', 'voz-sem-presenca', 'voz-ronco'),
    first: 'Ligue o filtro passa-altas do canal em ~100 Hz.',
    causes: [
      'Microfone muito perto da boca (efeito de proximidade reforça o grave).',
      'Filtro passa-altas desligado.',
      'Falar fora do eixo do microfone, ou mão cobrindo o globo.',
      'EQ do canal com grave alto ou agudo baixo.',
      'Igreja com muita reverberação nos graves.',
    ],
    steps: (c) => [
      byCap(c.hpf, 'Ative o HPF do canal em ~100 Hz.', 'Corte o grave com a banda mais grave do EQ em prateleira (shelf) abaixo de 100 Hz.'),
      'Use a correção que o ISA mostra no alerta: ela traz a frequência onde o excesso foi medido.',
      'Oriente a pessoa: um palmo de distância, falando de frente para o microfone, sem cobrir o globo.',
      byCap(c.peq, 'Se ainda faltar clareza, reforce 2 dB em ~3 kHz com Q 1.', 'Se ainda faltar clareza, reforce 2 dB na banda de médio-agudo.'),
    ],
    blind: 'O ISA compara o timbre com o de uma voz típica; uma voz naturalmente grave pode gerar o alerta sem ser problema. Confirme no ouvido.',
  },
  {
    id: 'voz-some',
    title: 'Não dá para entender a voz',
    hear: 'A voz some quando a banda ou o playback entram; as palavras ficam confusas.',
    rules: [...isTone('voz-sem-presenca'), 'nivel-baixo', 'playback-alto'],
    first: 'Antes de subir a voz, abaixe 2 a 3 dB a banda ou o playback.',
    causes: [
      'Banda ou playback alto demais em relação à voz.',
      'Instrumentos (teclado, guitarra, violão) ocupando a mesma região da voz, 1 a 4 kHz.',
      'Voz sem presença (pouco médio-agudo).',
      'Pessoa longe do microfone.',
    ],
    steps: (c) => [
      'Abaixe a banda antes de subir a voz: subir a voz aumenta o risco de microfonia.',
      byCap(c.peq, 'Abra espaço: corte 2 a 3 dB em ~2,5 kHz (Q 1) nos teclados e guitarras.', 'Abra espaço: corte 2 a 3 dB na banda de médio-agudo dos teclados e guitarras.'),
      byCap(c.hpf, 'Use HPF em tudo que não precisa de grave (voz, violão, guitarra, chimbal).', 'Corte o grave (shelf) de tudo que não precisa dele (voz, violão, guitarra, chimbal).'),
      'Se o ISA apontar "sem presença", siga a correção do alerta.',
      'Para comparar playback × voz, marque a captura como pós-fader em Ajustes.',
    ],
    blind: 'O ISA não ouve a sala: a inteligibilidade final depende também das caixas e da acústica.',
  },
  {
    id: 'estridente',
    title: 'Voz estridente ou "S" forte',
    hear: 'A voz cansa o ouvido, "grita", ou os "S" e "X" chiam.',
    rules: isTone('voz-estridente', 'voz-sibilancia'),
    first: 'Corte 2 a 3 dB na frequência que o ISA indicar no alerta.',
    causes: [
      'EQ do canal ou do PA com reforço de médio-agudo ou agudo.',
      'Microfone muito brilhante para aquela voz.',
      'Cantor gritando perto da cápsula.',
    ],
    steps: (c) => [
      'Use a correção do alerta: frequência e Q medidos no canal.',
      'Para "S" forte, use um de-esser, se a mesa tiver, ou incline o microfone um pouco para fora do eixo da boca.',
      byCap(c.geq, 'Confira o EQ gráfico do PA: reforços entre 2 e 8 kHz deixam todas as vozes estridentes.', 'Confira se não há reforço de agudo no master.'),
    ],
    blind: 'Cansaço auditivo também depende do volume geral: muito alto, tudo soa estridente.',
  },
  {
    id: 'zumbido',
    title: 'Zumbido ou ronco constante',
    hear: 'Um "hummm" grave contínuo, mesmo quando ninguém toca ou fala.',
    rules: ['zumbido', ...isTone('voz-ronco', 'violao-ronco', 'guitarra-ronco')],
    first: 'Abaixe um fader por vez até achar o canal de onde vem o zumbido.',
    causes: [
      'Laço de terra: instrumento e mesa ligados em tomadas de circuitos diferentes.',
      'Cabo com malha rompida ou conector com mau contato.',
      'Cabo de áudio passando junto de cabo de força ou de dimmer de luz.',
      'Fonte de pedal ou de teclado com defeito.',
    ],
    steps: (c) => [
      'Troque o cabo do canal.',
      'Em instrumentos, use uma DI com chave GROUND LIFT.',
      'Ligue o instrumento na mesma régua da mesa.',
      'Separe os cabos de áudio dos cabos de energia.',
      'Nunca tire o pino terra da tomada: é risco de choque.',
      byCap(c.peq, 'Paliativo: cortes estreitos em 60, 120 e 180 Hz no EQ do canal.', 'Paliativo: HPF acima de 80 Hz (tira os 60 Hz, mas não os múltiplos).'),
    ],
    blind: 'O ISA procura zumbido em voz, violão, guitarra e retorno. Em baixo, bumbo e teclado ele não procura: essas fontes têm notas legítimas perto de 60 Hz.',
  },
  {
    id: 'chiado',
    title: 'Chiado ou ruído de fundo',
    hear: 'Um "shhh" constante, mais claro nas pausas.',
    rules: ['nivel-baixo', ...isTone('guitarra-chiado')],
    first: 'Feche (mute) os canais sem uso: cada canal aberto soma o seu ruído.',
    causes: [
      'Ganho baixo e fader alto no mesmo canal.',
      'Canais abertos sem nada tocando.',
      'Guitarra com distorção e pedais ruidosos.',
      'Cabo ou microfone com defeito.',
    ],
    steps: () => [
      'Mute todos os canais sem uso.',
      'Nos canais com alerta de sinal fraco, suba o ganho e baixe o fader.',
      'Na guitarra, siga a correção do alerta (passa-baixas).',
      'Se o ruído vier de um canal só, troque o cabo e teste outra entrada.',
    ],
    blind: 'Chiado vindo depois da mesa (amplificadores, caixas) não aparece no ISA.',
  },
  {
    id: 'grave-embolado',
    title: 'Grave embolado na igreja',
    hear: 'Som pesado, "boomy", sem definição; o baixo e o bumbo não se separam.',
    rules: [
      ...isTone('violao-embolado', 'guitarra-embolada', 'teclado-graves-com-baixo', 'baixo-subsonico', 'voz-graves', 'voz-ronco', 'bumbo-papelao', 'violao-ronco', 'guitarra-ronco'),
    ],
    first: 'Ligue o filtro passa-altas em todos os canais que não são baixo nem bumbo.',
    causes: [
      'Filtro passa-altas desligado em vozes, violões, guitarras e teclado.',
      'Teclado com mão esquerda pesada junto com o baixo.',
      'Violão com captação piezo embolando em 150–250 Hz.',
      'Igreja com muita reverberação nos graves.',
    ],
    steps: (c) => [
      byCap(c.hpf, 'HPF: voz ~100 Hz, violão ~80 Hz, guitarra ~90 Hz, teclado 80–120 Hz (combine com o tecladista), chimbal ~300 Hz.', 'Sem HPF: corte o grave desses canais com a banda mais grave do EQ em prateleira (shelf).'),
      'Siga as correções dos alertas de timbre: o ISA indica a frequência onde cada canal está sobrando.',
      'Abaixe o baixo antes de mexer no EQ do PA.',
      byCap(c.geq, 'Se a sala ressoa, corte 2 a 3 dB no EQ gráfico do PA entre 100 e 250 Hz, na banda que mais embola.', 'Se a sala ressoa, corte 2 a 3 dB de grave no master.'),
    ],
    blind: 'O ISA mede cada canal, não a soma na sala. Ressonância da igreja só se ouve no salão.',
  },
  {
    id: 'bateria',
    title: 'Bateria embolada ou vazando',
    hear: 'O bumbo soa "de papelão" ou sem ataque; caixa e chimbal trazem bumbo junto.',
    rules: isTone('bumbo-papelao', 'bumbo-sem-ataque', 'caixa-vazamento-bumbo', 'caixa-sem-estalo', 'chimbal-vazamento'),
    first: 'HPF na caixa (~90 Hz) e no chimbal (~300 Hz).',
    causes: [
      'Microfones da bateria captando as peças vizinhas.',
      'Bumbo sem a região de ataque (2–5 kHz) e com sobra de 300–400 Hz.',
      'Microfones mal apontados.',
    ],
    steps: (c) => [
      byCap(c.hpf, 'HPF: caixa ~90 Hz, chimbal ~300 Hz.', 'Corte o grave (shelf) da caixa abaixo de ~90 Hz e do chimbal abaixo de ~300 Hz.'),
      'No bumbo, siga a correção do alerta (corte em ~350 Hz e/ou reforço em ~4 kHz).',
      'Aponte cada microfone para a sua peça e para longe das outras.',
      'Se a mesa tiver gate, use no bumbo e nos tons para cortar o vazamento entre batidas.',
    ],
    blind: 'O ISA só analisa as peças que chegam pela entrada de áudio e foram marcadas com o tipo certo.',
  },
  {
    id: 'retorno',
    title: 'Músico não se ouve no retorno',
    hear: 'O músico ou cantor pede mais retorno, ou o retorno apita.',
    rules: ['microfonia'],
    first: 'Pergunte o que a pessoa precisa ouvir e mande só isso para o retorno dela.',
    causes: [
      'Retorno com "um pouco de tudo": a pessoa não distingue o que precisa.',
      'Envio pós-fader: o retorno muda quando você mexe no PA.',
      'Caixa de retorno mal apontada (para o peito, não para o ouvido).',
      'Palco alto: o som do PA e dos amplificadores encobre o retorno.',
    ],
    steps: (c) => [
      'Use envios PRÉ-fader para os retornos: mexer no PA não muda o retorno.',
      'Menos é mais: mande para cada retorno só o que a pessoa precisa.',
      'Aponte a caixa para a altura do ouvido.',
      byCap(c.geq, 'Use o EQ gráfico da saída do retorno para cortar as frequências que apitam.', 'Corte as frequências que apitam no EQ dos canais enviados ao retorno.'),
      'Para o ISA medir o retorno, ligue a saída do retorno numa entrada de áudio do computador e marque esse canal como "Retorno".',
    ],
    blind: 'O ISA só vê o retorno se a saída dele chegar a uma entrada de áudio do computador.',
  },
  {
    id: 'playback',
    title: 'Playback alto ou baixo demais',
    hear: 'O playback cobre as vozes, ou some atrás da banda.',
    rules: ['playback-alto', 'clipping'],
    first: 'Ajuste o fader do playback 3 dB e ouça do meio da igreja.',
    causes: [
      'Nível de saída do computador ou aparelho diferente a cada música.',
      'Canal do playback com ganho alto (pode até distorcer).',
    ],
    steps: () => [
      'Deixe o volume de saída do aparelho do playback fixo, perto do máximo sem distorcer, e ajuste só na mesa.',
      'Ajuste o ganho do canal do playback com a música mais forte do repertório.',
      'Para o ISA comparar playback × voz, marque a captura como pós-fader em Ajustes e o tipo do canal como "Playback".',
    ],
    blind: 'O ISA compara nível (RMS), não a sensação de volume na sala.',
  },
  {
    id: 'cortes',
    title: 'Estalos, cortes ou som picotando',
    hear: 'O som falha, estala ou corta por instantes.',
    rules: [],
    first: 'Mexa de leve nos cabos e conectores do canal: se estalar, achou.',
    causes: [
      'Cabo ou conector com mau contato.',
      'Bateria fraca no microfone sem fio.',
      'Receptor do sem fio longe ou sem visão do microfone.',
      'Computador do playback sobrecarregado.',
    ],
    steps: () => [
      'Troque o cabo suspeito.',
      'Troque as pilhas do microfone sem fio antes de cada culto.',
      'Deixe as antenas do receptor do sem fio à vista do palco, longe de paredes e metal.',
      'No computador do playback, feche outros programas e desative a economia de energia.',
    ],
    blind: 'O ISA não detecta cortes e estalos: ele mede níveis e espectro, não falhas de conexão.',
  },
];
