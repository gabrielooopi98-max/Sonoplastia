// Relógio da leitura da mesa, numa thread separada (Web Worker).
//
// Por quê: com a janela do ISA escondida (ex.: o AX Control maximizado por
// cima), o Chrome passa a disparar os timers da página só 1 vez por minuto, e a
// mesa derruba quem fica uns 5 s sem pedir nada. Timers dentro de um Worker não
// sofrem essa redução (medido no Chrome 158: 10 disparos por segundo com a aba
// escondida, contra 1 por minuto na página).
//
// Este arquivo só conta o tempo: recebe o intervalo em ms (0 = parar) e avisa a
// página a cada intervalo. Ele não fala com a mesa.

let timer = null;
self.onmessage = (e) => {
  clearInterval(timer);
  const ms = Number(e.data);
  timer = ms > 0 ? setInterval(() => self.postMessage(0), ms) : null;
};
