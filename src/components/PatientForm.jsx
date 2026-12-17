import { useState } from 'react'
import { PATIENT_SECTIONS } from '../lib/patient.js'
import { acharNoCadastro } from '../lib/crew.js'
import { nomeVitima } from '../lib/vitimas.js'

// Ficha do paciente na tela do médico logado. Mora no servidor, com espelho
// neste aparelho para funcionar sem rede (ver src/lib/patient.js e outbox.js).
function Field({ f, value, onChange }) {
  const common = { value: value || '', onChange: (e) => onChange(f.k, e.target.value) }
  return (
    <div className={'field' + (f.req && !String(value || '').trim() ? ' req-vazio' : '')} style={f.w === 2 ? { gridColumn: '1 / -1' } : undefined}>
      <label>
        {f.label}{f.req && <span className="req-mark" title="obrigatório para o caso ficar documentado"> *</span>}
      </label>
      {f.type === 'textarea' ? (
        <textarea rows={2} {...common} />
      ) : f.type === 'select' ? (
        <select {...common}>
          {f.opts.map((o) => <option key={o} value={o}>{o || '—'}</option>)}
        </select>
      ) : (
        <input
          type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
          {...(f.type === 'number' ? { inputMode: 'numeric', min: 0, max: 149 } : {})}
          {...common}
        />
      )}
    </div>
  )
}

// Interno(a) nunca assina: o médico regulador vem do cadastro de médicos (o CRM
// vem junto) e, se ainda não estiver lá, é cadastrado na hora — o médico pode
// nem usar o sistema, ele só carimba o papel impresso.
function MedicoDoInterno({ f, patient, onChange, roster, onRosterAdd, assinante }) {
  const [salvando, setSalvando] = useState(false)
  const nome = String(patient.medico || '').trim()
  const noCadastro = acharNoCadastro(roster, 'medico', nome)
  const escolher = (v) => {
    onChange('medico', v)
    const m = acharNoCadastro(roster, 'medico', v)
    if (m) onChange('crm', m.reg || '') // outro nome não leva o CRM de outra pessoa
  }
  const cadastrar = async () => {
    if (!String(patient.crm || '').trim()) { alert('Preencha o CRM/UF antes de cadastrar o médico.'); return }
    setSalvando(true)
    try { await onRosterAdd({ kind: 'medico', name: nome, reg: String(patient.crm).trim() }) }
    catch (e) { alert('Falha ao cadastrar: ' + (e.message || e)) }
    finally { setSalvando(false) }
  }
  return (
    <div className={'field' + (!assinante.ok ? ' req-vazio' : '')} style={{ gridColumn: '1 / -1' }}>
      <label>{f.label} que vai assinar<span className="req-mark" title="obrigatório"> *</span></label>
      <div className="crew-inputs">
        <input type="text" list="pf-medicos" value={patient.medico || ''} onChange={(e) => escolher(e.target.value)}
          placeholder="digite ou escolha o médico" />
        {nome && !noCadastro && (
          <button className="btn xs ghost" disabled={salvando} onClick={cadastrar}
            title="Guardar no cadastro de médicos (ele não precisa ter login)">{salvando ? '…' : '+ cadastrar médico'}</button>
        )}
      </div>
      <datalist id="pf-medicos">
        {roster.filter((r) => r.kind === 'medico').map((r) => <option key={r.id} value={r.name}>{r.reg || ''}</option>)}
      </datalist>
      <div className="small" style={{ marginTop: 4 }}>
        {assinante.ok ? 'O PDF sai para este médico assinar/carimbar.' : assinante.motivo}
      </div>
    </div>
  )
}

// `vitimas`/`vitimaSel`: com mais de uma vítima no caso, abas escolhem de quem é
// a ficha na tela (o App entrega `patient` já como a ficha daquela vítima)
export default function PatientForm({ patient, onChange, sync, soLocal, onEnviar, enviando, faltam = [], aviso = null, interno = false, roster = [], onRosterAdd, assinante = { ok: true }, vitimas = [], vitimaSel = 1, onVitima, temFicha = () => false }) {
  const varias = vitimas.length > 1
  return (
    <div className="card" id="v-paciente">
      <h2>
        Ficha do paciente <span className="badge info">prontuário</span>
        {varias && <span className="badge">vítima {vitimaSel}</span>}
        {sync?.err && <span className="badge warn" title={sync.err}>sem gravar</span>}
      </h2>
      {varias && (
        <div className="vit-abas" role="tablist" aria-label="Vítima">
          {vitimas.map((v) => (
            <button key={v.n} role="tab" aria-selected={v.n === vitimaSel} className={'vit-aba' + (v.n === vitimaSel ? ' on' : '') + (v.cor ? ' cor-' + v.cor : '')}
              onClick={() => onVitima?.(v.n)} title={nomeVitima(v)}>
              V{v.n}{v.rotulo ? ` · ${v.rotulo}` : ''}{temFicha(v.n) ? ' ✓' : ''}
            </button>
          ))}
        </div>
      )}
      <div className="small" style={{ marginBottom: 10 }}>
        Preenchimento para o <b>prontuário exportável</b> (PDF assinável no gov.br). A ficha é
        gravada <b>no servidor do GOA</b>, junto do caso: quem estiver acompanhando a ocorrência vê o que
        você acrescenta, e reabrir o caso em qualquer aparelho traz a ficha de volta. Sem rede, o que
        você digita fica guardado neste aparelho e sobe sozinho depois. Contém dado
        identificável de paciente — o acesso é restrito à equipe autorizada e <b>fica registrado</b>.
        O documento definitivo continua sendo o PDF assinado e arquivado.
      </div>
      {aviso}
      {faltam.length > 0 ? (
        <div className="alert warn" style={{ marginBottom: 10 }}>
          <span><b>Faltam {faltam.length} campo{faltam.length > 1 ? 's' : ''} obrigatório{faltam.length > 1 ? 's' : ''}</b> (marcados com *):{' '}
            {faltam.map((f) => f.label).join(', ')}. Paciente sem identificação? Escreva "não identificado" no nome.</span>
        </div>
      ) : (
        <div className="alert ok" style={{ marginBottom: 10 }}>Campos obrigatórios da ficha preenchidos.</div>
      )}
      {soLocal && (
        <div className="notice" style={{ marginBottom: 10 }}>
          Esta ficha foi preenchida quando os dados ficavam <b>só neste navegador</b>, e por isso ainda
          não está no servidor — ninguém mais a enxerga.
          <div style={{ marginTop: 8 }}>
            <button className="btn xs" onClick={onEnviar} disabled={enviando}>
              {enviando ? 'enviando…' : 'Enviar esta ficha para o servidor'}
            </button>
          </div>
        </div>
      )}
      {PATIENT_SECTIONS.filter((s) => vitimaSel === 1 || s.id !== 'autor').map((s) => (
        <div key={s.id} style={{ marginBottom: 6 }}>
          <div className="groupname">{s.title}</div>
          <div className="pfgrid">
            {s.fields.filter((f) => !f.legado || String(patient[f.k] || '').trim()).map((f) => (
              interno && f.k === 'medico'
                ? <MedicoDoInterno key={f.k} f={f} patient={patient} onChange={onChange} roster={roster} onRosterAdd={onRosterAdd} assinante={assinante} />
                : <Field key={f.k} f={f} value={patient[f.k]} onChange={onChange} />
            ))}
          </div>
        </div>
      ))}
      {vitimaSel > 1 && <div className="small">O responsável pela regulação (médico e CRM) é o mesmo para todas as vítimas — fica na ficha da vítima 1.</div>}
    </div>
  )
}
