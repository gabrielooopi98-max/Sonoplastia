// Ponto de entrada: conecta motor de áudio, análise e interface.
//
// Fluxo dos dados:
//   AudioWorklet (~40x/s) ─► handleReport() ─► níveis de cada canal
//                                  └─ a cada 100 ms ─► runAnalysis() ─► regras ─► alertas
//   requestAnimationFrame (~60x/s) ─► desenha medidores e espectro
//
// A análise é disparada pelo RELÓGIO DO ÁUDIO, não por timers. Assim ela
// continua funcionando mesmo se a aba ficar em segundo plano (o navegador
// pausa o desenho, mas não o áudio).

import { CONFIG } from './config.js';
import { AudioEngine } from './audio/engine.js';
import { createChannelState, applyLevelReport, analyzeChannel, relativeBands } from './analysis/channel-state.js';
import { CHANNEL_RULES, GLOBAL_RULES, evaluateToneRule, TONE_TIMING } from './analysis/rules.js';
import { getProfile, suggestTypeFromName } from './analysis/profiles.js';
import { AlertManager } from './analysis/alerts.js';
import { StripsView } from './ui/strips.js';
import { SpectrumView } from './ui/spectrum.js';
import { AssistantView } from './ui/assistant.js';
import { HistoryView } from './ui/history.js';
import { SettingsView } from './ui/settings.js';
import { DiagnoseView } from './ui/diagnose.js';
import { fixMarkers } from './analysis/fixes.js';
import { SEVERITY, fmtClock, escapeHtml } from './ui/dom.js';
import { typeColor, chNum } from './ui/channel-types.js';
import { fmtSignedDb } from './dsp/units.js';
import { load, save } from './storage.js';
import { MixerSnapshot, CERTAINTY } from './mixer/snapshot.js';
import { OperatorSource, pull } from './mixer/sources.js';
import { Axios32Connection, PHASE, parseAddress, localNetworkPermission } from './mixer/axios32/connection.js';
import { Axios32Source, VERIFY_GROUPS } from './mixer/axios32/source.js';
import { MesaView, LED_BY_PHASE } from './ui/mesa.js';
import { reviewMixer } from './analysis/mixer-review.js';
import { withMixerContext } from './analysis/mixer-context.js';

const $ = (sel) => document.querySelector(sel);

const app = {
  engine: new AudioEngine(),
  running: false,
  hasDevices: false,
  info: null,
  states: [],
  configs: load('isa.channels', []),
  settings: { tapPoint: 'pre', wakeLock: true, ...load('isa.settings', {}) },
  selected: 0,
  lastAnalysisT: null,
  wakeLock: null,
  displayBuf: new Float32Array(CONFIG.fftSize / 2),
  // Retratos (js/mixer/snapshot.js). mixer: o que o operador digitou sobre os
  // canais de áudio do ISA. mesa: o que foi LIDO da Axios 32 pela rede (canais
  // 1 a 32 da mesa). No Console: __isa.mesa.toJSON().
  mixer: new MixerSnapshot(),
  mesa: new MixerSnapshot(),
  mesaConn: new Axios32Connection(), // só leitura: ver js/mixer/axios32/
  mesaPrefs: { address: '', auto: false, checks: {}, checkedAt: null, ...load('isa.mesa', {}) },
};
// Exposto para você inspecionar no DevTools (F12 → Console → digite __isa).
window.__isa = app;

const operatorSource = new OperatorSource(() => app.configs, () => app.settings);
// O retrato é opcional: um dado inesperado nele nunca pode impedir o ISA de funcionar.
const syncMixer = () => {
  try {
    pull(app.mixer, operatorSource);
  } catch (err) {
    console.warn('Retrato da mesa não atualizado:', err.message);
  }
};
syncMixer();

// Leitura da mesa pela rede: o que confere entra como "confirmado", o que ainda
// não foi conferido como "hipotese" (ver js/mixer/axios32/source.js).
const mesaSources = [CERTAINTY.CONFIRMED, CERTAINTY.HYPOTHESIS].map((c) => new Axios32Source(app.mesaConn, () => app.mesaPrefs.checks, c));
const syncMesa = () => {
  try {
    for (const src of mesaSources) pull(app.mesa, src);
  } catch (err) {
    console.warn('Leitura da mesa não entrou no retrato:', err.message);
  }
};

