// Copiloto da mesa: a ÚNICA parte do ISA que pode alterar a mesa.
//
// Fica no servidor local (Node), não no navegador, por três motivos:
//   1. se a aba do navegador travar ou fechar, quem segura a mesa continua de pé
//      e desliga o automático sozinho (o "vigia", ou watchdog);
//   2. existe um único lugar aplicando limites, então nenhum botão ou bug na
//      tela consegue pular a política de segurança;
//   3. tudo fica registrado em disco (web/data/copiloto-registro.jsonl).
//
// Modos:
//   off    — nada é escrito na mesa (padrão; volta para cá ao iniciar ou cair a conexão);
//   assist — o ISA sugere e o OPERADOR clica em "Aplicar" para cada ajuste;
//   auto   — só ações de proteção (clipping, microfonia), dentro dos limites,
//            e desliga sozinho em qualquer situação duvidosa.

import { EventEmitter } from 'node:events';
import { AxiosClient } from '../axios/client.js';
import { paramId, CODECS, PORT } from '../axios/protocol.js';
import { LIMITS, checkAction } from './policy.js';
import { VerificationStore, AuditLog } from './storage.js';

const CHANNELS = LIMITS.maxChannels;
const PARAMS = LIMITS.params; // ['gain', 'fader']
const POLL_MS = 700;
const WATCHDOG_MS = 500;
const MAX_ACTIONS_KEPT = 100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDb = (db) =>
  db === -Infinity ? '−∞ dB' : `${db > 0 ? '+' : ''}${db.toFixed(1).replace('.', ',').replace('-', '−')} dB`;
const jsonDb = (db) => (Number.isFinite(db) ? Math.round(db * 10) / 10 : null);

class Interrupted extends Error {}

export class CopilotService extends EventEmitter {
  #client;
  #store;
  #log;
  #raw = new Map(); // id → último valor bruto conhecido
  #where = new Map(); // id → {ch, param}
  #queue = Promise.resolve(); // fila: uma operação na mesa por vez
  #pollTimer = null;
  #pollPending = false;
  #pollFailures = 0;
  #watchdog = null;
  #ramp = null; // {id, touched} durante uma rampa
  #abortGen = 0; // muda a cada "parar": rampas em andamento percebem e param
  #seq = 0;
  #stateTimer = null;
  #lastFresh = false;

