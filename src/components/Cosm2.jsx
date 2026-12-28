import React, { useRef, useState } from 'react'
import { fieldValue, registrationOpen, schedule, sections, tafNotice } from '../../server/src/cosm2-fields.js'

const formLink = '?curso=cosm2'
const tutorialLink = '?curso=cosm2-tutorial'

const exercises = [
  ['Localize a ocorrência', 'Acionamento de treinamento · Cenário Alfa', 'Confira o ponto fictício antes de avançar.', 'Confirmar localização fictícia'],
  ['Revise os dados do cenário', 'Paciente simulado · Vítima adulta · Equipe de treinamento no local', 'Confira os dados que acompanham o pedido neste exercício.', 'Conferir dados do cenário'],
  ['Simule o envio', 'Resumo do exercício · Cenário Alfa · Dados conferidos', 'Revise o resumo e simule o envio do acionamento.', 'Simular envio'],
  ['Acompanhe o acionamento', 'Status simulado · Em análise pela equipe de treinamento', 'O acompanhamento mostra o andamento do pedido após o envio simulado.', 'Concluir tutorial'],
]

function Tutorial() {
  const [step, setStep] = useState(0)
  const heading = useRef(null)
  const exercise = exercises[step]
  function move(next) {
    setStep(next)
    requestAnimationFrame(() => heading.current?.focus())
  }
  return (
    <article className="cosm-card">
      <p className="cosm-tag">Ambiente de treinamento</p>
      <h2 ref={heading} tabIndex={-1}>{exercise ? exercise[0] : 'Tutorial concluído'}</h2>
      {exercise ? <>
        <p>Etapa {step + 1} de {exercises.length} · Todos os dados são fictícios.</p>
        <progress value={step + 1} max={exercises.length} aria-label="Progresso do tutorial" />
        <p>{exercise[2]}</p>
        <p className="cosm-scenario">{exercise[1]}</p>
        <div className="cosm-actions">
          {step > 0 && <button className="btn sec" type="button" onClick={() => move(step - 1)}>Voltar</button>}
          <button className="btn" type="button" onClick={() => move(step + 1)}>{exercise[3]}</button>
        </div>
      </> : <div className="cosm-actions">
        <button className="btn sec" type="button" onClick={() => move(0)}>Recomeçar</button>
        <a className="btn" href={formLink}>Ver inscrição do COSM 2</a>
      </div>}
    </article>
  )
}

function Field({ field, value, onChange, invalid }) {
  const [name, label, type, options] = field
  const hint = name === 'taf' ? 'cosm-taf' : undefined
  if (type === 'term') {
    return <label className="cosm-choice">
      <input type="checkbox" id={name} checked={value === true} onChange={(e) => onChange(e.target.checked)} required aria-invalid={invalid} />
      {label}
    </label>
  }
  if (type === 'radio' || type === 'multi') {
    const selected = value || []
    return <fieldset id={name} aria-describedby={hint} aria-invalid={invalid}>
      <legend>{label}</legend>
      <div className="cosm-options">
        {options.map((option, index) => <label key={option} className="cosm-choice">
          {type === 'radio'
            ? <input type="radio" name={name} id={`${name}-${index}`} checked={value === option} onChange={() => onChange(option)} required />
            : <input type="checkbox" id={`${name}-${index}`} checked={selected.includes(option)} onChange={(e) => {
                if (!e.target.checked) onChange(selected.filter((item) => item !== option))
                else onChange(option === 'Nenhum' ? [option] : [...selected.filter((item) => item !== 'Nenhum'), option])
              }} />}
          {option}
        </label>)}
      </div>
      {hint && <p id={hint} className="cosm-note">{tafNotice}</p>}
    </fieldset>
  }
  const props = {
    id: name,
    name,
    value: value || '',
    onChange: (e) => onChange(e.target.value),
    required: name !== 'operacional',
    'aria-invalid': invalid,
  }
  return <div className="cosm-field">
    <label htmlFor={name}>{label}{name === 'operacional' ? ' (opcional)' : ''}</label>
    {type === 'select' ? <select {...props}>
      <option value="">Selecione</option>
      {options.map((option) => <option key={option}>{option}</option>)}
    </select> : type === 'textarea' ? <textarea {...props} rows={3} maxLength={2000} />
      : <input {...props} type={type === 'cpf' ? 'text' : type} inputMode={type === 'cpf' ? 'numeric' : undefined}
          maxLength={type === 'cpf' ? 14 : 254} />}
  </div>
}