const channelName = (i) => (i === null || i === undefined ? 'Geral' : app.configs[i]?.name ?? `Canal ${i + 1}`);

// ---------- componentes ----------
const history = new HistoryView($('#view-history'));
const alerts = new AlertManager({
  onRaise: (a) => {
    history.addAlert(a, channelName(a.channel));
    refreshAlertsUI();
  },
  onClear: (a) => {
    history.closeAlert(a);
    refreshAlertsUI();
  },
});
const strips = new StripsView($('#strips'), {
  onSelect: selectChannel,
  onConfigChange: (i, patch) => {
    // Nome digitado que indica o tipo ("Bumbo", "Violão Pedro", "Kick")
    // escolhe o tipo sozinho, mas só se o operador ainda não escolheu um.
    if (patch.name && app.configs[i].type === 'outro') {
      const suggested = suggestTypeFromName(patch.name);
      if (suggested) patch.type = suggested;
    }
    Object.assign(app.configs[i], patch);
    save('isa.channels', app.configs);
    syncMixer();
    if (patch.type) strips.setType(i, patch.type); // cor e seletor da faixa
    if (i === app.selected) renderSpectrumChip();
    refreshAlertsUI();
  },
  onClipReset: (i) => {
    if (app.states[i]) app.states[i].clipLatched = false;
  },
});
const spectrum = new SpectrumView($('#spectrum'));
const assistant = new AssistantView($('#assistant-body'), {
  onSelect: selectChannel,
});
const diagnose = new DiagnoseView($('#view-diagnose'), { onSelectChannel: selectChannel });
new SettingsView($('#view-settings'), app.settings, {
  onChange: (s) => {
    save('isa.settings', s);
    syncMixer();
    applyWakeLock();
    refreshAlertsUI(); // o passo a passo depende de "Minha mesa"
  },
  onResetChannels: () => {
    app.configs = [];
    ensureConfigs(app.info?.channels ?? 0);
    save('isa.channels', app.configs);
    syncMixer();
    if (app.running) {
      strips.build(app.configs.slice(0, app.info.channels), app.selected);
      renderSpectrumChip();
    }
  },
});

// ---------- mesa pela rede (só leitura) ----------
const mesaView = new MesaView($('#view-mesa'), {
  conn: app.mesaConn,
  prefs: app.mesaPrefs,
  onPrefs: (p) => {
    save('isa.mesa', p);
    syncMesa();
    refreshAlertsUI();
  },
  onConnect: (text) => app.mesaConn.connect(text),
  onDisconnect: () => app.mesaConn.disconnect(),
  getLinks: () => {
    const n = Math.max(app.info?.channels ?? 0, app.configs.length);
    return Array.from({ length: n }, (_, i) => ({
      index: i,
      name: app.configs[i]?.name ?? `Canal ${i + 1}`,
      mesa: Number.isInteger(app.configs[i]?.mesa) ? app.configs[i].mesa : null,
    }));
  },
  onLink: linkChannel,
  getReview: () => reviewMixer(app.mesa),
});

/** Liga a entrada de áudio i do ISA ao canal ch da mesa (null = desliga). */
function linkChannel(i, ch) {
  ensureConfigs(i + 1);
  const cfg = app.configs[i];
  cfg.mesa = ch;
  // Nome ainda padrão: usa o nome do canal na mesa (e o tipo sai dele, se for reconhecido).
  const mixerName = ch === null ? '' : app.mesaConn.names[ch];
  if (mixerName && cfg.name === `Canal ${i + 1}`) {
    cfg.name = mixerName;
    if (cfg.type === 'outro') cfg.type = suggestTypeFromName(mixerName) ?? 'outro';
    strips.setName(i, cfg.name);
    strips.setType(i, cfg.type);
  }
  save('isa.channels', app.configs);
  syncMixer();
  renderSpectrumChip();
  refreshAlertsUI();
  mesaView.update();
}

