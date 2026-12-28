# skyrescue-api

API de **autenticação** e **registro de casos** do SkyRescue. Node + Express + PostgreSQL, sem framework pesado. Roda no servidor **magalu** dos apps irmãos, como serviço systemd (`skyrescue-api.service`, código em `/home/ubuntu/skyrescue/server`, env em `server/.env`), atrás do nginx (`goa.mnrs.com.br` faz proxy de `/api` → `127.0.0.1:3012`).

## Arquitetura

- **Auth:** senha com `crypto.scrypt` (nativo, sem dependência C), sessão em cookie httpOnly (`sky_sess`) com token cujo hash SHA-256 fica na tabela `sessions`. TTL padrão 12h.
- **Casos:** registro compartilhado — todo usuário autenticado vê todos os casos, cada um com autoria (`created_by`) e trilha em `case_audit`. O snapshot completo do app vai em `cases.snapshot` (jsonb); colunas promovidas (score, local, tempos…) servem à listagem/relatório.
- **Perfis:** `admin` (gerencia usuários e o WhatsApp), `gestor` (conta interna de configuração: valida pontos de pouso e mantém os contatos das centrais SAMU — sem usuários nem WhatsApp), `regulador`, `operador`.
- **Perfil `simulador`** (ex.: conta `pulsar`): abre só a tela de simulação (`src/components/Simulador.jsx`) — local, decolagem, destino, mapa, tempos aéreo × terrestre, meteorologia, áreas de pouso e alertas, tudo calculado no navegador. Sem critérios, ficha, casos, acionamentos, estatísticas, equipe, escala, contatos nem posição da aeronave; nada é gravado e o Telegram nunca é acionado. A trava é no servidor: `simuladorGate` (`src/auth.js`) responde 403 a toda rota fora de `SIMULADOR_PODE` (login, logout, `/auth/me`, health, expand-url e a rede do PULSAR) — rota nova já nasce fechada para ele. Sem troca de senha (conta compartilhada; quem troca é o admin).
- **Inscrições do COSM 2:** o formulário público (`?curso=cosm2`) grava em `cosm2_inscricoes` (vale o primeiro envio de cada CPF). Só o `admin` lê: tela `#inscricoes` (`GET /api/cosm2/inscricoes`), com busca, filtros, ficha e HTML para imprimir ou salvar em PDF (relação sem CPF, ou fichas completas), e a planilha em `GET /api/cosm2/inscricoes.csv`. Nada fica guardado no aparelho.
- **PULSAR** (IAM com supra, Bahia): botão em todas as telas logadas, inclusive a de simulação. A tela (`src/components/Pulsar.jsx`) pergunta só o município do paciente e compara o aéreo (base GOA → município → hospital de referência) com a ambulância que sai do polo da região (maior cidade da região de saúde, Censo 2022) até o mesmo hospital. `GET /api/pulsar` devolve as tabelas `pulsar_municipio` e `pulsar_hospital`, que o migrate reescreve a cada deploy a partir de `db/pulsar-municipios-ba.json` (IBGE + regiões de saúde do DATASUS) e `db/pulsar-referencias.json` (a lista do protocolo: hospitais, municípios de cada um e polos fora do padrão). Corrigir a lista = editar o arquivo; `node scripts/test-pulsar.js` (na raiz, roda no CI) recusa grafia de município que não existe, hospital sem coordenada e município em dois hospitais. As cidades da lista têm a estrada **pré-calculada** (`db/pulsar-rotas.json` → tabela `pulsar_rota`; gerar com `node scripts/pulsar-rotas.js` na raiz sempre que a lista ganhar cidade — o teste acusa se faltar) e, quando o mapa da SESAB traz, o tempo oficial da unidade até a referência (`tabelaSesab` na lista): a tela não chama serviço de rota para elas. O aparelho guarda a rede e manda `?v=<versão>`; sem mudança, a API responde só `{ igual: true }`.

## Variáveis de ambiente (`server/.env`, só no servidor)

