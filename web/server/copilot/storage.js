// Arquivos do copiloto na pasta web/data/ (só neste computador):
//   - verificacao-mesa.json: mesas verificadas (por modelo + firmware);
//   - copiloto-registro.jsonl: registro de TUDO que o copiloto fez ou recusou,
//     uma linha por evento, para revisar depois.

import { readFileSync, writeFileSync, mkdirSync, appendFile } from 'node:fs';
import path from 'node:path';

export class VerificationStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'verificacao-mesa.json');
    try {
      this.data = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      this.data = {};
    }
  }

  get(key) {
    return this.data[key] ?? null;
  }

  set(key, record) {
    this.data[key] = record;
    this.#save();
  }

  delete(key) {
    delete this.data[key];
    this.#save();
  }

  #save() {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}

export class AuditLog {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'copiloto-registro.jsonl');
  }

  append(entry) {
    mkdirSync(this.dir, { recursive: true });
    const line = JSON.stringify({ em: new Date().toISOString(), ...entry }) + '\n';
    appendFile(this.file, line, (err) => {
      if (err) console.error('Falha ao gravar o registro do copiloto:', err.message);
    });
  }
}