let mesaPhase = app.mesaConn.status.phase;
let mesaLine = ''; // a linha da mesa como está desenhada no painel do assistente
app.mesaConn.subscribe((kind) => {
  syncMesa();
  if (kind === 'status') {
    const s = app.mesaConn.status;
    if (s.phase !== mesaPhase) {
      if (s.phase === PHASE.READY) {
        const id = app.mesaConn.identity;
        history.addEvent(`Mesa conectada pela rede (só leitura): ${id?.label ?? ''}${id?.name ? ` · ${id.name}` : ''}`);
        if (!app.mesaPrefs.connectedOnce) {
          // Primeira conexão: da próxima vez o ISA conecta sozinho (dá para desmarcar na tela Mesa).
          app.mesaPrefs.connectedOnce = true;
          app.mesaPrefs.auto = true;
          save('isa.mesa', app.mesaPrefs);
          mesaView.syncPrefs();
          toast('Mesa conectada. Na tela Mesa, confira a leitura uma vez com o AX Control.');
        }
      } else if (mesaPhase === PHASE.READY) {
        history.addEvent(`Mesa: ${s.title}. ${s.detail}`.trim());
      }
      mesaPhase = s.phase;
    }
    updateMesaDot();
    updateEmptyState();
    refreshAlertsUI();
  } else if ((mesaSummary()?.text ?? '') !== mesaLine) {
    refreshAlertsUI(); // ex.: o número de sugestões da revisão mudou (sem análise rodando ninguém mais atualiza)
  }
  if (kind === 'status' || !$('#view-mesa').hidden) mesaView.update();
});

function updateMesaDot() {
  const s = app.mesaConn.status;
  const dot = $('#mesa-dot');
  dot.className = `rail-dot ${LED_BY_PHASE[s.phase] ?? 'off'}`;
  dot.parentElement.title = `Mesa: ${s.title}`;
}

/** Linha da mesa no painel do assistente (null se a mesa nunca foi configurada). */
function mesaSummary() {
  const s = app.mesaConn.status;
  if (s.phase === PHASE.IDLE && !app.mesaPrefs.address) return null;
  if (s.phase === PHASE.READY) {
    const checks = app.mesaPrefs.checks ?? {};
    const pending = VERIFY_GROUPS.some((g) => (checks[g.id] ?? 'pendente') === 'pendente');
    const n = reviewMixer(app.mesa).length;
    return { led: 'live', text: `Mesa conectada${pending ? ' · leitura a conferir' : ''}${n ? ` · ${n} ${n === 1 ? 'sugestão' : 'sugestões'} na revisão` : ''}` };
  }
  if (s.phase === PHASE.IDLE) return { led: 'off', text: 'Mesa desconectada: conecte pelo cabo de rede' };
  return { led: LED_BY_PHASE[s.phase], text: `Mesa: ${s.title}` };
}

/** Anotação de um canal ligado à mesa ganha os ajustes atuais dele (analysis/mixer-context.js). */
function mesaContext(finding, meta) {
  if (!finding) return finding;
  // `note` sempre explícito: o alerta é atualizado com Object.assign, e uma nota
  // da mesa de antes (mesa desconectada, valor que deixou de conferir) não pode ficar presa nele.
  const base = 'note' in finding ? finding : { ...finding, note: null };
  if (meta.channel === null || !app.mesaConn.ready) return base;
  const ch = app.configs[meta.channel]?.mesa;
  if (!Number.isInteger(ch)) return base;
  try {
    return withMixerContext(base, app.mesa, ch, meta.ruleId);
  } catch (err) {
    console.warn('Contexto da mesa não aplicado:', err.message);
    return base;
  }
}

// ---------- navegação ----------
for (const btn of document.querySelectorAll('.rail-item')) {
  btn.addEventListener('click', () => showView(btn.dataset.view));
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-goto]');
  if (!link) return;
  e.preventDefault();
  showView(link.dataset.goto);
});
function showView(name) {
  for (const btn of document.querySelectorAll('.rail-item')) btn.classList.toggle('active', btn.dataset.view === name);
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  if (document.body.dataset.view !== name) window.scrollTo(0, 0); // celular: cada tela começa do topo
  document.body.dataset.view = name; // no celular, o CSS só mostra o assistente no Monitor
  if (name === 'mesa') mesaView.update();
}

