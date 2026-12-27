export const schedule = [
  ['Inscrições', '27/12/2026 a 05/01/2027'],
  ['Resultado das inscrições', '06/01/2027'],
  ['Entrega dos laudos médicos e psicológicos', '08/01/2027'],
  ['Teste de Aptidão Física (TAF)', '12 e 13/01/2027'],
  ['Realização do curso', '18 a 24/01/2027'],
  ['Local', 'Base do GOA – Simões Filho/BA'],
]

export const tafNotice = 'A indicação da data de preferência não garante a realização do TAF na data escolhida pelo candidato. A definição da data será de responsabilidade exclusiva da coordenação do curso, conforme a organização e a disponibilidade operacional.'
const yesNo = ['Sim', 'Não']

export const sections = [
  ['Dados pessoais', [
    ['nome', 'Nome completo', 'text'],
    ['nascimento', 'Data de nascimento', 'date'],
    ['cpf', 'CPF', 'cpf'],
    ['telefone', 'Telefone/WhatsApp', 'tel'],
    ['sexo', 'Sexo', 'select', ['Feminino', 'Masculino', 'Outro', 'Prefiro não informar']],
    ['email', 'E-mail', 'email'],
    ['emergenciaNome', 'Nome do contato de emergência', 'text'],
    ['emergenciaTelefone', 'Telefone do contato de emergência', 'tel'],
  ]],
  ['Dados profissionais', [
    ['categoria', 'Qual a sua categoria profissional?', 'radio', ['Médico(a)', 'Enfermeiro(a)']],
    ['conselho', 'Número do conselho profissional (CRM/COREN)', 'text'],
    ['instituicao', 'Instituição em que trabalha atualmente', 'text'],
    ['municipio', 'Município de atuação profissional', 'text'],
    ['samu', 'Possui vínculo com o SAMU?', 'radio', yesNo],
  ]],
  ['Formação e qualificação', [
    ['cursos', 'Quais dos seguintes cursos possui?', 'multi', ['BLS', 'ACLS', 'PHTLS', 'ATLS', 'PALS', 'ITLS', 'TECC', 'Curso de transporte aeromédico', 'Outros', 'Nenhum']],
    ['operacional', 'Já participou de algum curso operacional militar ou de resgate? Se sim, qual?', 'textarea'],
    ['motivacao', 'Por que deseja participar do 2º Curso de Operador de Suporte Médico (COSM 2)?', 'textarea'],
  ]],
  ['Aptidão física e documentação', [
    ['atividade', 'Pratica atividade física regularmente?', 'radio', yesNo],
    ['nadar', 'Sabe nadar?', 'radio', yesNo],
    ['taf', 'Qual a sua data de preferência para realização do Teste de Aptidão Física (TAF)?', 'radio', ['12/01/2027', '13/01/2027', 'Disponibilidade para ambas as datas']],
    ['laudos', 'Está ciente da obrigatoriedade da entrega dos laudos médicos e psicológicos no dia 08/01/2027?', 'radio', yesNo],
    ['aprovacao', 'Está ciente de que a aprovação no TAF é requisito para participação no curso?', 'radio', yesNo],
  ]],
  ['Disponibilidade', [
    ['integral', 'Possui disponibilidade integral entre os dias 18 e 24 de janeiro de 2027?', 'radio', yesNo],
    ['turnos', 'Possui disponibilidade para atividades diurnas e noturnas, conforme a programação do curso?', 'radio', yesNo],
  ]],
  ['Termos de ciência e responsabilidade', [
    ['veracidade', 'Declaro que todas as informações fornecidas neste formulário são verdadeiras.', 'term'],
    ['vaga', 'Declaro estar ciente de que a inscrição não garante vaga no curso.', 'term'],
    ['atividades', 'Declaro estar ciente de que o curso poderá envolver atividades físicas, práticas operacionais e simulações de resgate.', 'term'],
    ['normas', 'Comprometo-me a cumprir as normas disciplinares, operacionais e de segurança estabelecidas pela coordenação do COSM 2.', 'term'],
    ['prazos', 'Declaro estar ciente das etapas e dos prazos do processo seletivo.', 'term'],
    ['lgpd', 'Autorizo o tratamento dos meus dados pessoais para fins de inscrição, seleção e organização do curso, conforme a Lei Geral de Proteção de Dados (LGPD).', 'term'],
  ]],
]

export function registrationOpen(now = new Date()) {
  return now >= new Date('2026-12-27T00:00:00-03:00') && now < new Date('2027-01-06T00:00:00-03:00')
}

export function fieldValue(type, value, options) {
  if (type === 'term') return value === true ? true : null
  if (type === 'multi') {
    if (!Array.isArray(value) || !value.length || value.some((item) => !options.includes(item))) return null
    if (value.includes('Nenhum') && value.length > 1) return null
    return options.filter((item) => value.includes(item))
  }
  if (options) return options.includes(value) ? value : null
  if (typeof value !== 'string') return null
  const clean = value.trim()
  if (!clean || clean.length > (type === 'textarea' ? 2000 : 254)) return null
  if (type === 'date') {
    const date = new Date(clean)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== clean || date >= new Date()) return null
  }
  if (type === 'email' && !/^\S+@[^\s@]+\.[^\s@]+$/.test(clean)) return null
  if (type === 'tel' && (!/^\+?[\d ().-]+$/.test(clean) || !/^\d{10,15}$/.test(clean.replace(/\D/g, '')))) return null
  if (type === 'cpf') {
    if (!/^(?:\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/.test(clean)) return null
    const digits = clean.replace(/\D/g, '')
    if (/^(\d)\1{10}$/.test(digits)) return null
    for (const size of [9, 10]) {
      const sum = [...digits.slice(0, size)].reduce((total, digit, index) => total + Number(digit) * (size + 1 - index), 0)
      if ((sum * 10 % 11) % 10 !== Number(digits[size])) return null
    }
    return digits
  }
  return clean
}
