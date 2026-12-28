// Cliente da API do SkyRescue. Mesma origem em produção (nginx faz proxy de
// /api → 127.0.0.1:3012); em dev o Vite faz proxy (ver vite.config.js).
// O cookie de sessão (httpOnly) é enviado automaticamente com credentials.
const BASE = '/api'

async function req(method, path, body) {
  // sem `status` no erro = não chegou ao servidor (sem rede). É por isso que a
  // caixa de saída (lib/outbox.js) distingue "tentar de novo" de "recusado".
  const res = await fetch(BASE + path, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch (e) { /* sem corpo */ }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  return data
}

export const api = {
  // auth
  me: () => req('GET', '/auth/me'),
  login: (username, password) => req('POST', '/auth/login', { username, password }),
  logout: () => req('POST', '/auth/logout'),
  changePassword: (currentPassword, newPassword) =>
    req('POST', '/auth/password', { currentPassword, newPassword }),
  // utilidades
  expandUrl: (u) => req('GET', '/expand-url?u=' + encodeURIComponent(u)),
  // rede do PULSAR (municípios da Bahia + hospital de referência)
  // v = versão já guardada no aparelho: sem mudança, volta só { igual: true }
  pulsar: (v) => req('GET', '/pulsar' + (v ? '?v=' + encodeURIComponent(v) : '')),
  // casos
  listCases: () => req('GET', '/cases'),
  getCase: (id) => req('GET', `/cases/${id}`),
  // opId: repetir a criação com o mesmo opId devolve o caso já criado
  createCase: (snapshot, clientId, opId) => req('POST', '/cases', { snapshot, clientId, opId }),
  updateCase: (id, snapshot, opts = {}) =>
    req('PUT', `/cases/${id}`, { snapshot, clientId: opts.clientId }),
  // gravação automática da tela ao vivo: só os campos que ESTA tela mudou, para
  // duas pessoas na mesma ocorrência não apagarem o campo uma da outra
  patchCase: (id, fields, clientId) =>
    req('PATCH', `/cases/${id}/live`, { fields, clientId }),
  deleteCase: (id) => req('DELETE', `/cases/${id}`),
  // ficha do paciente: caminho próprio, separado do snapshot, para a PII não
  // trafegar no poll de 5 s nem no briefing do bot. Gravação por campo pela
  // mesma razão do patchCase — duas telas escrevendo na mesma ficha.
  getPatient: (id) => req('GET', `/cases/${id}/patient`),
  // Gravação com fusão de três pontas: `base` é como o aparelho via cada campo
  // na última sincronização. Campo mudado dos dois lados vira divergência.
  syncPatient: (id, envio) => req('PATCH', `/cases/${id}/patient`, envio),
  patientConflicts: (id) => req('GET', `/cases/${id}/patient/conflicts`),
  resolveConflict: (id, cid, chosen) =>
    req('POST', `/cases/${id}/patient/conflicts/${cid}/resolve`, { chosen }),
  notifyCase: (id) => req('POST', `/cases/${id}/notify`),
  iaStatus: () => req('GET', '/ia/status'),
  iaCriterios: (historia, opcoes) => req('POST', '/ia/criterios', { historia, opcoes }),
  saveEvent: (id, event, ts, nota) => req('POST', `/cases/${id}/events`, { event, ts, nota }),
  liveCase: (id, since) => req('GET', `/cases/${id}/live${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  // pontos de pouso da comunidade
  listCommunityLz: () => req('GET', '/community-lz'),
  createCommunityLz: (p) => req('POST', '/community-lz', p),
  updateCommunityLz: (id, patch) => req('PATCH', `/community-lz/${id}`, patch),
  deleteCommunityLz: (id) => req('DELETE', `/community-lz/${id}`),
  // fotos de qualquer ponto de pouso ("como o local é"). `ref` é o mesmo
  // identificador dos candidatos a LZ: cat/SBSV, hosp/hge, pad/iml, com/12…
  listLzPhotos: (ref) => req('GET', `/lz-photos?ref=${encodeURIComponent(ref)}`),
  addLzPhoto: (photo) => req('POST', '/lz-photos', photo),
  deleteLzPhoto: (pid) => req('DELETE', `/lz-photos/${pid}`),
  lzPhotoCounts: () => req('GET', '/lz-photos/counts'),
  // URL da imagem para usar direto no <img> (o cookie de sessão vai junto)
  lzPhotoUrl: (pid) => `${BASE}/lz-photos/${pid}`,
  // rastreamento da aeronave
  reportAircraft: (p) => req('POST', '/aircraft/position', p),
  getAircraft: () => req('GET', '/aircraft/position'),
  // contatos das centrais SAMU (ler/cadastrar: admin, gestor e internos; editar/excluir: admin/gestor)
  // checklist da base GOA (ponte com checklists.mnrs.com.br)
  getChecklistGoa: () => req('GET', '/checklist-goa'),
  sendChecklistGoa: (b) => req('POST', '/checklist-goa', b),
  historyChecklistGoa: () => req('GET', '/checklist-goa/history'),
  listNcGoa: () => req('GET', '/checklist-goa/nc'),
  sendNcGoa: (b) => req('POST', '/checklist-goa/nc', b),
  listSamuContacts: () => req('GET', '/samu-contacts'),
  createSamuContact: (c) => req('POST', '/samu-contacts', c),
  updateSamuContact: (id, c) => req('PUT', `/samu-contacts/${id}`, c),
  deleteSamuContact: (id) => req('DELETE', `/samu-contacts/${id}`),
  // cadastro de aeronaves e tripulantes (qualquer login lê e escreve)
  listCrew: () => req('GET', '/crew'),
  createCrew: (m) => req('POST', '/crew', m),
  updateCrew: (id, m) => req('PUT', `/crew/${id}`, m),
  deleteCrew: (id) => req('DELETE', `/crew/${id}`),
  // escala dos internos (leitura: internos, admin e gestor; escrita: admin e internos)
  escala: (de, ate) => req('GET', `/escala?de=${de}&ate=${ate}`),
  escalar: (p) => req('POST', '/escala', p),
  desescalar: (id) => req('DELETE', `/escala/${id}`),
  trocarEscala: (id, userId) => req('PUT', `/escala/${id}`, { user_id: userId }),
  // admin
  inscricoesCosm2: () => req('GET', '/cosm2/inscricoes'),
  listUsers: () => req('GET', '/users'),
  createUser: (u) => req('POST', '/users', u),
  updateUser: (id, patch) => req('PATCH', `/users/${id}`, patch),
  // acionamento público (tela "Acionar GOA", sem login): o servidor grava e o
  // bot do WhatsApp avisa o grupo e os plantonistas
  acionar: (a) => req('POST', '/acionamentos', a),
  completarAcionamento: (id, a) => req('PATCH', `/acionamentos/${id}`, a),
  listAcionamentos: () => req('GET', '/acionamentos'),
  // tela Estatísticas: uma linha por caso, sem ficha do paciente
  stats: () => req('GET', '/stats'),
  // bot do WhatsApp (admin): pareamento do chip, grupo e destinatários
  waStatus: () => req('GET', '/whatsapp/status'),
  waPair: (phone) => req('POST', '/whatsapp/pair', { phone }),
  waLogout: () => req('POST', '/whatsapp/logout'),
  waTest: () => req('POST', '/whatsapp/test'),
  waAddRecipient: (phone, name) => req('POST', '/whatsapp/recipients', { phone, name }),
  waSetRecipient: (id, active) => req('PATCH', `/whatsapp/recipients/${id}`, { active }),
  waRemoveRecipient: (id) => req('DELETE', `/whatsapp/recipients/${id}`),
  waUnbindGroup: () => req('DELETE', '/whatsapp/group'),
}
