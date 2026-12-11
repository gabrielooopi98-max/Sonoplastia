// Todos os números que controlam o ISA ficam aqui, em um só lugar.
//
// Por que centralizar? Para você conseguir ajustar o comportamento do sistema
// sem caçar "números mágicos" espalhados pelo código, e para a tela de Ajustes
// conseguir mostrar ao operador exatamente quais critérios estão em uso.
//
// Valores marcados com HEURÍSTICA são pontos de partida razoáveis, não
// verdades absolutas. Eles serão calibrados com gravações reais da igreja
// (Etapa 8 do plano).

export const CONFIG = {
  // Pedimos 32 canais ao navegador; ele pode entregar menos (normalmente 2).
  requestedChannels: 32,
  maxChannels: 32, // limite do ChannelSplitterNode da Web Audio API

  // FFT de 8192 pontos a 48 kHz = resolução de ~5,9 Hz por faixa (bin).
  // Resolução fina é importante para separar um tom de microfonia de
  // harmônicos vizinhos.
  fftSize: 8192,

  reportIntervalMs: 25, // o processador de áudio manda medições ~40x por segundo
  analysisIntervalMs: 100, // as regras são avaliadas 10x por segundo

  meter: {
    minDb: -60,
    maxDb: 0,
    fallDbPerSec: 24, // velocidade de queda da barra (balística do medidor)
    peakHoldMs: 1500, // quanto tempo a marca de pico fica parada
    rmsTauSec: 0.3, // janela do RMS (~300 ms)
    ticks: [0, -6, -12, -18, -24, -36, -48, -60],
  },

  // RMS acima disto = "há sinal no canal". Abaixo, o ISA não analisa timbre
  // nem microfonia (não faz sentido analisar silêncio).
  signal: { presenceDb: -60 },

  clip: {
    thresholdLinear: 0.989, // = -0,1 dBFS
    minConsecutive: 3, // amostras seguidas no topo = sinal "achatado"
    windowSec: 3,
  },

  headroom: { peakDb: -3, minCount: 5, windowSec: 10 },

  lowLevel: { maxPeakDb: -30, minPresenceRatio: 0.5, windowSec: 10 },

  // Timbre: as regiões do espectro e os limiares de cada tipo de fonte
  // (voz, violão, bumbo...) ficam em analysis/profiles.js.
  bands: {
    tauSec: 3, // média de longo prazo do timbre
    minSignalSec: 3, // só opina sobre timbre depois de 3 s de sinal
    onDelayMs: 2000, // a condição precisa durar 2 s para virar alerta
    offDelayMs: 5000,
  },

  feedback: {
    fMin: 100,
    fMax: 12000,
    minLevelDb: -75, // dB do analisador (escala relativa, não dBFS)
    minProminenceDb: 15, // quanto o pico se destaca da vizinhança
    neighborhoodOct: 1 / 3, // largura da vizinhança: 1/3 de oitava
    excludeBins: 3, // ignora o próprio pico ao medir a vizinhança
    maxPeaks: 3,
    harmonicMarginDb: 20,
    minDurationSec: 1.0, // precisa ficar parado pelo menos 1 s
    growthDb: 3, // cresceu 3 dB ou mais = alerta crítico
    maxBinDrift: 1,
    maxMissedFrames: 1,
  },

  // Zumbido da rede elétrica (60 Hz no Brasil) e múltiplos. Ver dsp/hum.js.
  hum: {
    mainsHz: 60,
    harmonics: 4, // 60, 120, 180, 240 Hz
    minProminenceDb: 10, // pico acima da vizinhança (1/3 de oitava)
    neighborhoodOct: 1 / 3,
    excludeBins: 2,
    windowSec: 5,
    minRatio: 0.8, // presente em 80% das análises da janela
    minRmsDb: -90, // analisa mesmo em canal "quieto": zumbido aparece nas pausas
  },

  balance: { playbackOverVocalDb: 6, rmsSlowTauSec: 3 },

  historyMaxItems: 500,
};