  constructor({ dataDir, client = new AxiosClient() } = {}) {
    super();
    this.#client = client;
    this.#store = new VerificationStore(dataDir);
    this.#log = new AuditLog(dataDir);
    for (let ch = 0; ch < CHANNELS; ch++) {
      for (const p of PARAMS) this.#where.set(paramId(ch, p), { ch, param: p });
    }
    this.mode = 'off';
    this.info = {};
    this.names = [];
    this.mapCheck = null; // {ok, problems[]}
    this.verification = null;
    this.deviceKey = null;
    this.wizard = null;
    this.busy = false;
    this.actions = [];
    this.autoTimes = [];
    this.channels = new Map();
    this.heartbeatAt = 0;
    this.analysisRunning = false;
    this.error = null;

    client.on('external-change', (id, raw) => this.#observe(id, raw));
    client.on('disconnected', () => this.#onDisconnected('A conexão com a mesa caiu.'));
    this.#watchdog = setInterval(() => this.#checkWatchdog(), WATCHDOG_MS);
    this.#watchdog.unref?.();
  }

  get connected() {
    return this.#client.connected;
  }

  // ------------------------------------------------------------------ conexão

  async connect(host, port = PORT) {
    if (this.busy || this.#wizardActive()) throw new Error('Aguarde a operação em andamento.');
    this.disconnect({ quiet: true });
    this.error = null;
    try {
      await this.#client.connect(host, port);
      this.info = await this.#client.readInfo();
      this.names = await this.#client.readNames(CHANNELS);
      await this.#exclusive(() => this.#checkMap());
      this.deviceKey = `${this.info.model || this.info.name || 'desconhecida'}|${this.info.fw || '?'}`;
      this.verification = this.#store.get(this.deviceKey);
      this.#pollTimer = setInterval(() => this.#poll(), POLL_MS);
      this.#pollTimer.unref?.();
      this.#audit({ tipo: 'conexao', host, modelo: this.info.model, firmware: this.info.fw, mapa: this.mapCheck });
      this.#notice('info', `Conectado à mesa ${this.info.name || this.info.model || host}.`);
    } catch (e) {
      this.#client.close();
      this.error = e.message;
      this.#emitState();
      throw e;
    }
    this.#emitState();
  }

  disconnect({ quiet = false } = {}) {
    clearInterval(this.#pollTimer);
    this.#pollTimer = null;
    const was = this.#client.connected;
    this.#client.close();
    this.#resetSession();
    if (was && !quiet) {
      this.#audit({ tipo: 'desconexao' });
      this.#notice('info', 'Desconectado da mesa.');
    }
    this.#emitState();
  }

  async refreshNames() {
    if (!this.connected) throw new Error('Mesa desconectada.');
    this.names = await this.#client.readNames(CHANNELS);
    this.#emitState();
    return this.names;
  }

  #resetSession() {
    if (this.mode !== 'off') this.#audit({ tipo: 'modo', de: this.mode, para: 'off', motivo: 'desconexao' });
    this.mode = 'off';
    this.mapCheck = null;
    this.verification = null;
    this.deviceKey = null;
    this.wizard = null;
    this.channels.clear();
    this.#raw.clear();
    this.autoTimes = [];
    this.#pollFailures = 0;
  }

  #onDisconnected(message) {
    clearInterval(this.#pollTimer);
    this.#pollTimer = null;
    const wasOn = this.mode !== 'off';
    this.#resetSession();
    this.error = message;
    this.#audit({ tipo: 'conexao-perdida' });
    this.#notice('crit', wasOn ? `${message} O copiloto foi desligado.` : message);
    this.#emitState();
  }

  /** Lê ganho e fader dos 32 canais e confere se os valores fazem sentido. */
  async #checkMap() {
    const ids = [...this.#where.keys()];
    const problems = [];
    try {
      const values = await this.#client.read(ids);
      for (const [id, raw] of values) {
        const { ch, param } = this.#where.get(id);
        this.#raw.set(id, raw);
        if (!CODECS[param].plausible(raw)) {
          problems.push(`Canal ${ch + 1}, ${CODECS[param].label.toLowerCase()}: valor ${raw} fora do esperado.`);
        }
      }
    } catch {
      problems.push('A mesa não respondeu à leitura de ganho e fader dos 32 canais.');
    }
    this.mapCheck = { ok: problems.length === 0, problems: problems.slice(0, 8), total: problems.length };
  }

  // -------------------------------------------- leitura contínua e o operador

  #poll() {
    if (!this.connected || this.busy || this.#pollPending) return;
    this.#pollPending = true;
    this.#exclusive(async () => {
      if (!this.connected || this.busy) return;
      const values = await this.#client.read([...this.#where.keys()]);
      for (const [id, raw] of values) this.#observe(id, raw);
      this.#pollFailures = 0;
    })
      .catch(() => {
        if (++this.#pollFailures === 3) {
          this.#setModeInternal('off', 'A mesa parou de responder às leituras.');
          this.#notice('crit', 'A mesa parou de responder às leituras. O copiloto foi desligado.');
        }
      })
      .finally(() => {
        this.#pollPending = false;
      });
  }

  /**
   * Um valor mudou na mesa sem ser pelo ISA: foi o operador (AX Control,
   * outro aparelho ou a própria mesa). Regra: o operador sempre vence.
   *   - o automático fica 30 s sem tocar nesse canal;
   *   - a referência do limite de redução passa a ser o novo valor;
   *   - se havia uma rampa do ISA nesse parâmetro, ela é interrompida.
   */
  #observe(id, raw) {
    const prev = this.#raw.get(id);
    this.#raw.set(id, raw);
    const loc = this.#where.get(id);
    if (!loc || prev === undefined || CODECS[loc.param].same(prev, raw)) return;
    if (this.#ramp?.id === id) this.#ramp.touched = true;
    const st = this.#chan(loc.ch);
    st.lockUntil = Date.now() + LIMITS.operatorLockMs;
    st.baseline[loc.param] = undefined;
    st.operatorAt = Date.now();
    this.#emitState();
  }

  #chan(ch) {
    let st = this.channels.get(ch);
    if (!st) {
      st = { lastActionAt: 0, lastAutoAt: 0, lockUntil: 0, operatorAt: 0, baseline: {} };
      this.channels.set(ch, st);
    }
    return st;
  }

