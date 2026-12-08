// Ponto de entrada: conecta motor de áudio, análise e interface.
//
// Fluxo dos dados:
//   AudioWorklet (~40x/s) ─► handleReport() ─► níveis de cada canal
//                                  └─ a cada 100 ms ─► runAnalysis() ─► regras ─► alertas
//   requestAnimationFrame (~60x/s) ─► desenha medidores e espectro
//   copiloto (servidor local) ◄─► estado da mesa, Aplicar/Desfazer, automático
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
import { MixerView } from './ui/mixer-view.js';
import { CopilotClient } from './copilot/client.js';
import { actionFor, isToneRule, autoEligible } from './copilot/actions.js';
import { SEVERITY, fmtClock, escapeHtml } from './ui/dom.js';
import { typeColor, chNum } from './ui/channel-types.js';
import { fmtSignedDb, fmtDb } from './dsp/units.js';
import { load, save } from './storage.js';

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
};
// Exposto para você inspecionar no DevTools (F12 → Console → digite __isa).
window.__isa = app;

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
    copilotUi.pending.delete(a.id);
    copilotUi.autoTried.delete(a.id);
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
  copilotHtml: (a) => copilotNoteHtml(a),
  onCopilot: (btn) => onCopilotButton(btn),
});
new SettingsView($('#view-settings'), app.settings, {
  onChange: (s) => {
    save('isa.settings', s);
    applyWakeLock();
  },
  onResetChannels: () => {
    app.configs = [];
    ensureConfigs(app.info?.channels ?? 0);
    save('isa.channels', app.configs);
    if (app.running) {
      strips.build(app.configs.slice(0, app.info.channels), app.selected);
      renderSpectrumChip();
    }
  },
});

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
  if (name === 'mixer') mixerView.render();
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
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (!app.running) refreshDevices().catch(() => {});
});

function describeError(err) {
  switch (err?.name) {
    case 'NotAllowedError':
      return 'O acesso ao áudio foi negado. Clique no ícone de cadeado ao lado do endereço e permita o microfone.';
    case 'NotFoundError':
      return 'Nenhuma entrada de áudio encontrada. Verifique o cabo USB da mesa.';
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
      onEnded: () => stop('A fonte de áudio foi desconectada (cabo USB ou driver).', true),
    });
    app.info = info;
    ensureConfigs(info.channels);
    save('isa.channels', app.configs);
    app.states = Array.from({ length: info.channels }, (_, i) => createChannelState(i));
    app.selected = Math.min(app.selected, info.channels - 1);
    app.lastAnalysisT = null;
    app.running = true;

    strips.build(app.configs.slice(0, info.channels), app.selected);
    renderSpectrumChip();
    $('#empty-state').hidden = true;
    $('#monitor-grid').hidden = false;

    $('#channels-info').textContent =
      info.channels < CONFIG.requestedChannels
        ? `${info.channels} de ${CONFIG.requestedChannels} canais entregues pelo navegador · veja o Guia`
        : `${info.channels} canais`;
    setStatus('live', 'Análise ativa', info.label);
    showSourceMeta(info);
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
  sendHeartbeat(true);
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
    channels: app.states.map((state, i) => ({ state, config: app.configs[i] })),
  };
  const nowMs = t * 1000;
  const seen = new Set();
  const check = (key, finding, timing, meta) => {
    seen.add(key);
    alerts.evaluate(key, finding, nowMs, timing, meta);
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

  sendHeartbeat();
  runCopilotAuto();
}

// ---------- copiloto da mesa ----------
// O navegador só PEDE. O servidor (server/copilot/) confere tudo de novo e
// recusa o que estiver fora dos limites. Ver o Guia → "Copiloto da mesa".
const copilot = new CopilotClient({
  onState: () => onCopilotState(),
  onNotice: (n) => onCopilotNotice(n),
  onLink: () => onCopilotState(),
});
window.__isa.copilot = copilot;
const copilotUi = {
  pending: new Map(), // id do alerta → {pending} | {error}
  autoTried: new Map(), // id do alerta → {ok, at}
  autoBusy: false,
  lastBeat: 0,
};

