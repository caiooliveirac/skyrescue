# SkyRescue β — Apoio à Decisão Aeromédica

MVP para a regulação do SAMU 192 Salvador avaliar acionamento do helicóptero do GOA/CBMBA (base em Simões Filho): score de elegibilidade, tempos aéreo × terrestre, meteorologia, áreas de pouso e acompanhamento da missão. Interface dark "mission control" em React, otimizada para decisão rápida: a faixa superior mostra o score, a recomendação e os gates o tempo todo.

## Acesso

A versão em produção (**https://goa.mnrs.com.br**) exige **login** e registra os casos no servidor (Postgres) com autoria e trilha de auditoria — ver [`server/`](server/README.md). Acesso restrito à equipe autorizada; os usuários são criados pelo administrador.

> A partir da introdução do backend, o app **não** funciona mais aberto direto do disco (`file://`): login e registro de casos dependem da API. O restante (mapa, score, tempos, meteorologia) continua no navegador.

## Rodar em desenvolvimento

Requisitos: [Node.js](https://nodejs.org) 18+ e PostgreSQL.

```bash
# 1) backend (API + banco)
cd server && npm install
createdb skyrescue_dev
DATABASE_URL=postgres://localhost/skyrescue_dev npm run migrate   # cria schema + admin goa.samu
DATABASE_URL=postgres://localhost/skyrescue_dev npm start          # porta 3012

# 2) frontend (noutro terminal, na raiz) — o Vite faz proxy de /api → 3012
npm install
npm run dev      # http://localhost:5173
npm run build    # gera dist/index.html (arquivo único, servido pelo nginx)
```

## Deploy (produção)

`git push` (ou merge, de qualquer aparelho) na `main` dispara o GitHub Actions ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)), que roda os testes e o build numa VM do GitHub e, verde, move a branch `live` para o commit. Nada entra no servidor por SSH: no **magalu**, o `auto-promote.timer` vê a `live` andar (a cada minuto) e roda `labctl promote skyrescue <sha>`, que executa o [`scripts/deploy-magalu.sh`](scripts/deploy-magalu.sh) do próprio commit — build do front num checkout à parte (`/home/ubuntu/deploy-src/skyrescue`), backend (`skyrescue-api` via systemd, porta 3012, código em `/home/ubuntu/skyrescue/server`), frontend estático em `/var/www/goa`, healthcheck e auto-rollback. O job `aguardar` do Actions fica verde quando `https://goa.mnrs.com.br/versao.txt` mostra o commit. A chave do Google Maps do build de produção fica no `.env.production` do servidor (fora do git). Se não publicou: `journalctl -u auto-promote -n 80` e `labctl history skyrescue` no servidor; rollback: revert na `main` ou `labctl rollback skyrescue`. Detalhes de infra e criação de usuários em [`server/README.md`](server/README.md).

## Modelo de helipontos (Salvador/RMS)

- **Heliponto no próprio hospital**: Hospital do Subúrbio, Hospital Metropolitano (Lauro de Freitas) e Hospital Municipal de Salvador — desembarque direto.
- **HGE (centro de trauma)**: sem heliponto próprio. O app calcula o desembarque no **heliponto do IML Nina Rodrigues** (padrão) ou do **Hospital Mater Dei**, com transbordo curto de ambulância até o HGE.
- **Rede privada que empresta heliponto** (mediante coordenação prévia): Hospital Aliança e Hospital Cardio Pulmonar — disponíveis no seletor "Heliponto de desembarque".
- Hospitais sem heliponto e sem apoio associado: pouso em LZ próxima + transbordo (tempo configurável).

## Modo navegação (piloto)