  // ------------------------------------------------------------------- modos

  setMode(mode, { confirm = false } = {}) {
    if (!['off', 'assist', 'auto'].includes(mode)) throw new Error('Modo inválido.');
    if (mode !== 'off') {
      if (!this.connected) throw new Error('Conecte a mesa primeiro.');
      if (!this.mapCheck?.ok) throw new Error('A leitura da mesa não passou na conferência; o copiloto não pode ser ligado.');
      if (!this.#verifiedParams().length) throw new Error('Faça a verificação da mesa antes de ligar o copiloto.');
      if (this.#wizardActive()) throw new Error('Termine ou cancele a verificação primeiro.');
    }
    if (mode === 'auto') {
      if (!confirm) throw new Error('Confirme as condições do modo automático.');
      if (!this.#heartbeatFresh()) throw new Error('Inicie a análise de áudio antes de ligar o automático.');
    }
    this.#setModeInternal(mode, 'operador');
    this.#emitState();
  }

  #setModeInternal(mode, reason) {
    if (this.mode === mode) return;
    this.#audit({ tipo: 'modo', de: this.mode, para: mode, motivo: reason });
    this.mode = mode;
    if (mode === 'auto') this.autoTimes = [];
    this.#emitState();
  }

  /** Botão de pânico: desliga tudo e interrompe qualquer escrita em andamento. */
  panic() {
    this.#abortGen++;
    this.#setModeInternal('off', 'panico');
    let note = '';
    if (this.wizard && this.wizard.phase !== 'done') {
      const w = this.wizard;
      if (w.phase === 'asking' || w.phase === 'running') {
        note = ` O teste da verificação no canal ${w.current.ch + 1} pode ter ficado aplicado; confira na mesa.`;
      }
      w.phase = 'failed';
      w.message = 'Verificação interrompida pelo botão de parar.';
    }
    this.#audit({ tipo: 'panico' });
    this.#notice('crit', `Copiloto parado. Nenhuma alteração será feita até você religá-lo.${note}`);
    this.#emitState();
  }

  heartbeat({ analysisRunning }) {
    this.heartbeatAt = Date.now();
    this.analysisRunning = !!analysisRunning;
    this.#publishHeartbeat();
  }

  /** A tela precisa saber quando a análise "acorda" ou "morre" (libera ou trava o automático). */
  #publishHeartbeat() {
    const fresh = this.#heartbeatFresh();
    if (fresh !== this.#lastFresh) {
      this.#lastFresh = fresh;
      this.#emitState();
    }
  }

  #heartbeatFresh() {
    return this.analysisRunning && Date.now() - this.heartbeatAt <= LIMITS.heartbeatTimeoutMs;
  }

