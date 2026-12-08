# ISA · Assistente de Som

Assistente de sonoplastia para igrejas: analisa em tempo real o áudio que
chega ao computador (ex.: USB da mesa Duonn Axios 32) e recomenda ajustes com
base em **medições reais**. Opcionalmente, um **copiloto** ajusta ganho e
fader da mesa pela rede, sempre dentro de limites de segurança.

## Duas formas de usar

**1. Só a análise, sem instalar nada:**
abra <https://gabrielooopi98-max.github.io/Sonoplastia/> no Chrome ou no Edge,
clique em *Permitir acesso ao áudio* e em *Iniciar análise*. Precisa de internet
para abrir a página; o áudio é analisado no próprio navegador e não sai do
computador. O copiloto da mesa **não** funciona desta forma.

**2. Completo, com o copiloto da mesa:**
baixe este repositório (*Code → Download ZIP*), instale o
[Node.js](https://nodejs.org) (versão LTS, 22 ou mais nova) e dê dois cliques em
`web/iniciar.bat`. Detalhes em [web/README.md](web/README.md).

> ⚠️ O controle da mesa usa um protocolo **não oficial** e ainda **não foi
> testado numa Axios 32 real**. Leia o Guia dentro do ISA antes de usar o
> copiloto, e teste primeiro num ensaio.