// ---------- status e botões ----------
function setStatus(kind, title, detail = '') {
  $('#status-dot').className = `led ${kind}`;
  $('#status-title').textContent = title;
  $('#status-detail').textContent = detail;
}

function showSourceMeta(info) {
  $('#source-meta').hidden = !info;
  if (!info) return;
  $('#meta-ch').textContent = String(info.channels);
  $('#meta-sr').textContent = `${(info.sampleRate / 1000).toLocaleString('pt-BR')} kHz`;
  $('#meta-lat').textContent = info.baseLatencyMs ? `${info.baseLatencyMs} ms` : '—';
}

function updateButtons() {
  $('#btn-start').hidden = app.running;
  $('#btn-stop').hidden = !app.running;
  $('#btn-start').disabled = !app.hasDevices;
  $('#device-select').disabled = app.running || !app.hasDevices;
  updateEmptyState();
}

/**
 * Tela inicial: marca o que já está feito, só com o estado real.
 * Mesa = leitura pronta pelo cabo de rede; áudio = o navegador liberou o acesso e listou entradas com nome.
 */
function updateEmptyState() {
  const el = $('#empty-state');
  const mesaOn = app.mesaConn.status.phase === PHASE.READY;
  el.dataset.mesa = mesaOn ? 'on' : 'off';
  el.dataset.audio = app.hasDevices ? 'on' : 'off';
  el.dataset.stage = !mesaOn ? 'rede' : !app.hasDevices ? 'access' : 'start';
}

// ---------- dispositivos ----------
async function refreshDevices() {
  const list = await app.engine.listInputs();
  const named = list.filter((d) => d.label);
  const sel = $('#device-select');
  app.hasDevices = named.length > 0;
  if (!named.length) {
    sel.innerHTML = '<option value="">Permita o acesso primeiro</option>';
    $('#btn-permission').hidden = false;
    updateButtons();
    return;
  }
  const last = load('isa.lastDevice', '');
  sel.replaceChildren(
    ...named.map((d) => {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.label;
      return o;
    }),
  );
  if (named.some((d) => d.id === last)) sel.value = last;
  $('#btn-permission').hidden = true;
  updateButtons();
}

$('#btn-permission').addEventListener('click', async () => {
  try {
    await app.engine.requestPermission();
    await refreshDevices();
    if (!app.running) setStatus('off', 'Pronto', 'Escolha a entrada de áudio e clique em Iniciar análise.');
  } catch (err) {
    setStatus('error', 'Sem acesso ao áudio', describeError(err));
  }
});
$('#device-select').addEventListener('change', (e) => save('isa.lastDevice', e.target.value));
$('#btn-start').addEventListener('click', start);
$('#btn-stop').addEventListener('click', () => stop('Análise parada pelo operador.'));
// Contador de alertas leva às recomendações (no celular elas ficam abaixo do espectro).
$('#alert-counter').addEventListener('click', () => {
  showView('monitor');
  $('.assistant').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (!app.running) refreshDevices().catch(() => {});
});

function describeError(err) {
  switch (err?.name) {
    case 'NotAllowedError':
      return 'O acesso ao áudio foi negado. Clique no ícone de cadeado ao lado do endereço e permita o microfone.';
    case 'NotFoundError':
      return 'Nenhuma entrada de áudio encontrada. Verifique o cabo do som (USB, interface de áudio ou microfone). O cabo de rede não leva som.';
    case 'NotReadableError':
      return 'O dispositivo está em uso por outro programa ou não respondeu. Feche outros apps de áudio e tente de novo.';
    case 'OverconstrainedError':
      return 'O dispositivo não aceitou as configurações pedidas.';
    default:
      return err?.message || String(err);
  }
}

function ensureConfigs(n) {
  for (let i = 0; i < n; i++) {
    if (!app.configs[i]) app.configs[i] = { name: `Canal ${i + 1}`, type: 'outro' };
  }
}