```
DATABASE_URL=postgres://skyrescue:SENHA@127.0.0.1:5432/skyrescue
SESSION_TTL_HOURS=12
SEED_ADMIN_USER=goa.samu     # usado só na 1ª migration (quando não há usuários)
SEED_ADMIN_PASS=samu@192
ANTHROPIC_API_KEY=           # opcional: botão "Sugerir critérios pela história (IA)" no checklist
IA_MODEL=claude-sonnet-5     # opcional: modelo da sugestão
TELEGRAM_BOT_TOKEN=...       # bot da missão (sem ele: dry-run)
BOT_LINK_CODE=...            # código do /vincular — Telegram E WhatsApp
# bot do WhatsApp (chip da regulação, pareado em Config → WhatsApp):
# WA_AUTH_DIR=/home/ubuntu/skyrescue/server/.wa-auth   # sessão (padrão); fora do rsync do deploy
# WHATSAPP_DISABLED=1                                   # desliga o bot (dev)
# WA_LOG_LEVEL=error                                    # log interno do Baileys
GOA_FEDERACAO_SECRET=...     # passagem para o Painel do portal mnrs.com.br (mesmo valor no porteiro); sem ela, o botão "Painel" some
# PORTAL_URL=https://mnrs.com.br                        # padrão
```

### Internos: Painel do portal sem segunda senha

Usuário marcado com `acesso_portal` vê o botão **Painel** na barra: abre, numa
aba nova, o Painel do portal mnrs.com.br (Tabela, Destino, Giro, Quadro)
**só leitura**, de qualquer lugar, sem segunda senha. A Mesa operacional do
plantões não faz parte. `GET /api/auth/portal`
assina um handoff de 60 s (`server/src/portal.js`) e o porteiro do mnrs.com.br
cria/acha a conta `interno` vinculada a este usuário no plantões. Contrato e
regras no plantões: `docs/internos-goa.md`.

```bash
node scripts/acesso-portal.js joao.silva on    # libera (off retira)
node scripts/acesso-portal.js --listar
```

Ou `PATCH /api/users/:id` com `{"acesso_portal": true}`. Retirar a marca para
o botão; a conta do plantões é suspensa por lá (`/admin/acessos`).

A mesma marca define quem é interno na **Escala dos internos** (`/api/escala`):
só usuário marcado e ativo pode ser alocado pelo admin e enxerga a escala.
O botão Escala não depende do `GOA_FEDERACAO_SECRET` (`interno` no `/auth/me`).

A sessão do WhatsApp (`.wa-auth/`) são as chaves do chip: trate como segredo, não versione, e apague-a ao desativar o servidor (ou toque em **desconectar** no painel, que também remove o dispositivo no celular).

## Banco (criado uma vez no servidor)

```sql
CREATE ROLE skyrescue LOGIN PASSWORD '...';
CREATE DATABASE skyrescue OWNER skyrescue;
```

`npm run migrate` aplica `db/schema.sql` (idempotente) e cria o admin inicial se a tabela `users` estiver vazia.

## Criar / gerenciar usuários

Pelo CLI no servidor (`cd /home/ubuntu/skyrescue/server`):

```bash
set -a; . ./.env; set +a
node scripts/create-user.js joao.silva 'senhaForte' regulador "Dr. João Silva"
node scripts/create-user.js pulsar 'Frase-Forte-00' simulador "Pulsar (simulação)"
```

Testes do perfil de simulação: `node scripts/test-simulador-gate.js` (unidade, sem banco; roda no CI) e
`BASE=http://127.0.0.1:PORTA DATABASE_URL=postgres://…/skyrescue_test node scripts/test-simulador.js`
(ponta a ponta: chama TODAS as rotas de `index.js` logado como simulador; só banco `_dev`/`_test`).

Ou pela API (autenticado como `admin`): `POST /api/users`, `GET /api/users`, `PATCH /api/users/:id`.

## Endpoints

