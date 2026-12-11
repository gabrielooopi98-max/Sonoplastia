# ISA · Assistente de Som

Assistente de sonoplastia para igrejas: analisa em tempo real o áudio que
chega ao computador (ex.: USB da mesa Duonn Axios 32) e **recomenda** ajustes
com base em **medições reais**. O ISA nunca mexe na mesa: quem decide e aplica
cada ajuste é o operador.

## Duas formas de usar

As duas fazem exatamente a mesma coisa.

**1. Online, sem instalar nada:**
abra <https://gabrielooopi98-max.github.io/Sonoplastia/> no Chrome ou no Edge,
clique em *Permitir acesso ao áudio* e em *Iniciar análise*. Precisa de internet
para abrir a página; o áudio é analisado no próprio navegador e não sai do
computador.

**2. Sem internet:**
baixe este repositório (*Code → Download ZIP*), instale o
[Node.js](https://nodejs.org) (16 ou mais novo) e dê dois cliques em
`web/iniciar.bat`. Detalhes em [web/README.md](web/README.md).

## Ler a mesa pela rede (opcional)

Com o computador na mesma rede da Axios 32, abra **Mesa** no ISA, digite o IP
da mesa e clique em *Conectar* (na primeira vez, *Permitir* no aviso do
navegador). O ISA passa a **ler** nomes e ajustes dos 32 canais ao lado do AX
Control, sem nunca enviar mudança, e conecta sozinho nos próximos cultos.
Detalhes e limites em
[investigacao/axios32-fase0/INTEGRACAO.md](investigacao/axios32-fase0/INTEGRACAO.md).