// ---------- iniciar / parar ----------
async function start() {
  const deviceId = $('#device-select').value || undefined;
  setStatus('connecting', 'Conectando', 'Abrindo a entrada de áudio…');
  $('#btn-start').disabled = true;
  try {
    const info = await app.engine.start(deviceId, {
      onReport: handleReport,
      onEnded: () => stop('A fonte de áudio foi desconectada (cabo ou driver da entrada de áudio).', true),
    });
    app.info = info;
    ensureConfigs(info.channels);
    save('isa.channels', app.configs);
    syncMixer();
    app.states = Array.from({ length: info.channels }, (_, i) => createChannelState(i));
    app.selected = Math.min(app.selected, info.channels - 1);
    app.lastAnalysisT = null;
    app.running = true;

    strips.build(app.configs.slice(0, info.channels), app.selected);
    renderSpectrumChip();
    $('#empty-state').hidden = true;
    $('#monitor-grid').hidden = false;
    // Poucos canais: faixas ao lado do espectro (o espectro ganha a área livre).
    $('#monitor-grid').classList.toggle('few', info.channels <= 8);

    const limited = info.channels < CONFIG.requestedChannels;
    $('#channels-info').innerHTML = limited
      ? `${info.channels} de ${CONFIG.requestedChannels} canais <a href="#" data-goto="guide" title="O navegador costuma entregar só 2 canais de uma entrada de áudio. Os ajustes dos 32 canais vêm pela rede, na tela Mesa.">por quê?</a>`
      : `${info.channels} canais`;
    setStatus('live', 'Análise ativa', info.label);
    showSourceMeta(info);
    showView('monitor'); // o botão fica na barra de cima: leva aos medidores de qualquer tela
    history.addEvent(`Análise iniciada: ${info.label}, ${info.channels} canal(is), ${info.sampleRate} Hz`);
    applyWakeLock();
  } catch (err) {
    await app.engine.stop();
    setStatus('error', 'Entrada não disponível', describeError(err));
  }
  updateButtons();
  refreshAlertsUI();
}

async function stop(reason, unexpected = false) {
  if (!app.running) return;
  app.running = false;
  alerts.clearAll();
  await app.engine.stop();
  history.addEvent(reason);
  releaseWakeLock();
  // Medidores parados enganariam o operador: escondemos tudo.
  $('#monitor-grid').hidden = true;
  $('#empty-state').hidden = false;
  showSourceMeta(null);
  if (unexpected) setStatus('error', 'Fonte desconectada', reason);
  else setStatus('off', 'Análise parada', 'Clique em Iniciar análise para continuar.');
  await refreshDevices().catch(() => {});
  updateButtons();
  refreshAlertsUI();
}

// ---------- dados do áudio ----------
function handleReport(r) {
  if (!app.running) return;
  const dt = r.frames / app.info.sampleRate;
  const n = Math.min(app.states.length, r.peak.length);
  for (let i = 0; i < n; i++) applyLevelReport(app.states[i], r.peak[i], r.sumSq[i], r.clips[i], r.frames, r.time, dt);

  if (app.lastAnalysisT === null) app.lastAnalysisT = r.time;
  const since = r.time - app.lastAnalysisT;
  if (since >= CONFIG.analysisIntervalMs / 1000) {
    runAnalysis(r.time, since);
    app.lastAnalysisT = r.time;
  }
}