| Método | Rota | Descrição |
|---|---|---|
| POST | `/api/auth/login` | login → seta cookie de sessão |
| POST | `/api/auth/logout` | encerra a sessão |
| GET | `/api/auth/me` | usuário atual (401 se não logado) |
| GET | `/api/auth/portal` | interno com `acesso_portal`: 302 para o porteiro do mnrs.com.br com handoff de 60 s (`?proximo=tabela`) |
| POST | `/api/auth/password` | troca a própria senha |
| GET | `/api/cases` | lista casos (todos, com autoria) |
| GET | `/api/cases/:id` | caso completo (snapshot) |
| POST | `/api/cases` | registra caso (`opId` opcional: repetir o mesmo devolve o caso já criado) |
| PUT | `/api/cases/:id` | atualiza caso |
| DELETE | `/api/cases/:id` | exclui caso (auditado) |
| GET | `/api/cases/:id/patient` | ficha do paciente + `version` (auditado) |
| PATCH | `/api/cases/:id/patient` | grava a ficha por campo. `{fields}` (formato antigo) ou `{changes, base, baseVersion, opId, clientTs}`: fusão de três pontas — campo mudado nos dois lados para valores diferentes não entra e vira divergência |
| GET | `/api/cases/:id/patient/conflicts` | divergências pendentes da ficha (PII; auditado) |
| POST | `/api/cases/:id/patient/conflicts/:cid/resolve` | `{chosen: 'server'｜'client'}` — qualquer usuário autenticado; grava em `case_audit` |
| GET | `/api/escala?de=AAAA-MM-DD&ate=AAAA-MM-DD` | escala dos internos no período (máx. 62 dias): admin, gestor e internos (`acesso_portal`). Admin recebe também `internos` (quem pode alocar); interno recebe `proximos` (os plantões dele a partir de hoje) |
| POST | `/api/escala` | admin: `{dia, turno: 'diurno'｜'manha'｜'tarde', user_id}` — só interno ativo; mesmo turno ou Diurno somado a outro turno no dia → 409 |
| DELETE | `/api/escala/:id` | admin: tira o interno do turno |
| GET/POST/PATCH | `/api/users…` | admin de usuários (perfil admin) |
| POST | `/api/acionamentos` | **público** (tela Acionar GOA): grava o pedido e o bot do WhatsApp avisa; limite por IP/global |
| GET | `/api/acionamentos` | histórico dos pedidos do site (autenticado) |
| GET | `/api/stats` | uma linha por caso para a tela Estatísticas (horários, tipo, destino, estimativas; sem ficha nem texto livre) + pedidos do site (autenticado) |
| GET | `/api/whatsapp/status` | admin: estado do bot, código/QR de pareamento, grupo, plantonistas |
| POST | `/api/whatsapp/pair` | admin: gera código de pareamento (`{phone}`) ou QR (sem phone) |
| POST | `/api/whatsapp/logout` | admin: desconecta o chip e apaga a sessão |
| POST | `/api/whatsapp/test` | admin: mensagem de teste ao grupo e aos plantonistas |
| POST/PATCH/DELETE | `/api/whatsapp/recipients…` | admin: plantonistas que recebem no privado |
| DELETE | `/api/whatsapp/group` | admin: desvincula o grupo |
| GET | `/api/health` | status + conexão ao banco |

## Sincronização offline da ficha

O app funciona sem rede e sobe tudo depois (caixa de saída no aparelho, ver
`src/lib/outbox.js`). O servidor garante que nada é sobrescrito em silêncio:
`case_patient.version` sobe a cada gravação; o aparelho manda a versão e os
valores que via (`base`); `src/patient-merge.js` decide campo a campo. Disputa
vai para `case_patient_conflict` e espera um usuário escolher. Os valores em
disputa são PII: só saem pelas rotas `/patient…`; o poll (`/live`) leva só a
contagem (`patientConflicts`).

```bash
node scripts/test-patient-merge.js     # unidade, sem banco
# integração, contra API de desenvolvimento (nunca produção):
BASE=http://127.0.0.1:PORTA TEST_USER=... TEST_PASS=... node scripts/test-ficha-offline.js
```

## Operação (systemd)

```bash
sudo systemctl status skyrescue-api
sudo journalctl -u skyrescue-api -f
sudo systemctl restart skyrescue-api
```

O deploy é automático: o GitHub Actions (`.github/workflows/deploy.yml`) testa e move a branch `live`, e o auto-promote do próprio servidor roda `scripts/deploy-magalu.sh` (ver o README da raiz): rsync local do `server/`, `npm ci` (só se o lockfile mudou), `migrate`, `systemctl restart` e healthcheck de `/api/health`, com rollback se falhar. O `server/.env` e o `node_modules/` ficam apenas no servidor (não são versionados nem sobrescritos).
