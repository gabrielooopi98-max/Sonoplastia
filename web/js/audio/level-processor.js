// AudioWorklet: este código roda na THREAD DE ÁUDIO do navegador, separada da
// interface. Ele recebe TODAS as amostras, em blocos de 128, sem perder
// nenhuma. Por isso as medições de pico e clipping são exatas.
//
// Regra de ouro do áudio em tempo real: process() precisa ser rápido e nunca
// pode esperar nada (rede, disco, interface). Aqui só fazemos contas simples
// e, a cada ~25 ms, mandamos um resumo para a thread principal.

class IsaLevelProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.clipThreshold = o.clipThreshold ?? 0.989;
    this.minConsecutive = o.minConsecutive ?? 3;
    // `sampleRate` é uma variável global dentro do AudioWorklet.
    this.reportFrames = Math.max(128, Math.round((sampleRate * (o.reportIntervalMs ?? 25)) / 1000));
    this.n = 0;
  }

  allocate(n) {
    this.n = n;
    this.peak = new Float32Array(n); // maior |amostra| no período
    this.sumSq = new Float64Array(n); // soma dos quadrados (para o RMS)
    this.clips = new Uint32Array(n); // eventos de clipping no período
    this.run = new Uint32Array(n); // amostras seguidas no topo (entre blocos)
    this.frames = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true; // ainda sem conexão
    if (input.length !== this.n) this.allocate(input.length);

    const thr = this.clipThreshold;
    const minC = this.minConsecutive;
    for (let c = 0; c < this.n; c++) {
      const data = input[c];
      let peak = this.peak[c];
      let sum = this.sumSq[c];
      let run = this.run[c];
      let clips = this.clips[c];
      for (let i = 0; i < data.length; i++) {
        const s = data[i];
        const a = s < 0 ? -s : s;
        if (a > peak) peak = a;
        sum += s * s;
        if (a >= thr) {
          run++;
          if (run === minC) clips++; // conta o evento uma vez só
        } else {
          run = 0;
        }
      }
      this.peak[c] = peak;
      this.sumSq[c] = sum;
      this.run[c] = run;
      this.clips[c] = clips;
    }

    this.frames += input[0].length;
    if (this.frames >= this.reportFrames) {
      // postMessage copia os arrays, então podemos zerá-los logo em seguida.
      // `currentTime` é o relógio do áudio (em segundos), usado como base de
      // tempo de todas as análises.
      this.port.postMessage({
        time: currentTime,
        frames: this.frames,
        peak: this.peak,
        sumSq: this.sumSq,
        clips: this.clips,
      });
      this.peak.fill(0);
      this.sumSq.fill(0);
      this.clips.fill(0);
      this.frames = 0;
    }
    return true; // continua vivo
  }
}

registerProcessor('isa-level-processor', IsaLevelProcessor);
