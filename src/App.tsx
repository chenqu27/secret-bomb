import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'

type Tip = { word: string; score: number }
type HistoryItem = { word: string; score: number; correct?: boolean }
type GameStatus = 'playing' | 'won' | 'lost'
type GameState = {
  gameId: string
  tips: Tip[]
  history: HistoryItem[]
  remainingGuesses: number
  status: GameStatus
  answer?: string
}

type NewGameResponse = Partial<GameState> & { gameId: string; tips: Tip[] }
type GuessResponse = {
  gameId?: string
  tips?: Tip[]
  correct: boolean
  score: number
  guess: string
  remainingGuesses: number
  newTip?: Tip | null
  status: GameStatus
  answer?: string
  message?: string
}
type GuessResult = Pick<GuessResponse, 'correct' | 'score' | 'status' | 'answer' | 'newTip'> & { word: string }

const MAX_GUESSES = 6
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload.message || '服务暂时不可用，请稍后重试')
  }
  return payload as T
}

function normalizeTips(tips: Tip[] = []): Tip[] {
  return tips.map((tip) => ({ ...tip, score: Math.round(Number(tip.score) || 0) }))
}

function App() {
  const [game, setGame] = useState<GameState | null>(null)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [failedGuess, setFailedGuess] = useState('')
  const [notice, setNotice] = useState('')
  const [shake, setShake] = useState(false)
  const [guessResult, setGuessResult] = useState<GuessResult | null>(null)

  const startGame = useCallback(async () => {
    setLoading(true)
    setError('')
    setFailedGuess('')
    setNotice('')
    setGuessResult(null)
    setInput('')
    try {
      const payload = await request<NewGameResponse>('/api/game/new', { method: 'POST' })
      setGame({
        gameId: payload.gameId,
        tips: normalizeTips(payload.tips),
        history: payload.history || [],
        remainingGuesses: payload.remainingGuesses ?? MAX_GUESSES,
        status: payload.status || 'playing',
        answer: payload.answer,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法开始游戏')
      setGame(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void startGame() }, [startGame])

  const submitGuessValue = async (guess: string) => {
    if (!game || game.status !== 'playing' || submitting) return
    setSubmitting(true)
    setError('')
    setNotice('')
    try {
      const payload = await request<GuessResponse>('/api/game/guess', {
        method: 'POST',
        body: JSON.stringify({ gameId: game.gameId, guess }),
      })
      setGame((current) => current ? {
        ...current,
        gameId: payload.gameId || current.gameId,
        tips: normalizeTips(payload.tips ?? (payload.newTip ? [...current.tips, payload.newTip] : current.tips)),
        history: [...current.history, { word: payload.guess || guess, score: Math.round(payload.score), correct: payload.correct }],
        remainingGuesses: payload.remainingGuesses,
        status: payload.status,
        answer: payload.answer,
      } : current)
      setFailedGuess('')
      setInput('')
      setGuessResult({
        word: payload.guess || guess,
        correct: payload.correct,
        score: Math.round(payload.score),
        status: payload.status,
        answer: payload.answer,
        newTip: payload.newTip,
      })
      setShake(true)
      window.setTimeout(() => setShake(false), 520)
    } catch (err) {
      setFailedGuess(guess)
      setError(err instanceof Error ? err.message : '计算失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  const submitGuess = (event: FormEvent) => {
    event.preventDefault()
    const guess = input.trim()
    if (!game || game.status !== 'playing' || submitting) return
    if (!guess) {
      setNotice('先输入一个词，再试着拆弹吧')
      return
    }
    if (game.history.some((item) => item.word === guess)) {
      setNotice('这个词已经猜过啦，换个角度想想？')
      return
    }
    void submitGuessValue(guess)
  }

  const used = MAX_GUESSES - (game?.remainingGuesses ?? MAX_GUESSES)
  const danger = Math.min(3, Math.floor(used / 2))
  const latestScore = game?.history.at(-1)?.score ?? 0
  const sortedTips = useMemo(() => [...(game?.tips || [])].sort((a, b) => a.score - b.score), [game?.tips])

  if (loading) return <div className="app-shell loading-shell"><div className="loader-bomb">⌾</div><p>正在布置炸弹题目…</p></div>

  return (
    <main className={`app-shell danger-${danger} ${shake ? 'screen-shake' : ''}`}>
      <div className="ambient ambient-one" /><div className="ambient ambient-two" />
      <header className="topbar">
        <div className="brand-mark"><span className="brand-dot" />密语炸弹</div>
        <div className="round-pill"><span className="live-dot" />单人挑战</div>
      </header>

      {error && <div className="toast error-toast" role="alert"><span>⚠</span>{error}<button onClick={() => failedGuess ? void submitGuessValue(failedGuess) : void startGame()} disabled={submitting}>重试</button>{failedGuess && <button onClick={() => void startGame()} disabled={submitting}>开始新游戏</button>}</div>}
      {notice && !error && <div className="toast notice-toast" role="status">{notice}</div>}

      {guessResult && <div className="score-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setGuessResult(null) }}>
        <section className={`score-modal ${guessResult.correct ? 'score-modal-correct' : ''}`} role="dialog" aria-modal="true" aria-labelledby="score-modal-title" aria-describedby="score-modal-description" onKeyDown={(event) => { if (event.key === 'Escape') setGuessResult(null) }}>
          <span className="score-modal-mark" aria-hidden="true">{guessResult.correct ? '✓' : '↗'}</span>
          <p className="section-kicker">AI 语义评分</p>
          <h2 id="score-modal-title">{guessResult.word}</h2>
          <div className="score-modal-value">{guessResult.score}<span>%</span></div>
          <div className="score-modal-track" role="meter" aria-label="猜词相关度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={guessResult.score}><span style={{ width: `${guessResult.score}%` }} /></div>
          <p id="score-modal-description" className="score-modal-description">
            {guessResult.correct ? '猜中了隐藏词，拆弹成功！' : guessResult.status === 'lost' ? `机会用尽，正确答案是「${guessResult.answer || '未知'}」。` : guessResult.newTip ? `还没猜中，已解锁新提示「${guessResult.newTip.word}」。` : '还没猜中，继续根据已解锁的提示推理。'}
          </p>
          <button className="score-modal-action" autoFocus onClick={() => setGuessResult(null)}>{guessResult.status === 'playing' ? '继续猜词' : '查看本局结果'}</button>
        </section>
      </div>}

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">SECRET BOMB · SEMANTIC PUZZLE</p>
          <h1>拆掉它，<em>靠的是语感。</em></h1>
          <p className="subhead">从提示词的语义温度出发，找到藏在引线尽头的那个词。</p>
        </div>
        <div className={`bomb-stage ${game?.status !== 'playing' ? 'bomb-finished' : ''}`} aria-label="炸弹状态">
          <div className="orbit orbit-a" /><div className="orbit orbit-b" />
          <div className="bomb-glow" />
          <div className="bomb-body"><div className="bomb-highlight" /><div className="bomb-face"><span /><span /><i /></div></div>
          <div className="fuse"><span className="spark">✦</span></div>
          <div className="bomb-label">{game?.status === 'won' ? 'SAFE' : game?.status === 'lost' ? 'BOOM' : 'LIVE'}</div>
        </div>
      </section>

      <section className="status-card">
        <div className="status-heading"><div><span className="section-kicker">引线状态</span><strong>{game?.status === 'won' ? '拆弹成功' : game?.status === 'lost' ? '炸弹爆炸' : '炸弹正在等待你的答案'}</strong></div><div className="attempts"><span>{game?.remainingGuesses ?? 0}</span> / {MAX_GUESSES}<small>次机会</small></div></div>
        <div className="fuse-track" aria-label={`剩余 ${game?.remainingGuesses ?? 0} 次机会`}>
          {Array.from({ length: MAX_GUESSES }).map((_, index) => <span key={index} className={index < (game?.remainingGuesses ?? 0) ? 'active' : 'spent'} />)}
        </div>
        <div className="danger-copy"><span className="pulse-dot" />{game?.status === 'playing' ? (danger > 1 ? '警报：引线正在加速燃烧' : '保持冷静，语义雷达已启动') : game?.status === 'won' ? '目标词匹配成功' : '本局已结束'}</div>
      </section>

      <div className="game-grid">
        <section className="panel tips-panel">
          <div className="panel-heading"><div><span className="section-kicker">AI 语义提示</span><h2>温度逐渐升高</h2></div><span className="tip-count">{sortedTips.length} 个线索</span></div>
          <div className="tips-list">{sortedTips.map((tip, index) => <div className="tip-row" key={`${tip.word}-${index}`}><div className="tip-index">{String(index + 1).padStart(2, '0')}</div><div className="tip-word">{tip.word}</div><div className="score-wrap"><div className="score-bar"><span style={{ width: `${Math.max(8, tip.score)}%` }} /></div><b>{tip.score}%</b></div></div>)}</div>
          <p className="tip-hint">提示词只会越来越接近答案，留意它们之间的共同方向。</p>
        </section>

        <section className="panel guesses-panel">
          <div className="panel-heading"><div><span className="section-kicker">你的推理记录</span><h2>猜测回放</h2></div>{game?.history.length ? <span className="latest-score">最近 {latestScore}%</span> : null}</div>
          {game?.history.length ? <div className="history-list">{game.history.map((item, index) => <div className={`history-row ${item.correct ? 'correct-row' : ''}`} key={`${item.word}-${index}`}><span className="history-number">{index + 1}</span><span className="history-word">{item.word}</span><span className="history-score">{item.score}%</span>{item.correct && <span className="history-result">命中</span>}</div>)}</div> : <div className="empty-history"><span>⌁</span><p>你的每次猜测都会<br />在这里留下轨迹</p></div>}
        </section>
      </div>

      {game?.status === 'playing' ? <form className="guess-form" onSubmit={submitGuess}><label htmlFor="guess-input">输入你的答案</label><div className="input-row"><input id="guess-input" value={input} onChange={(event) => setInput(event.target.value)} maxLength={30} placeholder="想到什么词？" disabled={submitting} autoComplete="off" /><button type="submit" disabled={submitting}>{submitting ? <span className="button-spinner" /> : <>提交猜测 <span>↗</span></>}</button></div><p>中文词语 · 最多 30 个字</p></form> : <div className={`result-card ${game?.status === 'won' ? 'win' : 'lose'}`}><span className="result-icon">{game?.status === 'won' ? '✦' : '☄'}</span><div><span className="section-kicker">本局答案</span><strong>{game?.answer || '答案已由服务端揭晓'}</strong></div><button onClick={() => void startGame()}>再来一局 <span>↗</span></button></div>}

      <footer><span>由 AI 语义模型驱动</span><span className="footer-separator">·</span><span>每局都是新的挑战</span></footer>
    </main>
  )
}

export default App