function runAnalysis(t, dt) {
  const binHz = app.engine.binHz;
  const getSpectrum = (i) => app.engine.readSpectrum(i);
  const ctx = {
    t,
    settings: app.settings,
    mixer: app.mixer, // o que o operador informou
    channels: app.states.map((state, i) => ({ state, config: app.configs[i] })),
  };
  const nowMs = t * 1000;
  const seen = new Set();
  const check = (key, finding, timing, meta) => {
    seen.add(key);
    alerts.evaluate(key, mesaContext(finding, meta), nowMs, timing, meta);
  };

  for (const { state, config } of ctx.channels) {
    const profile = getProfile(config.type);
    analyzeChannel(state, profile, getSpectrum, binHz, t, dt);
    for (const rule of CHANNEL_RULES) {
      const finding = rule.appliesTo(config) ? rule.evaluate(state, ctx) : null;
      check(`${rule.id}:${state.index}`, finding, rule, { ruleId: rule.id, channel: state.index });
    }
    // Regras de timbre do perfil do instrumento (voz, violão, bumbo...)
    for (const rule of profile.rules) {
      const ruleId = `timbre-${profile.id}-${rule.id}`;
      check(`${ruleId}:${state.index}`, evaluateToneRule(rule, profile, state, ctx), TONE_TIMING, { ruleId, channel: state.index });
    }
  }
  for (const rule of GLOBAL_RULES) {
    check(`${rule.id}:geral`, rule.evaluate(ctx), rule, { ruleId: rule.id, channel: null });
  }
  alerts.sweep(seen, nowMs); // encerra alertas de regras que não se aplicam mais

  const sev = new Map();
  for (const a of alerts.active()) {
    if (a.channel === null) continue;
    const cur = sev.get(a.channel);
    if (!cur || SEVERITY[a.severity].order < SEVERITY[cur].order) sev.set(a.channel, a.severity);
  }
  strips.setAlertSeverities(sev);
}