O botão **Navegar** no mapa abre uma tela cheia estilo "Waze aéreo" para uso no tablet a bordo: posição GPS ao vivo (seta apontando o rumo, rastro do voo e círculo de precisão), HUD com **GS** (km/h e kt), **rumo verdadeiro**, **distância** (km e NM), **ETE/ETA** até o alvo, e linha-guia direta ao ponto selecionado (**CENA/LZ → DESTINO → BASE**, trocável em voo). A orientação do mapa alterna entre **N ↑** (norte verdadeiro em cima) e **RUMO ↑** (a direção do voo fica para cima e o mapa gira — leaflet-rotate). A tela fica sempre acesa (Wake Lock) e o mapa segue a aeronave (arrastar pausa; "Seguir" retoma). Requer HTTPS + permissão de localização no dispositivo; rumo e distâncias são verdadeiros (GPS), sem correção magnética. Em dev, o botão **SIM** simula um voo da base ao alvo na velocidade de cruzeiro. Apoio à consciência situacional — não substitui instrumentos nem cartas aeronáuticas.

**Rastreamento ao vivo pela regulação**: enquanto o modo navegação está aberto, o tablet reporta a posição ao servidor (~5 s, rota `/api/aircraft/position`, upsert de uma linha por aeronave). O mapa da regulação consulta a cada 10 s e mostra o GOA como uma seta ciano apontando o rumo, com rastro do trajeto e tooltip (velocidade, horário, quem reporta). Se o dado parar de chegar (pouso, tablet fechado, sem sinal de celular), o marcador some sozinho após 90 s.

## Bot da missão (Telegram)

Botão **Grupo da missão** no card Registro: salva o caso e o bot posta no grupo do Telegram (solicitante + médico da ambulância + médico do heli + pilotos) — tudo **determinístico**, sem IA:

- **Briefing** enxuto: caso, score/recomendação, cena e **ponto de encontro com link do Maps + coordenadas DDM**, destino (com transbordo se houver) e tempos estimados;
- **Preparação do ponto de encontro** (4 itens) com botão "✅ LZ SEGURA";
- **Cobrança da passagem do caso** entre médicos (peso, IOT, acessos, medicações) com botão "✅ Passagem feita";
- **Eco de cada horário** marcado no acompanhamento da missão (com autor; correções saem como "(corrigido)");
- **Avisos de deslocamento** alimentados pelo rastreamento: a cada 5 min em voo ("X km do encontro, ETE ~Y min") e um único alerta de **~2 min** ("LZ pronta e isolada?");
- **Encerramento** com a cronologia completa quando alguém marca "Paciente acolhido na unidade".

Setup: criar o bot no @BotFather, definir `TELEGRAM_BOT_TOKEN` e `BOT_LINK_CODE` no `.env.production` do servidor, adicionar o bot ao grupo e enviar `/vincular <código>`. Sem token, o servidor roda em **dry-run** (mensagens só no log). Comando `/caso` no grupo repete o briefing da missão ativa.

