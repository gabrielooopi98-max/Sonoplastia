// Motor de áudio: abre a entrada escolhida e monta o "grafo" da Web Audio API.
//
//   Entrada (USB da mesa)
//        │  MediaStreamAudioSourceNode
//        ├──► AudioWorkletNode (level-processor.js) ──► pico, RMS, clipping
//        └──► ChannelSplitter ──► AnalyserNode por canal ──► espectro (FFT)
//
// Nada disso vai para os alto-falantes: o ISA só ESCUTA.

import { CONFIG } from '../config.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.analysers = [];
    this.scratch = null;
  }

  static unsupportedReason() {
    if (!window.isSecureContext) {
      return 'Abra o ISA pelo endereço http://127.0.0.1:5173 (use o iniciar.bat). Abrindo o arquivo direto, o navegador bloqueia o acesso ao áudio.';
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return 'Este navegador não tem os recursos de áudio necessários. Use o Google Chrome ou o Microsoft Edge atualizados.';
    }
    return null;
  }

  /** Pede permissão uma vez; sem ela o navegador esconde o nome dos dispositivos. */
  async requestPermission() {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    return this.listInputs();
  }

  async listInputs() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d) => ({ id: d.deviceId, label: d.label }));
  }

  get binHz() {
    return this.ctx ? this.ctx.sampleRate / CONFIG.fftSize : 0;
  }

  /**
   * @param {string|undefined} deviceId
   * @param {{onReport: Function, onEnded: Function}} handlers
   */
  async start(deviceId, { onReport, onEnded }) {
    await this.stop();

    const audio = {
      channelCount: { ideal: CONFIG.requestedChannels },
      sampleRate: { ideal: 48000 },
      // MUITO IMPORTANTE: o navegador vem configurado para chamadas de vídeo e
      // "melhora" a voz (cancela eco, reduz ruído, controla ganho sozinho).
      // Isso falsificaria todas as medições, então desligamos tudo.
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };

    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    const track = this.stream.getAudioTracks()[0];
    const settings = track.getSettings();

    // Usar a mesma taxa de amostragem do dispositivo evita reamostragem.
    try {
      this.ctx = new AudioContext({
        latencyHint: 'interactive',
        ...(settings.sampleRate ? { sampleRate: settings.sampleRate } : {}),
      });
    } catch {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
    }

    await this.ctx.audioWorklet.addModule(new URL('./level-processor.js', import.meta.url));

    const reported = Number.isFinite(settings.channelCount) ? settings.channelCount : null;
    const channels = Math.min(CONFIG.maxChannels, Math.max(1, reported ?? 2));

    this.source = this.ctx.createMediaStreamSource(this.stream);

    this.levelNode = new AudioWorkletNode(this.ctx, 'isa-level-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: channels,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete', // não misturar canais
      processorOptions: {
        clipThreshold: CONFIG.clip.thresholdLinear,
        minConsecutive: CONFIG.clip.minConsecutive,
        reportIntervalMs: CONFIG.reportIntervalMs,
      },
    });
    this.levelNode.port.onmessage = (e) => onReport(e.data);
    this.source.connect(this.levelNode);

    this.splitter = this.ctx.createChannelSplitter(channels);
    this.source.connect(this.splitter);
    this.analysers = [];
    for (let i = 0; i < channels; i++) {
      const a = this.ctx.createAnalyser();
      a.fftSize = CONFIG.fftSize;
      a.smoothingTimeConstant = 0; // espectro cru; suavizamos nós mesmos
      this.splitter.connect(a, i);
      this.analysers.push(a);
    }
    this.scratch = new Float32Array(CONFIG.fftSize / 2);

    this.onEnded = onEnded;
    track.addEventListener('ended', this.#handleEnded);

    if (this.ctx.state === 'suspended') await this.ctx.resume();

    return {
      label: track.label || 'Entrada de áudio',
      channels,
      reportedChannels: reported,
      sampleRate: this.ctx.sampleRate,
      baseLatencyMs: Math.round((this.ctx.baseLatency || 0) * 1000),
    };
  }

  #handleEnded = () => this.onEnded?.();

  /** Espectro em dB do canal. Sem `out`, usa um buffer interno compartilhado. */
  readSpectrum(ch, out = this.scratch) {
    this.analysers[ch].getFloatFrequencyData(out);
    return out;
  }

  async stop() {
    const ctx = this.ctx;
    this.ctx = null;
    if (this.levelNode) this.levelNode.port.onmessage = null;
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => {
      t.removeEventListener('ended', this.#handleEnded);
      t.stop();
    });
    this.stream = null;
    this.source = null;
    this.levelNode = null;
    this.splitter = null;
    this.analysers = [];
    if (ctx && ctx.state !== 'closed') await ctx.close();
  }
}
