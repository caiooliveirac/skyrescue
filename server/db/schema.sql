-- ============================================================
-- SkyRescue — schema de auth + registro de casos (PostgreSQL 16)
-- Idempotente: pode rodar várias vezes (migrate.js aplica no boot).
-- ============================================================

-- ---------- usuários ----------
CREATE TABLE IF NOT EXISTS users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username      TEXT        NOT NULL UNIQUE,
  password_hash TEXT        NOT NULL,            -- formato scrypt: N:r:p:salt:hash (hex)
  full_name     TEXT,
  role          TEXT        NOT NULL DEFAULT 'regulador'
                            CHECK (role IN ('admin', 'gestor', 'regulador', 'operador')),
  active        BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

-- 'gestor': conta interna de configuração — valida pontos de pouso e mantém
-- os contatos das centrais SAMU, mas NÃO mexe em usuários nem no WhatsApp.
-- 'simulador': só a tela de simulação (distâncias e tempos); a API nega todo o
-- resto (simuladorGate em src/auth.js).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin', 'gestor', 'regulador', 'operador', 'simulador'));

-- interno(a) de medicina que abre a Mesa do plantões e o Painel pelo portal
-- mnrs.com.br sem segunda senha (server/src/portal.js). Marcado pelo admin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS acesso_portal BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------- sessões ----------
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT        PRIMARY KEY,           -- sha256(token) — o token cru só existe no cookie
  user_id     BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  user_agent  TEXT,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user_idx    ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

-- ---------- casos (registro de acionamento) ----------
CREATE TABLE IF NOT EXISTS cases (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_ref         TEXT,                         -- identificador informado (NÃO-PII)
  created_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- campos promovidos p/ listagem e relatório
  scene_label      TEXT,
  scene_lat        DOUBLE PRECISION,
  scene_lon        DOUBLE PRECISION,
  score_total      INTEGER,
  score_band       TEXT,
  recommendation   TEXT,
  hospital_name    TEXT,
  air_total_min    NUMERIC,
  ground_total_min NUMERIC,
  delta_min        NUMERIC,
  gates_ok         BOOLEAN,
  notes            TEXT,
  -- snapshot completo do app (fonte da verdade p/ reabrir o caso)
  snapshot         JSONB NOT NULL
);
-- qual ABA gravou por último. A tela ao vivo usa isto para não reaplicar em si
-- mesma o próprio eco (e entrar em ping-pong de gravações com as outras telas)
ALTER TABLE cases ADD COLUMN IF NOT EXISTS updated_by_client TEXT;
-- quem marcou cada horário da missão: {marco: {uid, by, at}}. Coluna própria,
-- fora do snapshot, porque o PUT grava o snapshot inteiro e apagaria a autoria.
ALTER TABLE cases ADD COLUMN IF NOT EXISTS events_by JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS cases_created_by_idx ON cases (created_by);
CREATE INDEX IF NOT EXISTS cases_created_at_idx ON cases (created_at DESC);
CREATE INDEX IF NOT EXISTS cases_ref_idx        ON cases (case_ref);
-- idempotência da criação: o aparelho que criou o caso sem rede reenvia o
-- mesmo POST até ter resposta; com o opId o servidor devolve o caso que já
-- existe em vez de criar outro.
ALTER TABLE cases ADD COLUMN IF NOT EXISTS client_op_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS cases_client_op_idx ON cases (client_op_id) WHERE client_op_id IS NOT NULL;

-- ---------- pontos de pouso sugeridos pela comunidade ----------
-- Usuário logado sugere um local onde a equipe já pousou (campo de futebol,
-- frente de prefeitura…). Nasce 'pendente' (marcador âmbar no mapa) e só
-- entra na base com a cor padrão quando um admin valida ('aprovado').
CREATE TABLE IF NOT EXISTS community_lz (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,                        -- observação operacional (acesso, obstáculos, histórico de pousos)
  municipio   TEXT,
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pendente'
              CHECK (status IN ('pendente', 'aprovado', 'rejeitado')),
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT
);
CREATE INDEX IF NOT EXISTS community_lz_status_idx ON community_lz (status);