const mixerView = new MixerView($('#view-mixer'), {
  client: copilot,
  getChannels: () => (app.running ? app.configs.slice(0, app.info.channels) : app.configs),
  onMapChange: (i, mx) => {
    if (!app.configs[i]) return;
    app.configs[i].mixerCh = mx;
    save('isa.channels', app.configs);
    refreshAlertsUI();
  },
  onUseNames: () => {
    const chans = copilot.state?.channels ?? [];
    let n = 0;
    app.configs.forEach((cfg, i) => {
      const name = chans[cfg.mixerCh]?.name?.trim();
      if (cfg.mixerCh === null || cfg.mixerCh === undefined || !name) return;
      cfg.name = name;
      if (cfg.type === 'outro') cfg.type = suggestTypeFromName(name) ?? 'outro';
      n++;
    });
    save('isa.channels', app.configs);
    if (app.running) {
      strips.build(app.configs.slice(0, app.info.channels), app.selected);
      renderSpectrumChip();
    }
    if (n) history.addEvent(`Nomes de ${n} canal(is) copiados da mesa.`);
    return n;
  },
});

/** Avisa o servidor que a análise está viva. Sem isso, o automático desliga. */
function sendHeartbeat(stopped = false) {
  if (!copilot.state?.connected) return;
  const now = Date.now();
  if (!stopped && now - copilotUi.lastBeat < 1000) return;
  copilotUi.lastBeat = now;
  copilot.heartbeat(!stopped && app.running);
}

function onCopilotState() {
  const s = copilot.state;
  const chip = $('#copilot-chip');
  const mode = copilot.online && s?.connected ? s.mode : null;
  const sim = s?.simulator ? ' · simulador' : '';
  if (!copilot.online) {
    chip.className = 'mode-chip idle';
    chip.textContent = 'Somente análise';
    chip.title = 'O copiloto da mesa não está disponível (servidor local não responde). Nada é enviado para a mesa.';
  } else if (!s.connected) {
    chip.className = 'mode-chip idle';
    chip.textContent = 'Somente análise';
    chip.title = 'Mesa não conectada. Nada é enviado para a mesa.';
  } else {
    chip.className = `mode-chip cop-${mode}`;
    chip.textContent = { off: 'Copiloto desligado', assist: 'Copiloto assistido', auto: 'Copiloto automático' }[mode] + sim;
    chip.title = mode === 'off' ? 'Mesa conectada, mas nada é enviado sem ligar o copiloto.' : 'Clique para abrir a tela da mesa.';
  }
  $('#btn-panic').hidden = !mode || mode === 'off';
  mixerView.render();
  refreshAlertsUI();
}

function onCopilotNotice(n) {
  history.addEvent(`Copiloto: ${n.text}`);
  toast(n.text, n.level);
}