  #checkWatchdog() {
    this.#publishHeartbeat();
    if (this.mode === 'off') return;
    if (!this.connected) {
      this.#setModeInternal('off', 'sem-conexao');
      return;
    }
    if (this.mode === 'auto' && !this.#heartbeatFresh()) {
      this.#setModeInternal('off', 'analise-parada');
      this.#notice('crit', 'A análise de áudio parou de responder. O modo automático foi desligado.');
    }
  }

  #autoCount(now = Date.now()) {
    this.autoTimes = this.autoTimes.filter((t) => now - t < LIMITS.autoWindowMs);
    return this.autoTimes.length;
  }

  #wizardActive() {
    return this.wizard?.phase === 'running' || this.wizard?.phase === 'asking';
  }

  #verifiedParams() {
    const p = this.verification?.params ?? {};
    return PARAMS.filter((k) => p[k]);
  }

  // ----------------------------------------------------------------- ações

  /**
   * Pede uma redução de ganho ou fader. Passa pela política de segurança DUAS
   * vezes: antes (com o valor em memória) e depois de reler a mesa.
   * @param {{ch, param, deltaDb, origin, reason, alertKey}} req
   */
  async requestAction(req) {
    const a = {
      ch: Number(req.ch),
      param: String(req.param),
      deltaDb: Number(req.deltaDb),
      origin: req.origin === 'auto' ? 'auto' : 'operador',
      reason: String(req.reason ?? '').slice(0, 200),
      alertKey: String(req.alertKey ?? '').slice(0, 100),
    };
    const pre = this.#policy(a, this.#currentDb(a), this.busy);
    if (!pre.ok) return this.#refuse(a, pre.reason);

    this.busy = true;
    this.#emitState();
    let record = null;
    try {
      return await this.#exclusive(async () => {
        const codec = CODECS[a.param];
        const id = paramId(a.ch, a.param);
        const fresh = (await this.#client.read([id])).get(id);
        this.#observe(id, fresh);
        if (!codec.plausible(fresh)) return this.#refuse(a, `Valor lido fora do esperado (${fresh}).`);
        const chk = this.#policy(a, codec.toDb(fresh), false);
        if (!chk.ok) return this.#refuse(a, chk.reason);
        const targetRaw = codec.fromDb(chk.targetDb, fresh);
        if (codec.same(targetRaw, fresh)) return this.#refuse(a, 'Redução pequena demais para este controle.');

        const st = this.#chan(a.ch);
        if (!Number.isFinite(st.baseline[a.param])) st.baseline[a.param] = codec.toDb(fresh);
        record = {
          id: `a${Date.now().toString(36)}${(++this.#seq).toString(36)}`,
          at: Date.now(),
          ch: a.ch,
          chName: this.names[a.ch] || null,
          param: a.param,
          label: codec.label,
          beforeRaw: fresh,
          afterRaw: targetRaw,
          beforeDb: jsonDb(codec.toDb(fresh)),
          afterDb: jsonDb(codec.toDb(targetRaw)),
          origin: a.origin,
          reason: a.reason,
          alertKey: a.alertKey,
          status: 'aplicando',
        };
        st.lastActionAt = Date.now();
        if (a.origin === 'auto') {
          this.autoTimes.push(Date.now());
          st.lastAutoAt = Date.now();
        }
        this.#pushAction(record);

        await this.#rampTo(id, codec, fresh, targetRaw);

        record.status = 'aplicada';
        this.#audit({ tipo: 'acao', ...record });
        this.#notice(
          'info',
          `${a.origin === 'auto' ? 'Automático' : 'Aplicado'}: ${codec.label.toLowerCase()} do canal ${a.ch + 1} ` +
            `de ${fmtDb(codec.toDb(fresh))} para ${fmtDb(codec.toDb(targetRaw))}.`,
          { actionId: record.id },
        );
        if (a.origin === 'auto' && this.#autoCount() >= LIMITS.autoMaxActions) {
          this.#setModeInternal('off', 'limite-automatico');
          this.#notice('warn', 'Muitas ações automáticas em pouco tempo. O automático foi desligado para você avaliar o som.');
        }
        return { ok: true, action: record };
      });
    } catch (e) {
      return this.#failure(a, record, e);
    } finally {
      this.busy = false;
      this.#emitState();
    }
  }

  /** Desfaz uma ação: só se o valor na mesa ainda for exatamente o que o ISA deixou. */
  async undo(actionId) {
    const rec = this.actions.find((x) => x.id === actionId);
    if (!rec) return { ok: false, reason: 'Ação não encontrada.' };
    if (rec.status !== 'aplicada') return { ok: false, reason: 'Esta ação não pode ser desfeita.' };
    if (!this.connected) return { ok: false, reason: 'Mesa desconectada.' };
    if (this.busy) return { ok: false, reason: 'Outra ação está em andamento.' };

    this.busy = true;
    this.#emitState();
    try {
      return await this.#exclusive(async () => {
        const codec = CODECS[rec.param];
        const id = paramId(rec.ch, rec.param);
        const fresh = (await this.#client.read([id])).get(id);
        this.#observe(id, fresh);
        if (!codec.same(fresh, rec.afterRaw)) {
          rec.status = 'superada';
          this.#audit({ tipo: 'desfazer-recusado', acao: rec.id, atual: fresh });
          return {
            ok: false,
            reason: 'O valor na mesa mudou depois desta ação (o operador ajustou). Para não atropelar o operador, o ISA não desfaz.',
          };
        }
        // Volta exatamente ao valor anterior, preservando o bit 15 atual do fader.
        const target = rec.param === 'fader' ? (fresh & 0x8000) | (rec.beforeRaw & 0x7fff) : rec.beforeRaw;
        await this.#rampTo(id, codec, fresh, target);
        rec.status = 'desfeita';
        rec.undoneAt = Date.now();
        const st = this.#chan(rec.ch);
        st.lastActionAt = Date.now();
        st.baseline[rec.param] = undefined;
        this.#audit({ tipo: 'desfazer', acao: rec.id, valor: target });
        this.#notice('info', `Desfeito: ${codec.label.toLowerCase()} do canal ${rec.ch + 1} voltou para ${fmtDb(codec.toDb(target))}.`, {
          actionId: rec.id,
        });
        return { ok: true, action: rec };
      });
    } catch (e) {
      this.#setModeInternal('off', 'falha-desfazer');
      this.#audit({ tipo: 'falha', acao: rec.id, erro: e.message });
      this.#notice('crit', `Não foi possível desfazer: ${e.message} Confira o canal ${rec.ch + 1} na mesa.`);
      return { ok: false, reason: e.message };
    } finally {
      this.busy = false;
      this.#emitState();
    }
  }

  #policy(a, currentDb, busy) {
    const now = Date.now();
    const st = this.channels.get(a.ch);
    return checkAction(a, {
      connected: this.connected,
      mode: this.mode,
      verified: this.verification?.params,
      now,
      channel: st && {
        lastActionAt: st.lastActionAt,
        lockUntil: st.lockUntil,
        baselineDb: st.baseline[a.param],
        lastAutoAt: st.lastAutoAt,
      },
      currentDb,
      autoCount: this.#autoCount(now),
      heartbeatFresh: this.#heartbeatFresh(),
      busy,
    });
  }

  #currentDb(a) {
    if (!PARAMS.includes(a.param) || !Number.isInteger(a.ch) || a.ch < 0 || a.ch >= CHANNELS) return NaN;
    const raw = this.#raw.get(paramId(a.ch, a.param));
    return raw === undefined ? NaN : CODECS[a.param].toDb(raw);
  }

  /**
   * Leva o parâmetro até o valor em passos pequenos (sem "degrau" audível) e
   * depois RELÊ a mesa para confirmar. Para no meio se o operador mexer ou se
   * o botão de parar for acionado.
   */
  async #rampTo(id, codec, fromRaw, toRaw) {
    const a = codec.toDb(fromRaw);
    const b = codec.toDb(toRaw);
    const steps = [];
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const n = Math.max(1, Math.ceil(Math.abs(b - a) / codec.stepDb - 1e-9));
      for (let k = 1; k < n; k++) steps.push(codec.fromDb(a + ((b - a) * k) / n, fromRaw));
    }
    steps.push(toRaw);

    const gen = this.#abortGen;
    this.#ramp = { id, touched: false };
    try {
      for (const raw of steps) {
        if (this.#abortGen !== gen) throw new Interrupted('Interrompido pelo botão de parar.');
        if (this.#ramp.touched) throw new Interrupted('O operador mexeu neste controle durante o ajuste.');
        this.#client.write(id, raw);
        this.#raw.set(id, raw);
        await sleep(codec.stepMs);
      }
      if (this.#ramp.touched) throw new Interrupted('O operador mexeu neste controle durante o ajuste.');
    } finally {
      this.#ramp = null;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const got = (await this.#client.read([id])).get(id);
      this.#raw.set(id, got);
      if (codec.same(got, toRaw)) return;
      await sleep(150);
    }
    throw new Error('A mesa não confirmou o novo valor na releitura.');
  }

  #refuse(a, reason) {
    this.#audit({ tipo: 'recusada', ch: a.ch, param: a.param, deltaDb: a.deltaDb, origem: a.origin, motivo: reason });
    return { ok: false, reason };
  }

  #failure(a, record, e) {
    const interrupted = e instanceof Interrupted;
    if (record) record.status = interrupted ? 'interrompida' : 'falhou';
    if (this.mode !== 'off') this.#setModeInternal('off', interrupted ? 'interrompida' : 'falha');
    this.#audit({ tipo: 'falha', acao: record?.id, ch: a.ch, param: a.param, erro: e.message });
    this.#notice(
      interrupted ? 'warn' : 'crit',
      `${e.message} O copiloto foi desligado. Confira o canal ${a.ch + 1} na mesa.`,
    );
    return { ok: false, reason: e.message };
  }

  #pushAction(rec) {
    this.actions.unshift(rec);
    if (this.actions.length > MAX_ACTIONS_KEPT) this.actions.length = MAX_ACTIONS_KEPT;
  }

  // ------------------------------------------------- verificação guiada

  /**
   * Verificação da mesa: o ISA mexe em canais SEM USO e pergunta ao operador
   * se ele viu a mudança no lugar certo (AX Control ou tela da mesa). Só assim
   * sabemos que o mapa de parâmetros vale para esta mesa e este firmware.
   *   passo 1: fader do canal A   (confirma base + deslocamento do fader)
   *   passo 2: fader do canal B   (confirma o espaçamento entre canais)
   *   passo 3: ganho do canal A   (confirma o deslocamento do ganho)
   */
  async verifyStart({ chA, chB, confirmUnused }) {
    if (!this.connected) throw new Error('Conecte a mesa primeiro.');
    if (this.mode !== 'off') throw new Error('Desligue o copiloto antes de verificar.');
    if (!this.mapCheck?.ok) throw new Error('A leitura da mesa não passou na conferência.');
    if (this.#wizardActive()) throw new Error('Já existe uma verificação em andamento.');
    if (this.busy) throw new Error('Aguarde a operação em andamento.');
    chA = Number(chA);
    chB = Number(chB);
    for (const c of [chA, chB]) {
      if (!Number.isInteger(c) || c < 0 || c >= CHANNELS) throw new Error('Escolha dois canais entre 1 e 32.');
    }
    if (chA === chB) throw new Error('Escolha dois canais diferentes.');
    if (confirmUnused !== true) throw new Error('Confirme que os dois canais estão sem uso.');

    this.wizard = {
      chA,
      chB,
      steps: [
        { ch: chA, param: 'fader' },
        { ch: chB, param: 'fader' },
        { ch: chA, param: 'gain' },
      ],
      index: 0,
      results: [],
      phase: 'running',
      current: null,
      question: null,
      message: null,
    };
    this.#audit({ tipo: 'verificacao-inicio', chA, chB });
    await this.#wizardStep();
  }

  async verifyAnswer(ok) {
    const w = this.wizard;
    if (!w || w.phase !== 'asking') throw new Error('Nenhuma pergunta pendente.');
    w.phase = 'running';
    w.results.push(ok === true);
    this.#emitState();
    const restored = await this.#wizardRestore();
    if (!restored) return;
    if (ok !== true) return this.#wizardFinish();
    w.index++;
    if (w.index < w.steps.length) await this.#wizardStep();
    else this.#wizardFinish();
  }

  async verifyCancel() {
    const w = this.wizard;
    if (!w) return;
    if (w.phase === 'asking') {
      w.phase = 'running';
      await this.#wizardRestore();
    }
    this.#audit({ tipo: 'verificacao-cancelada' });
    this.wizard = null;
    this.#emitState();
  }

  verifyForget() {
    if (!this.deviceKey) throw new Error('Conecte a mesa primeiro.');
    this.#setModeInternal('off', 'verificacao-apagada');
    this.#store.delete(this.deviceKey);
    this.verification = null;
    this.#audit({ tipo: 'verificacao-apagada', mesa: this.deviceKey });
    this.#emitState();
  }

  async #wizardStep() {
    const w = this.wizard;
    const step = w.steps[w.index];
    const codec = CODECS[step.param];
    const id = paramId(step.ch, step.param);
    w.phase = 'running';
    w.question = null;
    this.#emitState();
    try {
      await this.#exclusive(async () => {
        const original = (await this.#client.read([id])).get(id);
        this.#raw.set(id, original);
        if (!codec.plausible(original)) throw new Error(`Valor lido fora do esperado (${original}).`);
        const cur = codec.toDb(original);
        let testDb;
        if (step.param === 'fader') testDb = Number.isFinite(cur) && cur >= -30 ? cur - 10 : -20;
        else testDb = cur >= 3 ? cur - 3 : cur + 3;
        const test = codec.fromDb(testDb, original);
        w.current = { ...step, id, original, test };
        await this.#rampTo(id, codec, original, test);
        const name = this.names[step.ch] ? ` ("${this.names[step.ch]}")` : '';
        w.question =
          `No AX Control (ou na tela da mesa), o ${codec.label.toLowerCase()} do canal ${step.ch + 1}${name} ` +
          `mudou de ${fmtDb(cur)} para ${fmtDb(codec.toDb(test))}?`;
        w.phase = 'asking';
      });
    } catch (e) {
      w.phase = 'failed';
      w.message = `Falha no teste: ${e.message}`;
      this.#audit({ tipo: 'verificacao-falha', erro: e.message });
      // Depois do "parar" o ISA não escreve mais nada, nem para restaurar.
      if (!(e instanceof Interrupted)) await this.#wizardRestore(true);
    }
    this.#emitState();
  }

  /** Devolve o valor original do passo atual (se ninguém mexeu depois do teste). */
  async #wizardRestore(silent = false) {
    const w = this.wizard;
    const cur = w?.current;
    if (!cur) return true;
    const codec = CODECS[cur.param];
    try {
      await this.#exclusive(async () => {
        const now = (await this.#client.read([cur.id])).get(cur.id);
        this.#raw.set(cur.id, now);
        if (codec.same(now, cur.original)) return;
        if (!codec.same(now, cur.test)) {
          throw new Error(`O ${codec.label.toLowerCase()} do canal ${cur.ch + 1} foi mexido durante o teste; o ISA não vai sobrescrever.`);
        }
        await this.#rampTo(cur.id, codec, now, cur.original);
      });
      w.current = null;
      return true;
    } catch (e) {
      if (!silent) {
        w.phase = 'failed';
        w.message = `${e.message} Confira o canal ${cur.ch + 1}: deveria voltar para ${fmtDb(codec.toDb(cur.original))}.`;
        this.#audit({ tipo: 'verificacao-falha', erro: e.message });
        this.#emitState();
      }
      return false;
    }
  }

  #wizardFinish() {
    const w = this.wizard;
    const fader = w.results[0] === true && w.results[1] === true;
    const gain = fader && w.results[2] === true;
    if (!fader) {
      w.phase = 'failed';
      w.message =
        'O fader não mudou no canal esperado. O mapa de parâmetros não confere com esta mesa, ' +
        'então o copiloto continua bloqueado. Nada foi salvo.';
      this.#audit({ tipo: 'verificacao-reprovada', resultados: w.results });
    } else {
      const record = { at: new Date().toISOString(), chA: w.chA, chB: w.chB, params: { fader, gain }, info: this.info };
      this.#store.set(this.deviceKey, record);
      this.verification = record;
      w.phase = 'done';
      w.message = gain
        ? 'Fader e ganho conferidos. O copiloto pode ser ligado.'
        : 'Fader conferido; o ganho NÃO conferiu e ficará bloqueado. O copiloto só poderá usar o fader.';
      this.#audit({ tipo: 'verificacao-aprovada', mesa: this.deviceKey, params: record.params });
    }
    this.#emitState();
  }

  // ------------------------------------------------------------ utilidades

  #exclusive(fn) {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  #audit(entry) {
    this.#log.append(entry);
  }

  #notice(level, text, extra = {}) {
    this.emit('notice', { level, text, at: Date.now(), ...extra });
  }

  #emitState() {
    if (this.#stateTimer) return;
    this.#stateTimer = setImmediate(() => {
      this.#stateTimer = null;
      this.emit('state');
    });
  }

  /** Estado completo para a tela (sem nada que permita pular a política). */
  snapshot() {
    const now = Date.now();
    const channels = [];
    if (this.connected) {
      for (let ch = 0; ch < CHANNELS; ch++) {
        const st = this.channels.get(ch);
        const val = (p) => {
          const raw = this.#raw.get(paramId(ch, p));
          return raw === undefined ? null : jsonDb(CODECS[p].toDb(raw));
        };
        const gain = val('gain');
        const fader = val('fader');
        channels.push({
          ch,
          name: this.names[ch] ?? null,
          gainDb: gain,
          faderDb: fader,
          faderClosed: fader === null && this.#raw.has(paramId(ch, 'fader')),
          lockedForMs: st && st.lockUntil > now ? st.lockUntil - now : 0,
        });
      }
    }
    const w = this.wizard;
    const sim = /SIMULADOR/i.test(`${this.info.model ?? ''} ${this.info.name ?? ''}`);
    return {
      connected: this.connected,
      host: this.connected ? this.#client.host : null,
      info: this.connected ? this.info : null,
      simulator: this.connected && sim,
      mode: this.mode,
      busy: this.busy,
      error: this.error,
      mapCheck: this.mapCheck,
      deviceKey: this.deviceKey,
      verification: this.verification && { at: this.verification.at, params: this.verification.params },
      wizard: w && {
        chA: w.chA,
        chB: w.chB,
        step: Math.min(w.index + 1, w.steps.length),
        steps: w.steps.length,
        phase: w.phase,
        question: w.question,
        message: w.message,
      },
      channels,
      actions: this.actions.map(({ beforeRaw, afterRaw, ...rest }) => rest),
      autoCount: this.#autoCount(now),
      heartbeatFresh: this.#heartbeatFresh(),
      limits: LIMITS,
    };
  }

  /** Para testes e para encerrar o servidor. */
  shutdown() {
    clearInterval(this.#watchdog);
    this.disconnect({ quiet: true });
  }
}