-- ---------- fotos dos pontos de pouso ----------
-- "como o local é": quem já pousou fotografa e anexa ao ponto. A imagem chega
-- já reduzida pelo navegador (JPEG ~1280 px, <500 kB — abaixo do limite padrão
-- de corpo do nginx) e fica no próprio banco: entra no backup junto com o
-- resto e sobrevive ao deploy, que faz rsync --delete em server/.
-- Vale para QUALQUER ponto onde a aeronave pousa, não só os da comunidade:
-- point_ref usa o mesmo identificador que o app já dá aos candidatos a LZ —
-- 'cat/SBSV' (heliponto ANAC), 'com/12' (comunidade), 'hosp/hge', 'pad/iml',
-- 'way/123' (área do OpenStreetMap). Só 'com/*' existe como linha no banco;
-- por isso lz_id (com CASCADE) é preenchido nesse caso e nulo nos demais.
CREATE TABLE IF NOT EXISTS lz_photo (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lz_id      BIGINT NOT NULL REFERENCES community_lz(id) ON DELETE CASCADE,
  mime       TEXT   NOT NULL,               -- image/jpeg | image/webp | image/png
  bytes      BYTEA  NOT NULL,
  size_bytes INTEGER NOT NULL,
  width      INTEGER,
  height     INTEGER,
  caption    TEXT,                          -- ex.: "aproximação pelo norte, fios na cerca"
  taken_at   TIMESTAMPTZ,                   -- quando a foto foi tirada (informado pelo cliente)
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lz_photo_lz_idx ON lz_photo (lz_id, created_at);

-- generalização de lz_photo (as primeiras fotos nasceram só da comunidade)
ALTER TABLE lz_photo ADD COLUMN IF NOT EXISTS point_ref  TEXT;
ALTER TABLE lz_photo ADD COLUMN IF NOT EXISTS point_name TEXT;  -- nome no momento da foto (catálogo não está no banco)
UPDATE lz_photo SET point_ref = 'com/' || lz_id WHERE point_ref IS NULL AND lz_id IS NOT NULL;
ALTER TABLE lz_photo ALTER COLUMN lz_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS lz_photo_ref_idx ON lz_photo (point_ref, created_at);

-- ---------- posição da aeronave (rastreamento ao vivo) ----------
-- O modo navegação do piloto reporta a posição a cada ~5 s; a regulação
-- consulta e mostra o helicóptero no mapa. Uma linha por aeronave (upsert).
CREATE TABLE IF NOT EXISTS aircraft_position (
  aircraft_id TEXT PRIMARY KEY DEFAULT 'goa',
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  gs_kmh      REAL,                       -- groundspeed
  track       REAL,                       -- rumo verdadeiro (graus)
  acc_m       REAL,                       -- precisão do fix
  reported_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- bot despachante da missão (Telegram) ----------
-- Um grupo vinculado por instalação (linha única); uma missão ativa por
-- caso acionado no grupo, com controle das confirmações e da cadência
-- dos avisos de posição.
CREATE TABLE IF NOT EXISTS bot_chat (
  id        SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  chat_id   BIGINT NOT NULL,
  title     TEXT,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mission_chat (
  case_id          BIGINT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  chat_id          BIGINT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'encerrada')),
  created_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  handover_at      TIMESTAMPTZ,  -- passagem do caso confirmada no grupo
  handover_by      TEXT,
  lz_ready_at      TIMESTAMPTZ,  -- "LZ segura" confirmada no grupo
  lz_ready_by      TEXT,
  last_pos_post_at TIMESTAMPTZ,  -- cadência dos avisos de deslocamento
  near_alerted     BOOLEAN NOT NULL DEFAULT FALSE
);

-- ---------- acionamento público (tela "Acionar GOA") ----------
-- Pedido feito por quem cai no site SEM login (médico de outra central, equipe
-- da rua). Antes o formulário só abria o WhatsApp da pessoa com o texto pronto
-- — nada ficava registrado e o aviso ia para UM celular. Agora o pedido é
-- gravado aqui e o bot do WhatsApp (src/whatsapp.js) avisa o grupo e os
-- plantonistas. Sem dado de paciente: só a central, o médico que pede, o
-- contato dele e o local.
CREATE TABLE IF NOT EXISTS acionamento (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  central    TEXT NOT NULL,
  medico     TEXT NOT NULL,
  fone       TEXT NOT NULL,
  tipo       TEXT NOT NULL,
  detalhe    TEXT,                          -- subtipo do trauma / hora do ictus / texto livre
  local_txt  TEXT NOT NULL,
  lat        DOUBLE PRECISION,
  lon        DOUBLE PRECISION,
  pin_label  TEXT,                          -- endereço aproximado do pino no mapa
  ip         TEXT,
  -- resultado do aviso: 'ok' | 'parcial' | 'falhou' | 'desligado', e o
  -- detalhe por destinatário ({"group": true, "5571…": false, …})
  wa_status  TEXT,
  wa_detail  JSONB,
  wa_sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS acionamento_created_idx ON acionamento (created_at DESC);
-- Acionamento em duas etapas (2026-10-05): o primeiro aviso sai só com o
-- endereço confirmado; central/médico/telefone/tipo chegam na passagem
-- completa. `token` autoriza quem abriu o pedido (rota pública) a completá-lo;
-- `local_anterior` guarda o endereço do primeiro aviso quando ele é trocado.
ALTER TABLE acionamento ALTER COLUMN central DROP NOT NULL;
ALTER TABLE acionamento ALTER COLUMN medico DROP NOT NULL;
ALTER TABLE acionamento ALTER COLUMN fone DROP NOT NULL;
ALTER TABLE acionamento ALTER COLUMN tipo DROP NOT NULL;
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS token TEXT;
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS paciente_nome TEXT;   -- nome ou "Ignorado"
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS paciente_idade TEXT;  -- idade estimada ou "Ignorado"
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS local_anterior TEXT;
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS completo_at TIMESTAMPTZ;
ALTER TABLE acionamento ADD COLUMN IF NOT EXISTS revisoes INT NOT NULL DEFAULT 0;

-- ---------- bot do WhatsApp (chip da regulação) ----------
-- O chip fica pareado ao servidor como "dispositivo conectado" (a sessão em
-- si fica em disco, WA_AUTH_DIR — não no banco). Aqui mora só o que a equipe
-- configura: o grupo vinculado (linha única, como bot_chat do Telegram) e os
-- números que recebem o aviso no privado.
CREATE TABLE IF NOT EXISTS wa_chat (
  id        SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  jid       TEXT NOT NULL,                  -- 1203…@g.us
  title     TEXT,
  linked_by TEXT,                           -- quem mandou o /vincular
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wa_recipient (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phone      TEXT NOT NULL UNIQUE,          -- só dígitos, com DDI: 5571981619480
  name       TEXT,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- plantonistas que recebem o aviso no privado desde o primeiro deploy. Só
-- quando a tabela está vazia: a lista é editável em Config → WhatsApp, e um
-- número removido pelo admin não pode voltar no deploy seguinte.
INSERT INTO wa_recipient (phone, name)
SELECT v.phone, v.name
  FROM (VALUES ('5571981619480', 'Caio'), ('5571988161438', 'Felipe Carneiro')) AS v(phone, name)
 WHERE NOT EXISTS (SELECT 1 FROM wa_recipient);

-- ---------- ficha do paciente (prontuário) ----------
-- DADO IDENTIFICÁVEL DE PACIENTE. Fica em tabela PRÓPRIA, e não em `cases`
-- nem dentro de `cases.snapshot`, por um motivo concreto: o snapshot é copiado
-- para o briefing do Telegram (src/telegram.js), para a listagem de casos e
-- para o relatório exportado. PII ali vazaria por construção, sem ninguém
-- decidir nada. Aqui ela só sai por quem pede /api/cases/:id/patient.
--
-- Retenção: a ficha vive e morre com o caso (ON DELETE CASCADE). Não há
-- expurgo por tempo — descartar é ato explícito de quem apaga o caso.
--
-- Guardada em texto (JSONB), protegida por login, controle de acesso e
-- auditoria. Isto significa que backups e dumps deste banco contêm dado de
-- paciente identificado: onde eles forem parar herda essa sensibilidade.
CREATE TABLE IF NOT EXISTS case_patient (
  case_id           BIGINT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  data              JSONB       NOT NULL DEFAULT '{}'::jsonb,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_by_client TEXT
);
-- versão da ficha: sobe a cada gravação que muda conteúdo. O aparelho manda a
-- versão que tinha quando editou; se for outra, a fusão é campo a campo
-- (src/patient-merge.js). Ficha criada pelo PATCH nasce em 0 e vai a 1.
ALTER TABLE case_patient ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

-- Divergência de ficha: o aparelho que ficou sem rede e o servidor mudaram o
-- MESMO campo para valores diferentes. Nenhum dos dois é descartado: o campo
-- fica como está no servidor e a disputa espera um usuário autenticado
-- escolher. Os valores são PII — mesma fronteira de case_patient: só saem
-- pelas rotas /api/cases/:id/patient…, nunca no snapshot, no bot, na listagem
-- nem em log. No poll de 5 s viaja só a contagem de pendentes.
CREATE TABLE IF NOT EXISTS case_patient_conflict (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id        BIGINT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  field          TEXT NOT NULL,
  server_value   TEXT NOT NULL,                 -- como estava no servidor na hora
  client_value   TEXT NOT NULL,
  base_value     TEXT,                          -- como o aparelho via antes de editar
  server_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,  -- último a gravar a ficha
  server_at      TIMESTAMPTZ,
  client_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  client_ts      TIMESTAMPTZ,                   -- carimbo do aparelho
  op_id          TEXT,
  status         TEXT NOT NULL DEFAULT 'pendente',   -- 'pendente' | 'resolvido'
  chosen         TEXT,                               -- 'server' | 'client'
  resolved_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS case_patient_conflict_case_idx ON case_patient_conflict (case_id, status);
CREATE INDEX IF NOT EXISTS case_patient_conflict_op_idx ON case_patient_conflict (op_id);

-- envios de ficha já processados (idempotência): o aparelho reenvia o mesmo
-- opId até ter resposta. Só o identificador, nenhum conteúdo.
CREATE TABLE IF NOT EXISTS case_patient_op (
  op_id   TEXT PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- trilha de auditoria dos casos ----------
CREATE TABLE IF NOT EXISTS case_audit (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id  BIGINT,                               -- sem FK: preserva histórico após DELETE
  user_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- 'create' | 'update' | 'autosave' | 'delete' | 'patient_read' | 'patient_write'
  -- | 'patient_conflict' (divergência registrada) | 'patient_conflict_resolve'
  action   TEXT NOT NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  case_ref TEXT
);
CREATE INDEX IF NOT EXISTS case_audit_case_idx ON case_audit (case_id);

-- ---------- contatos das centrais SAMU ----------
-- Agenda de acionamento: qual central, quem atende e o telefone. Qualquer
-- pessoa logada consulta; admin e gestor mantêm.
CREATE TABLE IF NOT EXISTS samu_contact (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  samu       TEXT NOT NULL,                 -- ex.: 'SAMU Feira de Santana'
  person     TEXT,                          -- nome de quem atende
  phone      TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- cadastro de aeronaves e tripulantes ----------
-- Quem voa e em quê. A tela do caso escolhe daqui (nome e registro vêm
-- juntos) e o caso guarda uma CÓPIA no snapshot (`crew`): corrigir ou apagar
-- alguém do cadastro depois não reescreve o registro de missões passadas.
-- Qualquer pessoa logada cadastra e corrige — a escala muda a cada plantão
-- e quem sabe o nome é quem está voando.
CREATE TABLE IF NOT EXISTS crew_member (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- 'aeronave': name = prefixo/indicativo, reg = modelo
  kind       TEXT NOT NULL CHECK (kind IN ('aeronave', 'piloto', 'tripulante', 'medico', 'enfermeiro')),
  name       TEXT NOT NULL,
  reg        TEXT,                          -- CANAC, CRM/UF, COREN/UF, matrícula; modelo da aeronave
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- escala dos internos ----------
-- O admin e os próprios internos (users.acesso_portal) alocam, tiram e trocam
-- internos nos turnos do dia; toda mudança fica em escala_log. Não há
-- confirmação nem ponto. `dia` é a data de Salvador (DATE, sem fuso).
-- Usuário não é apagado (só desativado), então a escala passada fica de pé.
CREATE TABLE IF NOT EXISTS escala_interno (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dia        DATE   NOT NULL,
  turno      TEXT   NOT NULL CHECK (turno IN ('manha', 'tarde', 'diurno')),
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (dia, turno, user_id)
);
CREATE INDEX IF NOT EXISTS escala_interno_dia_idx  ON escala_interno (dia);
CREATE INDEX IF NOT EXISTS escala_interno_user_idx ON escala_interno (user_id, dia);

-- trilha da escala: cada escalar/tirar/trocar vira uma linha, visível a todos
-- que veem a escala (internos inclusive). Só INSERT — a API não edita nem
-- apaga. Nomes e login são cópia do momento (sobrevivem a renomear/desativar).
CREATE TABLE IF NOT EXISTS escala_log (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  ator_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ator_login  TEXT NOT NULL,
  ator_nome   TEXT,
  acao        TEXT NOT NULL CHECK (acao IN ('escalou', 'tirou', 'trocou')),
  dia         DATE NOT NULL,
  turno       TEXT NOT NULL,
  sai_id      BIGINT REFERENCES users(id) ON DELETE SET NULL,  -- tirou/trocou
  sai_nome    TEXT,
  entra_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,  -- escalou/trocou
  entra_nome  TEXT
);
CREATE INDEX IF NOT EXISTS escala_log_dia_idx ON escala_log (dia);
CREATE INDEX IF NOT EXISTS escala_log_at_idx  ON escala_log (at DESC);

-- ---------- PULSAR (IAM com supra — rede de referência da Bahia) ----------
-- Tela própria (src/components/Pulsar.jsx): diz onde o paciente está e compara
-- o aéreo (base GOA → município → hospital de referência) com a ambulância
-- terrestre que sai do polo da região. Só dado territorial e de rede, nenhum
-- dado de paciente: por isso o perfil 'simulador' também lê (SIMULADOR_PODE).
-- As tabelas pulsar_* são reescritas a cada deploy a partir dos arquivos em
-- db/ (pulsar-municipios-ba.json = IBGE/DATASUS; pulsar-referencias.json =
-- a lista do protocolo) por src/pulsar.js — corrigir = mudar o arquivo.
CREATE TABLE IF NOT EXISTS pulsar_hospital (
  id         TEXT PRIMARY KEY,
  nome       TEXT NOT NULL,
  municipio  TEXT,
  lat        DOUBLE PRECISION NOT NULL,
  lon        DOUBLE PRECISION NOT NULL,
  heliponto  BOOLEAN NOT NULL DEFAULT FALSE,
  nota       TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pulsar_municipio (
  ibge        INTEGER PRIMARY KEY,          -- código IBGE de 7 dígitos
  nome        TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,    -- sede do município
  lon         DOUBLE PRECISION NOT NULL,
  populacao   INTEGER,                      -- Censo 2022
  regiao      TEXT NOT NULL,                -- região de saúde (28 na Bahia)
  macro       TEXT,                         -- macrorregião de saúde (9)
  hospital_id TEXT REFERENCES pulsar_hospital(id) ON DELETE SET NULL,
  polo_ibge   INTEGER,                      -- de onde sai a ambulância; NULL = maior cidade da região
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pulsar_municipio_regiao_idx ON pulsar_municipio (regiao);
-- vários hospitais de referência (o 1º = hospital_id, o padrão) e a proposta
-- de acionamento do GOA do PULSAR (slide): município citado, percurso total
-- acima de 300 km e o tipo de unidade, quando o slide diz
ALTER TABLE pulsar_municipio ADD COLUMN IF NOT EXISTS hospitais     TEXT[]  NOT NULL DEFAULT '{}';
ALTER TABLE pulsar_municipio ADD COLUMN IF NOT EXISTS goa_proposta  BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pulsar_municipio ADD COLUMN IF NOT EXISTS goa_acima_300 BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pulsar_municipio ADD COLUMN IF NOT EXISTS goa_unidade   TEXT;
-- tabela oficial do mapa SESAB: { hospital_id: { unidade, km, min } } da unidade do município
ALTER TABLE pulsar_municipio ADD COLUMN IF NOT EXISTS sesab         JSONB;

-- estradas pré-calculadas das cidades da lista (scripts/pulsar-rotas.js →
-- db/pulsar-rotas.json): a tela do PULSAR não chama serviço de rota para elas.
-- chave "m:<ibge>>m:<ibge>" (polo → município) ou "m:<ibge>>h:<id>" (→ hospital)
CREATE TABLE IF NOT EXISTS pulsar_rota (
  chave      TEXT PRIMARY KEY,
  min        REAL NOT NULL,                 -- duração OSRM, sem trânsito
  km         REAL NOT NULL,
  geo        TEXT,                          -- traçado simplificado (polilinha precisão 5)
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- textos da lista (fonte, data, regras da proposta do GOA), uma linha por chave
CREATE TABLE IF NOT EXISTS pulsar_meta (
  chave      TEXT PRIMARY KEY,
  valor      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cosm2_inscricoes (
  cpf text PRIMARY KEY CHECK (cpf ~ '^[0-9]{11}$'),
  respostas jsonb NOT NULL,
  recebido_em timestamptz NOT NULL DEFAULT now()
);
