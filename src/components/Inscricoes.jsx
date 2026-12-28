import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/backend.js'
import { sections } from '../../server/src/cosm2-fields.js'
import { aVerificar, filtrar, fmtQuando, fmtTel, htmlImpressao, juntar, linkWhats, mostrar, numerar, resumo, rotuloCurto, tafCurto } from '../lib/inscricoes.js'
import { IconAlert, IconDownload, IconEdit, IconPrint, IconX } from './Icons.jsx'
import './inscricoes.css'

// Tela "Inscrições COSM 2" (#inscricoes), só do admin — o servidor também
// barra (/api/cosm2/inscricoes). Os dados ficam só na memória da tela: nada de
// CPF ou contato é guardado no aparelho.

const CATEGORIAS = [['', 'Todos'], ['Médico(a)', 'Médicos'], ['Enfermeiro(a)', 'Enfermeiros']]
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`

function Kpi({ label, value, sub }) {
  return (
    <div className="st-kpi">
      <div className="st-kpi-l">{label}</div>
      <div className="st-kpi-v">{value}</div>
      {sub && <div className="st-kpi-s">{sub}</div>}
    </div>
  )
}

function Ficha({ i, pos, total, onIr, onImprimir, onClose }) {
  const ver = aVerificar(i)
  useEffect(() => {
    const h = (e) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && pos > 0) onIr(-1)
      if (e.key === 'ArrowRight' && pos < total - 1) onIr(1)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [pos, total, onIr, onClose])
  return (
    <div className="modal-bg ins-bg" onClick={onClose}>
      <div className="modal ins-ficha" role="dialog" aria-modal="true" aria-label={`Inscrição de ${i.nome}`} onClick={(e) => e.stopPropagation()}>
        <div className="ins-topo">
          <div>
            <h3>{i.nome}</h3>
            <div className="small">{i.categoria} · {i.conselho} · {i.municipio}</div>
            <div className="small">Inscrição nº {i.numero}, recebida em {fmtQuando(i.recebido_em)}</div>
          </div>
          <button className="tbtn" onClick={onClose} aria-label="Fechar ficha" title="Fechar"><IconX size={16} /></button>
        </div>
        <div className="row ins-acoes">
          <a className="btn sec" href={linkWhats(i.telefone)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
          <a className="btn sec" href={'mailto:' + encodeURIComponent(i.email).replace('%40', '@')}>E-mail</a>
          <button className="btn sec" onClick={() => onImprimir([i])}><IconPrint size={14} /> Imprimir ficha</button>
        </div>
        {ver.length > 0 && <div className="alert warn"><IconAlert size={15} /> <span><b>A verificar:</b> {juntar(ver)}.</span></div>}
        {sections.map(([titulo, campos]) => {
          if (campos.every(([, , tipo]) => tipo === 'term')) {
            const aceitos = campos.filter(([nome]) => i[nome] === true).length
            return (
              <section key={titulo}>
                <h4>{titulo}</h4>
                <details className="small"><summary>{aceitos} de {campos.length} termos aceitos</summary>
                  <ul>{campos.map(([nome, rotulo]) => <li key={nome}>{rotulo}</li>)}</ul>
                </details>
              </section>
            )
          }
          return (
            <section key={titulo}>
              <h4>{titulo}</h4>
              <dl className="ins-dados">
                {campos.filter(([nome]) => nome !== 'nome').map(([nome, rotulo, tipo]) => (
                  <div key={nome} className={tipo === 'textarea' || tipo === 'multi' ? 'largo' : ''}>
                    <dt>{rotuloCurto(nome, rotulo)}</dt><dd>{mostrar(nome, tipo, i[nome])}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )
        })}
        <div className="ins-nav">
          <button className="btn sec" disabled={pos <= 0} onClick={() => onIr(-1)}>‹ Anterior</button>
          <span className="small">{pos + 1} de {total}</span>
          <button className="btn sec" disabled={pos >= total - 1} onClick={() => onIr(1)}>Próximo ›</button>
        </div>
      </div>
    </div>
  )
}

export default function Inscricoes({ onClose }) {
  const [dados, setDados] = useState(null)
  const [err, setErr] = useState('')
  const [rev, setRev] = useState(0)
  const [busca, setBusca] = useState('')
  const [categoria, setCategoria] = useState('')
  const [taf, setTaf] = useState('')
  const [verificar, setVerificar] = useState(false)
  const [ordem, setOrdem] = useState('recentes')
  const [aberta, setAberta] = useState(null) // cpf da ficha aberta

  useEffect(() => {
    let vivo = true
    api.inscricoesCosm2()
      .then((r) => { if (vivo) { setDados(numerar(r.inscricoes)); setErr('') } })
      .catch((e) => { if (vivo) setErr(e.status ? e.message : 'Sem conexão com o servidor.') })
    return () => { vivo = false }
  }, [rev])

  const todos = dados || []
  const r = useMemo(() => resumo(todos), [todos])
  const lista = useMemo(() => filtrar(todos, { busca, categoria, taf, verificar, ordem }), [todos, busca, categoria, taf, verificar, ordem])
  const filtrado = Boolean(busca.trim() || categoria || taf || verificar)
  const pos = lista.findIndex((i) => i.cpf === aberta)

  // abre JÁ no clique: depois de um await o Safari do iPhone bloqueia a aba
  const imprimir = (quem, tipo) => {
    const w = window.open('', '_blank')
    if (!w) { setErr('O navegador bloqueou a nova aba. Libere os pop-ups deste site e tente de novo.'); return }
    const recorte = filtrado ? `Seleção: ${quem.length} de ${todos.length} inscritos` : 'Todos os inscritos'
    w.document.open()
    w.document.write(htmlImpressao(quem, { tipo, recorte }))
    w.document.close()
  }

  return (
    <div className="st-page">
      <div className="st-head">
        <div className="st-title">
          <IconEdit size={20} />
          <div>
            <h1>Inscrições COSM 2</h1>
            <div className="small">{dados ? plural(r.total, 'inscrito', 'inscritos') : err ? 'não carregou' : 'carregando…'}</div>
          </div>
        </div>
        <div className="spacer" />
        <button className="tbtn" onClick={() => setRev((n) => n + 1)}>Atualizar</button>
        <button className="tbtn" onClick={onClose} title="Voltar" aria-label="Fechar"><IconX size={14} /> <span className="tlabel">Fechar</span></button>
      </div>

      <div className="st-body">
        {err && <div className="alert fail ins-erro"><IconAlert size={15} /> {err}</div>}
        {!dados && !err && <div className="st-loading"><div className="spin" /></div>}

        {dados && !r.total && (
          <section className="card ins-vazio">
            <b>Nenhuma inscrição ainda</b>
            <span className="small">Quando alguém enviar o formulário do COSM 2, aparece aqui.</span>
          </section>
        )}

        {dados && r.total > 0 && (
          <>
            <div className="st-kpis">
              <Kpi label="Inscritos" value={r.total} />
              <Kpi label="Médicos" value={r.medicos} />
              <Kpi label="Enfermeiros" value={r.enfermeiros} />
              <Kpi label="Vínculo com o SAMU" value={r.samu} />
            </div>

            <div className="ins-filtros">
              <input type="text" inputMode="search" value={busca} onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar nome, CPF, município, instituição…" aria-label="Buscar inscrito" />
              <div className="row">
                {CATEGORIAS.map(([v, label]) => (
                  <button key={label} className={'st-chip' + (categoria === v ? ' on' : '')} aria-pressed={categoria === v} onClick={() => setCategoria(v)}>{label}</button>
                ))}
                {r.verificar > 0 && (
                  <button className={'st-chip' + (verificar ? ' on' : '')} aria-pressed={verificar} onClick={() => setVerificar(!verificar)}>A verificar ({r.verificar})</button>
                )}
                <select value={taf} onChange={(e) => setTaf(e.target.value)} aria-label="Data do TAF">
                  <option value="">TAF: qualquer data</option>
                  <option value="12/01/2027">Pode fazer o TAF em 12/01</option>
                  <option value="13/01/2027">Pode fazer o TAF em 13/01</option>
                </select>
                <select value={ordem} onChange={(e) => setOrdem(e.target.value)} aria-label="Ordem da lista">
                  <option value="recentes">Mais recentes primeiro</option>
                  <option value="nome">Ordem alfabética</option>
                </select>
              </div>
            </div>

            <section className="card ins-exportar">
              <div>
                <b>Imprimir ou salvar em PDF</b>
                <div className="small">{filtrado ? `Sai só o que está filtrado: ${plural(lista.length, 'inscrito', 'inscritos')}.` : 'Sai com todos os inscritos.'}</div>
              </div>
              <div className="row">
                <button className="btn" disabled={!lista.length} onClick={() => imprimir(lista, 'relacao')}><IconPrint size={14} /> Relação</button>
                <button className="btn sec" disabled={!lista.length} onClick={() => imprimir(lista, 'fichas')}><IconPrint size={14} /> Fichas completas</button>
                <a className="btn sec" href="/api/cosm2/inscricoes.csv" download title="Sempre com todos os inscritos"><IconDownload size={14} /> Planilha (CSV, todos)</a>
              </div>
            </section>

            {!lista.length && <div className="small ins-nada">Ninguém com esses filtros.</div>}
            {lista.length > 0 && (
              <div className="ins-lista">
                {lista.map((i) => {
                  const ver = aVerificar(i)
                  return (
                    <button key={i.cpf} className="ins-item" onClick={() => setAberta(i.cpf)}>
                      <span className="ins-quem"><b>{i.nome}</b><small>{i.categoria} · {i.conselho}</small></span>
                      <span className="ins-onde">{i.instituicao}<small>{i.municipio}{i.samu === 'Sim' ? ' · SAMU' : ''}</small></span>
                      <span className="ins-tel">{fmtTel(i.telefone)}<small>TAF {tafCurto(i.taf)}</small></span>
                      <span className="ins-fim">
                        {ver.length > 0 && <span className="badge warn" title={juntar(ver)}>{ver.length} a verificar</span>}
                        <small>{fmtQuando(i.recebido_em)}</small>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>

      {pos >= 0 && (
        <Ficha key={aberta} i={lista[pos]} pos={pos} total={lista.length}
          onIr={(d) => setAberta(lista[pos + d].cpf)} onClose={() => setAberta(null)}
          onImprimir={(quem) => imprimir(quem, 'fichas')} />
      )}
    </div>
  )
}