function toast(text, level = 'info', sticky = level === 'crit') {
  const el = document.createElement('div');
  el.className = `toast ${level}`;
  el.innerHTML = `<span>${escapeHtml(text)}</span><button class="toast-x" aria-label="Fechar">×</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  $('#toasts').append(el);
  if (!sticky) setTimeout(() => el.remove(), 8000);
}

async function panic() {
  await copilot.panic();
}
$('#btn-panic').addEventListener('click', panic);
$('#copilot-chip').addEventListener('click', () => {
  if (copilot.state?.connected) showView('mixer');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && copilot.state?.mode && copilot.state.mode !== 'off') panic();
});

const mixerLabel = (mx) => {
  const name = copilot.state?.channels?.[mx]?.name;
  return `canal ${chNum(mx)} da mesa${name ? ` (${escapeHtml(name)})` : ''}`;
};

/** Parte do copiloto em cada anotação do assistente. */
function copilotNoteHtml(a) {
  const s = copilot.state;
  if (!copilot.online || !s?.connected || s.mode === 'off') return '';
  if (isToneRule(a)) {
    return `<p class="cop-line">Copiloto: este ajuste precisa de EQ, que o ISA ainda não controla nesta mesa.</p>`;
  }
  const spec = actionFor(a);
  if (!spec || a.channel === null || a.channel === undefined) return '';
  const mx = app.configs[a.channel]?.mixerCh;
  if (mx === null || mx === undefined) {
    return `<p class="cop-line">Copiloto: ligue este canal a um canal da mesa em <a href="#" data-goto="mixer">Mesa</a> para poder ${spec.text}.</p>`;
  }
  const rec = s.actions.find((x) => x.alertKey === a.id);
  const local = copilotUi.pending.get(a.id) ?? {};
  if (local.pending || rec?.status === 'aplicando') {
    return `<div class="cop"><span class="cop-tag">Copiloto</span><span>Aplicando…</span></div>`;
  }
  if (rec?.status === 'aplicada') {
    return `<div class="cop"><span class="cop-tag done">${rec.origin === 'auto' ? 'Automático' : 'Aplicado'}</span>
      <span>${escapeHtml(rec.label)} do ${mixerLabel(mx)}: ${fmtDb(rec.beforeDb)} → ${fmtDb(rec.afterDb)}</span>
      <button class="btn small" data-cop="undo" data-id="${escapeHtml(rec.id)}">Desfazer</button></div>
      ${a.present ? '<p class="cop-line">O problema continua. Avalie no ouvido antes de reduzir mais.</p>' : ''}`;
  }
  const autoNote = s.mode === 'auto' && spec.auto
    ? '<p class="cop-line">Modo automático: aplica sozinho se o problema persistir.</p>'
    : '';
  const prev = rec ? `<p class="cop-line">Ação anterior: ${escapeHtml(rec.status)}.</p>` : '';
  const err = local.error ? `<p class="cop-line err">${escapeHtml(local.error)}</p>` : '';
  return `<div class="cop"><span class="cop-tag">Copiloto</span>
      <span>${spec.text[0].toUpperCase() + spec.text.slice(1)} no ${mixerLabel(mx)}.</span>
      <button class="btn small primary" data-cop="apply" data-alert="${escapeHtml(a.id)}">Aplicar</button></div>${autoNote}${prev}${err}`;
}

async function onCopilotButton(btn) {
  if (btn.dataset.cop === 'undo') {
    btn.disabled = true;
    const r = await copilot.undo(btn.dataset.id);
    if (!r.ok) toast(r.error, 'warn');
    refreshAlertsUI();
    return;
  }
  if (btn.dataset.cop === 'apply') {
    const a = alerts.active().find((x) => x.id === btn.dataset.alert);
    if (a) await requestCopilotAction(a, 'operador');
  }
}

async function requestCopilotAction(a, origin) {
  const spec = actionFor(a);
  const mx = app.configs[a.channel]?.mixerCh;
  if (!spec || mx === null || mx === undefined) return { ok: false };
  copilotUi.pending.set(a.id, { pending: true });
  refreshAlertsUI();
  const r = await copilot.action({
    ch: mx,
    param: spec.param,
    deltaDb: spec.deltaDb,
    origin,
    reason: `${a.title} (${channelName(a.channel)})`,
    alertKey: a.id,
  });
  copilotUi.pending.set(a.id, r.ok ? {} : { error: r.error });
  refreshAlertsUI();
  return r;
}

/**
 * Modo automático: no máximo UMA ação por alerta. Se o servidor recusar
 * (ex.: operador mexeu no canal), tenta de novo só depois de 6 s.
 */
async function runCopilotAuto() {
  if (copilot.state?.mode !== 'auto' || copilotUi.autoBusy) return;
  const now = Date.now();
  for (const a of alerts.active()) {
    const spec = actionFor(a);
    const mx = app.configs[a.channel]?.mixerCh;
    if (!spec?.auto || mx === null || mx === undefined) continue;
    const tried = copilotUi.autoTried.get(a.id);
    if (tried && !tried.ok && now - tried.at < 6000) continue;
    if (!autoEligible(a, spec, now, tried?.ok)) continue;
    copilotUi.autoBusy = true;
    try {
      const r = await requestCopilotAction(a, 'auto');
      copilotUi.autoTried.set(a.id, { ok: !!r.ok, at: Date.now() });
    } finally {
      copilotUi.autoBusy = false;
    }
    return; // uma por rodada
  }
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
  assistant.render({ running: app.running, alerts: active, configs: app.configs, states: app.states });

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
    spectrum.draw(data, app.engine.binHz, st?.feedbackSuspects ?? [], 'Sem sinal neste canal', profile.color, profile.bandList);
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
  if (document.visibilityState === 'visible') applyWakeLock();
});

// ---------- ISA aberto em mais de uma aba ----------
// O iniciar.bat abre uma aba nova cada vez que é executado. Duas abas
// analisando ao mesmo tempo atrapalham o copiloto (quando uma para, o
// automático é desligado). As abas se avisam por um BroadcastChannel.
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