// ---------- avisos flutuantes ----------
function toast(text, level = 'info', sticky = level === 'crit') {
  const el = document.createElement('div');
  el.className = `toast ${level}`;
  el.innerHTML = `<span>${escapeHtml(text)}</span><button class="toast-x" aria-label="Fechar">×</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  $('#toasts').append(el);
  if (!sticky) setTimeout(() => el.remove(), 8000);
}

// ---------- interface ----------
function selectChannel(i) {
  if (i < 0 || i >= app.states.length) return;
  app.selected = i;
  strips.setSelected(i);
  renderSpectrumChip();
  showView('monitor');
}

function renderSpectrumChip() {
  const el = $('#spectrum-channel');
  const cfg = app.configs[app.selected];
  if (!cfg) {
    el.innerHTML = '';
    return;
  }
  el.style.setProperty('--ch', typeColor(cfg.type));
  el.innerHTML = `<b>${chNum(app.selected)}</b>${escapeHtml(cfg.name)}`;
}

function refreshAlertsUI() {
  const active = alerts.active();
  const mesa = mesaSummary();
  mesaLine = mesa?.text ?? '';
  assistant.render({ running: app.running, alerts: active, configs: app.configs, states: app.states, settings: app.settings, mesa });
  diagnose.update({ running: app.running, alerts: active, configs: app.configs, channels: app.states.length, settings: app.settings });

  const withSignal = app.states.filter((s) => s.hasSignal).length;
  $('#as-sub').textContent = app.running ? `Ouvindo ${withSignal} de ${app.states.length} canal(is) com sinal` : 'Em espera';

  const counter = $('#alert-counter');
  counter.hidden = !app.running || active.length === 0;
  const level = active.some((a) => a.severity === 'critico') ? 'crit' : active.some((a) => a.severity === 'atencao') ? 'warn' : 'tip';
  counter.className = `alert-counter ${level}`;
  counter.innerHTML = `<span class="led ${level}"></span>${active.length} ${active.length === 1 ? 'alerta' : 'alertas'}`;
}
setInterval(() => {
  $('#clock').textContent = fmtClock(Date.now(), false);
  if (app.running) refreshAlertsUI(); // atualiza "há X s" e a evidência
}, 1000);
$('#clock').textContent = fmtClock(Date.now(), false);

let lastBandsUpdate = 0;
function updateBandReadout(nowMs) {
  if (nowMs - lastBandsUpdate < 500) return;
  lastBandsUpdate = nowMs;
  const st = app.states[app.selected];
  const el = $('#band-readout');
  const profile = getProfile(app.configs[app.selected]?.type);
  const rel = st && relativeBands(st, profile);
  if (!profile.bands) {
    el.textContent = profile.id === 'outro' ? 'Escolha o tipo do canal para analisar o timbre' : 'Sem análise de timbre para este tipo';
  } else if (!st?.hasSignal && !rel) {
    el.textContent = '';
  } else if (!rel) {
    el.textContent = `Medindo timbre… (${CONFIG.bands.minSignalSec} s de sinal)`;
  } else {
    const ref = profile.bands[profile.ref];
    // Todas as regiões em ordem; a referência aparece marcada como "ref."
    const parts = profile.bandList
      .map((b) =>
        b.key === profile.ref
          ? `<span class="is-ref">${escapeHtml(b.name)}<b>ref.</b></span>`
          : `<span>${escapeHtml(b.name)}<b>${fmtSignedDb(rel[b.key])}</b></span>`,
      )
      .join('');
    el.title = `Nível médio de cada região em relação ao ${ref.name.toLowerCase()} (referência), média de 3 s.`;
    el.innerHTML = `${parts}<em class="muted" style="font-style:normal">média de 3 s</em>`;
  }
}

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (app.running) {
    strips.draw(app.states, now, dt);
    const st = app.states[app.selected];
    const data = st?.hasSignal ? app.engine.readSpectrum(app.selected, app.displayBuf) : null;
    const profile = getProfile(app.configs[app.selected]?.type);
    // Correções sugeridas para este canal aparecem como marcas no espectro.
    const markers = alerts.active().filter((a) => a.channel === app.selected).flatMap((a) => fixMarkers(a.fix));
    spectrum.draw(data, app.engine.binHz, st?.feedbackSuspects ?? [], 'Sem sinal neste canal', profile.color, profile.bandList, markers);
    updateBandReadout(now);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- tela sempre ligada ----------
async function applyWakeLock() {
  if (app.running && app.settings.wakeLock && 'wakeLock' in navigator) {
    if (app.wakeLock) return;
    try {
      app.wakeLock = await navigator.wakeLock.request('screen');
      app.wakeLock.addEventListener('release', () => (app.wakeLock = null));
    } catch {
      /* o navegador pode recusar (ex.: bateria fraca); não é crítico */
    }
  } else {
    releaseWakeLock();
  }
}
function releaseWakeLock() {
  app.wakeLock?.release().catch(() => {});
  app.wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  applyWakeLock();
  app.mesaConn.retryNow(); // mesa caiu enquanto a janela estava escondida: tenta já, sem esperar
});

// ---------- ISA aberto em mais de uma aba ----------
// O iniciar.bat abre uma aba nova cada vez que é executado. Duas abas
// analisando ao mesmo tempo dobram o uso de processador (pesado num netbook)
// e geram alertas repetidos. As abas se avisam por um BroadcastChannel.
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('isa-abas') : null;
let warnedTabs = false;
if (tabs) {
  tabs.onmessage = (e) => {
    if (e.data === 'ola') tabs.postMessage('estou-aqui');
    if (!warnedTabs) {
      warnedTabs = true;
      toast('O ISA está aberto em mais de uma aba ou janela. Feche as outras e use só uma.', 'warn', true);
    }
  };
  tabs.postMessage('ola');
}

// ---------- inicialização ----------
// Mesa pela rede: conecta sozinho se o operador deixou marcado. Se o navegador
// ainda precisa perguntar sobre a rede local, espera o clique em Conectar
// (o aviso não aparece do nada).
(async function autoConnectMesa() {
  updateMesaDot();
  const p = app.mesaPrefs;
  // Quem usa a mesa pelo cabo de rede abre o ISA na tela Mesa: sem entrada de áudio, o Monitor fica vazio.
  if (parseAddress(p.address)) showView('mesa');
  if (!p.auto || !parseAddress(p.address)) return;
  const perm = await localNetworkPermission();
  if (perm?.state === 'prompt') return;
  app.mesaConn.connect(p.address);
})();

(async function init() {
  refreshAlertsUI();
  const reason = AudioEngine.unsupportedReason();
  if (reason) {
    setStatus('error', 'Áudio indisponível neste endereço', reason);
    $('#btn-permission').disabled = true;
    updateButtons();
    return;
  }
  try {
    const perm = await navigator.permissions.query({ name: 'microphone' });
    if (perm.state === 'granted') {
      await refreshDevices();
      setStatus('off', 'Pronto', 'Escolha a entrada de áudio e clique em Iniciar análise.');
    }
  } catch {
    /* navegador sem Permissions API: o botão de permissão resolve */
  }
  updateButtons();
})();