**Menu de comandos.** Os comandos são registrados no Telegram (`setMyCommands`) quando o serviço sobe, então aparecem sozinhos no menu **/** do campo de digitação — com escopos separados: o grupo da operação vê só o que se usa em missão, e `/vincular` (instalação) fica na conversa privada, para ninguém rebobinar o vínculo do grupo no meio de um acionamento. O briefing e o `/ajuda` trazem um menu de botões com as mesmas ações.

| Comando | O que faz |
|---|---|
| `/caso` | briefing da missão ativa |
| `/tempos` | horários já marcados e qual é o próximo marco |
| `/goa` | onde a aeronave está agora, distância e ETE do ponto de encontro |
| `/lz` | checklist do ponto de encontro + coordenadas, com o botão "LZ SEGURA" |
| `/passagem` | cobra a passagem do caso, com o botão "Passagem feita" |
| `/ajuda` | menu do bot |

Sem missão ativa todos respondem que não há missão em vez de inventar dados — é o estado do grupo na maior parte do tempo. `/goa` distingue os três estados do rastreamento (nunca reportou · sinal velho · em voo). Coberto por `node server/scripts/test-menu.js`.

**Uma instância por token.** Dois servidores rodando a API com o mesmo `TELEGRAM_BOT_TOKEN` derrubam o long polling um do outro (`409 Conflict`) e o bot fica mudo. Ao migrar de servidor, desative o serviço antigo e remova o token do `.env` dele antes de subir o novo.

**Missão fantasma — o bot nunca fala de um caso velho.** A missão só sairia de "ativa" quando alguém marca o último marco (hoje *Paciente acolhido*; antes *Aeronave liberada*), e no plantão isso falha (fim de turno, aba fechada, missão abortada): a missão ficava ativa para sempre e dias depois o bot voltava a falar dela. Três defesas independentes, em `server/src/telegram.js`:

1. **TTL na consulta** — fora da janela (`MISSION_TTL_HOURS`, padrão 12 h) o bot se cala, mesmo que nenhuma varredura tenha rodado;
2. **varredura** a cada 15 min (e no boot, e no `migrate.js`) encerra em silêncio as missões órfãs, para não persistirem;
3. **acionar uma missão nova encerra as anteriores** — o GOA é uma aeronave só.

Ainda há um teto de **250 km** entre a aeronave e o ponto de encontro: mais que isso não é esta missão e o ETE não sai. Regressão coberta por `node server/scripts/test-missao.js` (roda contra o banco de dev, em dry-run).

## Acionamento pelo site → aviso no WhatsApp (bot do chip da regulação)

Quem cai em **goa.mnrs.com.br** sem login vê a tela **Acionar GOA** (central, médico, contato, tipo, local, pino no mapa). Ao tocar em **Acionar**, o pedido é gravado no servidor (`POST /api/acionamentos`, tabela `acionamento`) e o **chip da regulação**, pareado ao servidor como dispositivo conectado do WhatsApp, avisa na hora:

- o **grupo vinculado** (regulação + GOA), e
- os **plantonistas no privado** (lista editável no painel; na primeira instalação já vem com Caio e Felipe Carneiro).

O aviso traz número do pedido, hora, central, médico com o telefone em link `wa.me`, tipo (com subtipo/ictus), local e link do Maps quando há pino. **Sem dado de paciente.** A tela mostra se o aviso chegou; se o bot estiver fora do ar (ou o servidor), ela devolve o plano B de sempre: abrir o WhatsApp da própria pessoa com o texto pronto para o número da regulação. Rota pública com limite por IP e global (5 por 10 min / 40 por hora) para ninguém inundar o grupo. A equipe logada lista o histórico em `GET /api/acionamentos`.

> Antes, "Acionar" só abria o WhatsApp de quem preenchia, com o texto pronto para **um** número (o de Felipe) — era por isso que o aviso chegava só no privado dele, enviado do celular do solicitante, e nada ficava registrado.

**Setup (uma vez, pelo admin, em Config → WhatsApp):**

1. Digite o número do chip e toque em **gerar código** (ou **QR code**). No celular do chip: WhatsApp → **Dispositivos conectados** → **Conectar dispositivo** → **Conectar com número de telefone** → digite o código. O painel passa a "Conectado" sozinho.
2. Adicione o chip ao grupo da regulação e qualquer pessoa manda no grupo: **`/vincular <código>`** (o código é o `BOT_LINK_CODE` do servidor, o mesmo do Telegram; o painel mostra a mensagem pronta com botão copiar). O bot responde "✅ Grupo ligado ao SkyRescue".
3. Plantonistas: inclua/remova pelo painel, ou a própria pessoa manda `/vincular <código>` no privado do chip e entra sozinha.
4. **Enviar mensagem de teste** confirma que chega a todos.

A sessão fica em `server/.wa-auth/` (ou `WA_AUTH_DIR`), fora do git e do `rsync --delete` do deploy, então sobrevive a deploy e restart. `WHATSAPP_DISABLED=1` desliga o bot (dev). O celular do chip precisa continuar ligado, com internet e WhatsApp instalado — o servidor é um "WhatsApp Web" dele. **Uma sessão por chip**: outro servidor pareado no mesmo chip derruba este (o painel acusa "outra instância assumiu"). Usa a biblioteca Baileys (WhatsApp Web não oficial): vale para o volume de um plantão; não use o chip para disparo em massa, que é o que leva a bloqueio. Testes sem chip: `node server/scripts/test-whatsapp.js` (socket falso, banco de dev).

## Pontos de pouso da comunidade

Usuários logados podem sugerir locais onde a equipe já pousou (campo de futebol, praça, pátio de prefeitura…) pelo botão **Comunidade** no mapa: clica-se no local (coordenadas ajustáveis à mão no formulário) e a sugestão aparece para todos como um **H âmbar tracejado** — deixando claro que foi adicionada por usuário e ainda não validada. Quando um **admin valida**, o ponto assume a cor padrão da base, passa a integrar o ranking de **áreas de pouso** perto da ocorrência (badge "Validada — pouso de rotina") e leva junto a observação operacional de quem sugeriu. Pontos rejeitados saem do mapa (o autor e o admin ainda os veem na lista). Cada ponto aceita **fotos do local** (seção seguinte). Não são helipontos homologados: reconhecimento visual pelo piloto continua obrigatório.

## Fotos do ponto de pouso — "como o local é"

**Qualquer ponto de pouso do mapa aceita foto**: heliponto ANAC do catálogo, heliponto de hospital, heliponto de apoio, ponto da comunidade e as áreas candidatas a LZ da ocorrência. Quem já pousou fotografa; quem for pousar depois vê o terreno antes de chegar.

**Um toque no marcador** abre o local com as fotos e o botão de anexar — em qualquer modo do mapa, sem precisar sair do "Marcar LZ" ou do "Comunidade" (o clique no marcador nunca chegaria ao mapa mesmo). Marcadores que já têm foto ganham um **selo de câmera**, então dá para saber olhando o mapa onde existe registro visual. No celular o botão abre a câmera traseira direto (`capture="environment"`). Também dá para anexar pela lista em **Comunidade**, e logo após cadastrar um ponto novo o app já oferece a câmera — é o momento em que a equipe ainda está no local.

Qualquer usuário logado anexa (até **12 fotos por ponto**, com legenda opcional do tipo "aproximação pelo norte, fios na cerca"); excluir, só quem enviou ou o admin.

A imagem é **reduzida no próprio navegador** antes de subir (lado maior 1280 px, JPEG recomprimido até <500 kB — ver [`src/lib/photo.js`](src/lib/photo.js)): cabe no limite padrão de corpo do nginx sem mudar a configuração do servidor e economiza dado do 4G a bordo. Os bytes ficam no Postgres (`lz_photo`), então entram no backup do banco e sobrevivem ao deploy, que faz `rsync --delete` em `server/`.

Cada foto é presa ao ponto pelo mesmo identificador que o app já usa nos candidatos a LZ — `cat/SBSV` (ANAC), `hosp/hge`, `pad/iml`, `com/12` (comunidade), `way/123` (OSM) — o que permite fotografar pontos que não moram no banco, como os do catálogo ANAC. A API aceita só JPEG/WebP/PNG (SVG é recusado — vetor de XSS) e serve as imagens autenticadas em `/api/lz-photos/:id`. `GET /api/lz-photos/counts` traz a contagem de todos os pontos numa chamada só, que é o que alimenta os selos do mapa sem uma requisição por marcador.

> As fotos são referência da equipe e envelhecem (obra, cerca nova, mato alto) — reconhecimento visual pelo piloto continua obrigatório. Não fotografe pacientes nem nada que identifique a vítima (LGPD).

## Estatísticas e diagnóstico dos horários

Botão **Estatísticas** na barra (tela `#stats`, qualquer login): números das ocorrências registradas para apresentar o serviço — missão típica (mediana de cada etapa, do acionamento ao paciente acolhido), tempo real × estimativa aérea e terrestre gravada na decisão, tipo de ocorrência, tempo por tipo, faixa da pontuação, critérios, destino, município, distância da base, mês, dia da semana, hora, como os horários foram registrados e os pedidos pela tela "Acionar GOA". Dados de `GET /api/stats` (sem ficha do paciente nem texto livre); contas em `src/lib/stats.js`.

Nem todo horário gravado é o horário do evento. O **Diagnóstico dos dados** marca, caso a caso: marcos tocados com menos de 1 min entre si (hora do clique no fim da missão), marcados dias depois do acionamento, fora de ordem, e marcos faltando. Esses horários ficam fora das contas de tempo — cada etapa só usa o intervalo com as duas pontas confiáveis e dentro de um teto plausível. Caso de teste ou duplicado pode ser desmarcado em "Conta" (vale só no aparelho). Regras cobertas por `node scripts/test-stats.js`.

## Escala dos internos

Botão **Escala** na barra (tela `#escala`): a semana dos internos de medicina, de segunda a domingo, com os turnos **Diurno**, **Manhã** e **Tarde**. O **admin** aloca: em cada turno de cada dia escolhe o interno em "+ interno" e tira com o ×. O **interno** consulta e cumpre, sem editar: vê a semana com o próprio nome em destaque e a lista dos próximos plantões dele. O gestor também só consulta; regulador e operador que não são internos não veem a tela. É só o acompanhamento: não há troca, confirmação nem registro de presença.

Interno é o usuário marcado com `acesso_portal` (o mesmo que libera o Painel do portal — `node scripts/acesso-portal.js <usuário> on`). Só internos ativos entram na lista de quem pode ser alocado. "Diurno" ocupa o dia inteiro: o mesmo interno não fica em Diurno e Manhã/Tarde no mesmo dia (Manhã + Tarde pode). O servidor confere tudo (`/api/escala`, tabela `escala_interno`); regras cobertas por `node server/scripts/test-escala.js`.

## Origem do caso: SAMU, CER ou PULSAR

No card **Local da ocorrência** um seletor diz de onde veio o acionamento: **SAMU 192** (ocorrência primária, o padrão), **CER** (Central Estadual de Regulação, que aciona o GOA para uma unidade do interior — com campos para o nº da solicitação e a unidade solicitante) ou **PULSAR** (IAM com supra). Fica em `snapshot.origemCaso` (+ `snapshot.cer`, `snapshot.pulsar`), aparece como selo na lista de casos, no PDF e no briefing do Telegram. Caso antigo, sem o campo, é SAMU. Rótulos em `src/lib/origem-caso.js`.

No caso da **CER**, o terrestre é a ambulância da própria unidade solicitante (0 min até a cena; as USAs viram botões) e o tempo terrestre soma o **acionamento pela CER** — 1 h por padrão, informado pela CER (acionar, a equipe responder e sair da base), ajustável no caso (`snapshot.cer.acionamento`). Aparece listrado na barra do terrestre, na tabela de trechos e no PDF; o fator de trânsito continua.

A tela do **PULSAR** agora também abre caso: **Abrir caso PULSAR** leva o município (ou o ponto marcado), o hospital, o tempo da ambulância e a decolagem para um caso novo, com origem PULSAR e o critério "IAM com supra de ST" marcado. Nesse caso a estrada sai sem o fator de trânsito de Salvador, como na própria tela do PULSAR, para os números baterem.

## Centros de referência do interior

Lista passada pela regulação em 17/12/2026, em `src/lib/referencias.js` (fonte única no front): por cidade, cada hospital com **trombolítico**, **TC** e **hemodinâmica** (24 h, com restrição de dias ou inoperante) — Camaçari (HGC; HAN, em Salvador, para hemodinâmica), Jequié (HGPV), Teixeira de Freitas (HECB), Porto Seguro (HRLEM; AMES), Irecê (HRMDS), Jacobina (HRVG), Alagoinhas (HRDB; HELN) e Ribeira do Pombal (HGST). Entram na lista de hospitais da Config, no seletor de destino agrupados por cidade, nos atalhos "Centros de referência por cidade" (botões com T/TC/H), na decolagem fora da base (a aeronave que pousou em Jequié sai de lá) e na tela do PULSAR. O que cada um oferece é lido do módulo, não da Config do aparelho. **AMES** foi posto no Hospital Ames de Eunápolis (OpenStreetMap) e o **HELN** tem posição aproximada: confirmar.

## Mapa: alcance de 125 e 300 km e pinos com nome

Os dois mapas (operação e PULSAR) desenham anéis de **125 km** (verde) e **300 km** (âmbar), quase transparentes, em volta de **onde a aeronave decola** — a base ou a decolagem escolhida no caso (no PULSAR, "Aeronave sai de"). Botão **◎ Alcance** liga/desliga e **⤢ 300 km** enquadra o anel maior. Cada centro de referência tem pino com a **cidade em caixa alta e a sigla** escritas (e os recursos T/TC/H); de perto (zoom ≥ 9) aparece o nome inteiro do hospital. Código em `src/lib/mapa-ref.js`.

## Comparativo de destinos

Em **Destino e operação** (e no PULSAR, "Comparar destinos"): o mesmo paciente levado a um ou outro hospital, aéreo × terrestre lado a lado, com quanto o aéreo ganha e aviso de autonomia. Entram o destino atual, os outros da mesma referência (HGC × HAN, Dantas Bião × Litoral Norte), os compatíveis com o perfil clínico mais próximos (no PULSAR: a hemodinâmica e o trombolítico mais próximos) e os pedidos em "+ comparar com outro hospital". "usar" troca o destino. Rotas terrestres de cada hospital calculadas uma vez por ponto (`src/components/Comparativo.jsx`).

## Várias vítimas na mesma ocorrência

Card **Vítimas**: uma linha por vítima com rótulo curto (sem nome), cor da triagem (vermelho/amarelo/verde/preto), transporte (GOA, USA, USB, outro, não transportada, óbito no local) e destino (o do caso quando sobe no GOA). Fica em `snapshot.vitimas` — só dado operacional; lista vazia é caso de uma vítima. **Cada vítima tem a sua ficha do paciente**: a ficha continua uma por caso, e as vítimas 2–12 usam as mesmas chaves com prefixo (`v2.nome`, `v3.queixa`), então gravação por campo, caixa de saída offline, divergências e auditoria seguem iguais (whitelist em `server/src/patient-fields.js`). A ficha tem abas por vítima; o responsável pela regulação é do caso. Vítima levada pelo GOA cobra a própria ficha nas pendências. Tirar uma vítima apaga a ficha dela. Coberto por `node scripts/test-vitimas-referencias.js`.

## PDF da operação

Botão **PDF da operação** (card Registro) abre a impressão com tudo marcado (preset "Operação completa"): origem do acionamento, ocorrência, **vítimas**, equipe, pontuação, tempos, **comparativo de destinos**, trechos, pouso, **croqui da operação** (mapa esquemático em vetor com decolagem, cena/LZ, pouso, hospital, centros de referência e os anéis de alcance), meteorologia, cronologia, intercorrências e a **ficha de cada vítima**. O relatório para o GOA leva vítimas, comparativo e croqui (nada de ficha).

## Primeiro uso — calibrar (5 min)

1. Arraste o marcador do helicóptero no mapa até a posição exata da base do GOA.
2. Ative **Ajustar posições** no mapa e arraste hospitais e helipontos para o lugar certo (ou edite lat/lon em **Config** — botão "buscar" geocodifica pelo endereço).
3. Em **Config**, confira quais hospitais têm heliponto próprio (Heli) e o heliponto de apoio de cada um.
4. Ajuste velocidade de cruzeiro, tempos fixos e fator de trânsito conforme a experiência real da equipe.
5. As bases SAMU de Salvador já vêm cadastradas com as coordenadas exatas de produção (mesmas do taxímetro-digital): o app calcula a rota terrestre base → ocorrência (Google Routes com trânsito; OSRM reserva) das 3 bases mais próximas e usa a melhor como ETA da ambulância — somado ao tempo de cena e à rota ocorrência → hospital, a comparação terrestre × aéreo sai completa sem digitar nada. Digitar um ETA manual substitui o cálculo; as bases são editáveis em **Config**.

A calibração (base, hospitais, tempos) fica no navegador do computador (localStorage). Já os **casos** são registrados no servidor, com o usuário que os criou.

## Rascunho: fechou, reabriu, está tudo lá

No plantão ninguém clica em "Salvar" antes de sair — o tablet dorme, a bateria acaba, a aba é fechada com o caso pela metade. Todo o estado do caso em edição (local, pontuação, gates, destino, marcos, observações) é espelhado no navegador a cada mudança e regravado **na hora** em que a aba some (`visibilitychange`/`pagehide` — no iOS o `beforeunload` não dispara). Ao reabrir, o caso volta sozinho, com uma faixa dizendo de quando é o rascunho e um botão para descartá-lo.

Cobre recarregar a página, fechar a aba, fechar o navegador, crash/queda de energia e aba descartada pelo sistema em segundo plano. O rascunho é **por usuário** (o computador da regulação é compartilhado: o rascunho de um plantonista não aparece para o próximo que logar) e expira em 36 h, para trabalho antigo não ressuscitar. Ele não substitui a gravação no servidor — continua sendo o "Salvar/Atualizar caso" que registra o caso para a equipe e para o bot; é rede de segurança contra perder o que foi digitado. Implementação em `src/lib/draft.js`.

## Aeronave e equipe do voo

Card **Aeronave e equipe** na tela Missão: prefixo da aeronave, comandante, copiloto, operador(es) aerotático(s), médico e enfermeiro de bordo — cada um com o registro (CANAC, CRM, COREN) — e "outros a bordo". As posições escolhem do **cadastro compartilhado** (tabela `crew_member`, `GET/POST/PUT/DELETE /api/crew`, qualquer login lê e escreve): ao digitar aparecem as sugestões e o registro vem junto; nome novo entra no cadastro com "+ cadastro". "Mesma equipe do caso X" repete a equipe de um caso das últimas 24 h.

O caso guarda uma **cópia** em `snapshot.crew` (não um id): corrigir ou apagar alguém do cadastro não reescreve missões passadas. Sai no PDF (seção "Aeronave e equipe", inclusa no Relatório p/ GOA), no resumo e no briefing do Telegram (sem registro profissional). Depois do acionamento, comandante e médico de bordo viram pendência de documentação. O antigo campo livre "Equipe de transporte" da ficha do paciente só aparece em fichas que já o tinham. Código: `src/lib/crew.js`, `src/components/Crew.jsx`.

## Decolagem fora da base (ocorrências emendadas)

Em **Destino e operação → Decolagem da aeronave** o regulador troca de onde a aeronave sai: base (padrão), hospital com heliponto (HS, Metropolitano…), heliponto de apoio, **posição atual do GOA** (GPS do modo navegação — acima de ~50 km/h conta como em voo e zera o acionamento → decolagem) ou um ponto marcado no mapa. O voo de ida passa a sair desse ponto; o retorno no fim da missão continua para a base. Se o caso anterior pousou no destino há menos de 3 h, o app sugere "Emendando com o caso X? Decolar de…" (lê `snapshot.landingPoint` e o horário de pouso pela lista de casos). Embarque da equipe SAMU em heliponto intermediário só vale saindo da base. A autonomia não conhece o voo anterior — o alerta pede para confirmar o combustível com o comandante. Fica em `snapshot.origin` (cópia de nome + coordenadas) e sincroniza entre as telas; sai no mapa (▲), no modo navegação, no PDF e no briefing. O marco "Decolagem da base" passou a se chamar **"Decolagem para a cena"**.

## LZ fixada

**🔒 Fixar LZ** (no mapa e no painel de áreas de pouso) congela a LZ em vigor em `snapshot.lzLock`: clique no mapa ou na lista não troca o ponto de encontro e o clique no mapa também não move a ocorrência (aparece um aviso de clique ignorado — vale também para o "fixar local" da cena). Mover a cena pela busca refaz a lista de candidatos, mas a LZ fixada continua; destravar a devolve como escolha comum (LZ manual, se saiu da lista). Sincroniza entre as telas. Código: `src/lib/origem.js`.

## Ficha do paciente (prontuário)

Preenchida durante a ocorrência e exportada como HTML → PDF, assinável no gov.br. É **do caso**, não do aparelho: fica no servidor (tabela `case_patient`) e sincroniza ao vivo, então o que o médico acrescenta no celular aparece para quem está na regulação, e reabrir o caso em qualquer aparelho traz a ficha de volta.

Contém dado identificável de paciente, e por isso é a única parte do sistema que contém:

- **Tabela própria**, fora de `cases.snapshot` — o snapshot alimenta o briefing do Telegram, a listagem e o relatório, onde PII vazaria por construção. No poll de 5 s viaja só o carimbo de tempo (`patientAt`); o conteúdo só sai para quem pede `/api/cases/:id/patient`.
- **Gravação por campo** (merge no servidor, com a linha travada): duas pessoas preenchendo partes diferentes da ficha não apagam o campo uma da outra. Uma alteração remota nunca sobrescreve edição local ainda não gravada.
- **Auditoria de leitura e escrita** em `case_audit` (`patient_read` / `patient_write`), coalescida por usuário a cada 5 min.
- **Retenção**: a ficha vive e morre com o caso (`ON DELETE CASCADE`).
- **Espelho offline** no navegador (`src/lib/patient.js`), por usuário e por caso: em voo com 4G ruim é ele que segura o que foi digitado até a rede voltar.

Como é guardada em texto no Postgres, **backups e dumps deste banco contêm dado de paciente identificado** — tratar as cópias com o mesmo cuidado do banco de produção.

## Sem rede (offline)

O app abre, cria caso, preenche a ficha e marca horários sem conexão; tudo sobe sozinho quando a rede volta.

- **Abrir sem rede:** `public/sw.js` (service worker) guarda a casca do app — rede primeiro, cópia guardada só quando a rede falha ou não responde em 4 s. É publicado ao lado do `index.html`. Sem rede o app entra com o último usuário autenticado no aparelho; nada sobe antes de `/api/auth/me` confirmar a sessão.
- **Caixa de saída:** `src/lib/outbox.js` (IndexedDB). Criação de caso, ficha e horários entram numa fila única, com `opId` para o servidor reconhecer reenvio. Caso criado sem rede usa id provisório (`tmp-…`) até o servidor devolver o real. O indicador na barra mostra `offline` / `N itens a enviar` / `sincronizado`.
- **Divergência:** se o mesmo campo da ficha foi mudado no servidor e num aparelho sem rede, nenhum valor é sobrescrito: o campo fica com o do servidor e a tela do caso mostra "N divergências no prontuário" para alguém da equipe escolher, campo a campo (fica em `case_audit`). O PDF sai com aviso enquanto houver divergência pendente. Regras no servidor: `server/src/patient-merge.js`.
- **Sem rede não há:** mapa, meteorologia/METAR, rotas, lista de casos, acionamento do grupo.
- Teste da caixa de saída contra API de desenvolvimento: `node scripts/test-outbox.js` (ver cabeçalho do arquivo).

## Fluxo de uso na regulação

1. **Local** — busque o endereço/rodovia ou clique no mapa.
2. **Pontuação** — marque os critérios; os itens AUTO (tempo) se calculam sozinhos. A faixa no topo mostra a recomendação em tempo real.
3. **Condições (gates)** — meteorologia, janela diurna, LZ e autonomia são avaliados automaticamente; aeronave/equipe/segurança são manuais. Qualquer impeditivo bloqueia a recomendação.
4. **Operação** — destino, heliponto de desembarque, áreas de pouso perto da cena (campos de futebol, estádios, gramados, praias — com dimensões e obstáculos do OSM), tempos comparados e acompanhamento por marcos.

## Fontes de dados (gratuitas, chamadas do navegador)

| Dado | Fonte |
|---|---|
| Geocodificação | Nominatim / OpenStreetMap |
| Meteorologia | Open-Meteo (+ METAR SBSV via aviationweather.gov, melhor esforço) |
| Rota terrestre | OSRM (servidor demo, sem trânsito em tempo real) |
| Áreas de pouso e obstáculos | Overpass / OpenStreetMap |
| Mapa | CARTO dark (tiles) © OpenStreetMap © CARTO |

## Avisos importantes

- Ferramenta de **apoio à decisão** — não substitui o julgamento do médico regulador nem a decisão final do comandante da aeronave.
- Meteorologia e áreas de pouso são **indicativas**; reconhecimento visual pelo piloto é obrigatório e a fonte meteorológica oficial é a REDEMET.
- Dados pessoais de paciente **só na Ficha do paciente** (prontuário), que tem tabela própria, acesso restrito à equipe autorizada e todo acesso registrado em auditoria. Fora dela — identificador do caso, observações da regulação, nome do ponto de pouso — use identificadores, nunca dado identificável (LGPD).
- Servidores públicos (OSRM demo, Overpass) têm limites de uso — adequados para piloto/validação; para produção, ver `ESPECIFICACAO.md` (roadmap).

Especificação completa do sistema (para evoluir com desenvolvedor ou IA): **`ESPECIFICACAO.md`**.