function Registration() {
  const [values, setValues] = useState({})
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const heading = useRef(null)
  const [title, fields] = sections[step]
  function move(next) {
    setStep(next)
    setInvalid([])
    setError('')
    requestAnimationFrame(() => heading.current?.focus())
  }
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const missing = fields.filter(([name, , type, options]) =>
      !(name === 'operacional' && !values[name]?.trim()) && fieldValue(type, values[name], options) === null)
    if (missing.length) {
      setInvalid(missing.map(([name]) => name))
      setError('Revise os campos indicados para continuar.')
      return
    }
    if (step < sections.length - 1) {
      move(step + 1)
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/cosm2/inscricoes', {
        method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || result.ok !== true) throw new Error(result.error || 'Não foi possível enviar a inscrição. Tente novamente.')
      setValues({})
      setDone(true)
      requestAnimationFrame(() => heading.current?.focus())
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return <>
    <aside className="cosm-info">
      <details>
        <summary>Cronograma</summary>
        <dl>{schedule.map(([label, date]) => <div key={label}><dt>{label}</dt><dd>{date}</dd></div>)}</dl>
      </details>
      <a href={tutorialLink}>Abrir tutorial guiado <span aria-hidden="true">↗</span></a>
    </aside>
    {done ? <article className="cosm-card">
      <h2 ref={heading} tabIndex={-1}>Inscrição recebida</h2>
      <p>O resultado das inscrições está previsto para 06/01/2027. A inscrição não garante vaga no curso.</p>
      <p>Vale o primeiro envio de cada CPF. Se você já tinha se inscrito e precisa corrigir algum dado, fale com a coordenação do curso.</p>
      <a className="btn" href={tutorialLink}>Iniciar tutorial guiado</a>
    </article> : <form className="cosm-card" onSubmit={submit} autoComplete="off">
      <div className="cosm-step">
        <span>Inscrição</span>
        <span>Etapa {step + 1} de {sections.length}</span>
      </div>
      <progress value={step + 1} max={sections.length} aria-label="Progresso da inscrição" />
      <h2 ref={heading} tabIndex={-1}>{title}</h2>
      {step === sections.length - 1 && <p>Todos os termos devem ser aceitos para concluir a inscrição.</p>}
      <fieldset className="cosm-fields" disabled={busy} aria-label={title}>
        {fields.map((field) => <Field key={field[0]} field={field} value={values[field[0]]}
          invalid={invalid.includes(field[0])}
          onChange={(value) => {
            setInvalid((current) => current.filter((name) => name !== field[0]))
            setValues((current) => ({ ...current, [field[0]]: value }))
          }} />)}
      </fieldset>
      {error && <p className="cosm-error" role="alert">{error}</p>}
      <div className="cosm-actions">
        {step > 0 && <button className="btn sec" type="button" onClick={() => move(step - 1)} disabled={busy}>Voltar</button>}
        <button className="btn" type="submit" disabled={busy || (step === sections.length - 1 && !registrationOpen())}>
          {busy ? 'Enviando…' : step === sections.length - 1 ? 'Enviar inscrição' : 'Continuar'}
        </button>
      </div>
    </form>}
  </>
}

export default function Cosm2({ tutorial }) {
  return <main className="cosm">
    <header className="cosm-hero">
      <div className="cosm-wrap">
        <a className="cosm-back" href={tutorial ? formLink : './'}><span aria-hidden="true">←</span> {tutorial ? 'Inscrição' : 'SkyRescue'}</a>
        <div className="cosm-heading">
          <p className="cosm-tag">Grupamento de Operações Aéreas</p>
          <h1>{tutorial ? 'Tutorial SkyRescue' : 'COSM 2'}</h1>
          <p className="cosm-subtitle">2º Curso de Operador de Suporte Médico</p>
          {!tutorial && <p className="cosm-status">{registrationOpen()
            ? 'Inscrições abertas até 5 de janeiro de 2027'
            : 'Inscrições encerradas'}</p>}
        </div>
      </div>
    </header>
    <div className={tutorial ? 'cosm-tutorial' : 'cosm-registration'}>
      {tutorial ? <Tutorial /> : <Registration />}
    </div>
  </main>
}
