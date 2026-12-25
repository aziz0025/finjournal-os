import React, { useEffect, useRef, useState } from 'react';
import { api, describeError } from '../api.js';
import { aiReplyBlocks } from '../aiText.js';
import { ErrorBox } from '../components/ui.jsx';
import { translateText } from '../lib/i18n.js';

/** AI text as clean paragraphs/lists — never raw markdown bullets. */
function AiText({ text }) {
  const blocks = aiReplyBlocks(text);
  if (!blocks.length) return null;
  return (
    <div className="ai-text">
      {blocks.map((b, i) => (b.type === 'list' ? (
        <ul key={i}>{b.items.map((item, j) => <li key={j}>{item}</li>)}</ul>
      ) : <p key={i}>{b.text}</p>))}
    </div>
  );
}

const SUGGESTIONS = [
  'How did I do financially this month?',
  'Summarise my trading performance.',
  'Which strategy performs best for me?',
  'Where am I spending the most?',
];

export default function AiAssistant() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const logRef = useRef(null);

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }); }, [messages, busy]);

  async function send(text) {
    const message = (text ?? input).trim();
    if (!message || busy) return;
    setInput(''); setError(''); setBusy(true);
    setMessages((m) => [...m, { role: 'user', text: message }]);
    try {
      // A configured AI provider can think for a while — allow up to two minutes.
      const res = await api('/ai/chat', { method: 'POST', body: { message }, timeoutMs: 120000 });
      setMessages((m) => [...m, { role: 'ai', text: res?.reply || 'No reply received.', source: res?.source }]);
    } catch (e) {
      setError(describeError(e));
      setMessages((m) => [...m, { role: 'ai', text: 'Sorry — the assistant could not answer right now. Your data is unchanged.', source: 'fallback' }]);
    } finally { setBusy(false); }
  }

  return (
    <div>
      <div className="page-head">
        <h2>AI Assistant</h2>
        <p className="page-intro intro-text">Ask about your finances and trading. Answers are worked out from your own FinJournal OS data only — an offline summary of your figures, or your configured AI provider if one is set up.</p>
      </div>
      <ErrorBox message={error} />
      <div className="card section-box ai-section-box">
        <div className="chat-log" ref={logRef}>
          {!messages.length && (
            <div className="ai-empty">
              <p className="empty-title">Your private finance &amp; trading coach</p>
              <p className="muted" style={{ lineHeight: 1.65, marginBottom: 12 }}>
                Ask in plain words and the assistant answers from <strong>your own
                FinJournal OS data only</strong> — this month's income and spending,
                where the money went, your win rate, best strategy or session, and
                what to watch next. By default this is an offline summary of your
                figures, worked out inside FinJournal OS; if your administrator has
                configured an AI provider, only the figures needed for the answer
                are sent to it. It can explain and summarise,
                but it never changes your records and it is not financial advice —
                you always make the final decision.
              </p>
              <p className="muted" style={{ marginBottom: 12 }}>No conversation yet. Try one of these:</p>
              <div className="row ai-suggestions">{SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="btn btn-ghost btn-sm ai-suggestion-btn"
                  disabled={busy} onClick={() => send(translateText(s))}>{s}</button>
              ))}</div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg chat-bubble ${m.role === 'user' ? 'msg-user chat-bubble-user' : 'msg-ai chat-bubble-ai'}`}
              {...(m.role === 'user' ? { 'data-no-translate': true } : {})}>
              {m.role === 'ai' ? <AiText text={m.text} /> : m.text}
              {m.role === 'ai' && m.source && (
                <div style={{ marginTop: 8 }}>
                  <span className="badge">{['offline', 'fallback'].includes(m.source) ? 'Offline summary' : 'AI summary'}</span>
                </div>
              )}
            </div>
          ))}
          {busy && <div className="msg msg-ai chat-bubble chat-bubble-ai"><span className="muted">Thinking…</span></div>}
        </div>
        <div className="chat-input">
          <textarea value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask a question"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} aria-label="Message" />
          <button type="button" className={`btn btn-gold ai-send-btn${busy || !input.trim() ? ' is-disabled' : ''}`}
            disabled={busy || !input.trim()} aria-disabled={busy || !input.trim() || undefined}
            onClick={() => send()}>Send</button>
        </div>
        {messages.length > 0 && <button className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setMessages([])}>Clear conversation</button>}
      </div>
    </div>
  );
}
