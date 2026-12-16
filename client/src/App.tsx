import { useEffect, useState } from "react";
import { Phone, AudioLines, ExternalLink, Globe, Newspaper, Mic, MicOff, PhoneOff, RefreshCw, Settings2, Square, Volume2, VolumeX, Waves, X } from "lucide-react";
import { AudioOrb } from "./components/AudioOrb";
import { Transcript } from "./components/Transcript";
import { useBrowserAgent } from "./hooks/useBrowserAgent";
import { useRealtimeSession, VOICES } from "./hooks/useRealtimeSession";
import type { VoiceName } from "./hooks/useRealtimeSession";
import type { AgentState } from "./types";
import "./browserAgent.css";

const CONSENT_KEY = "vox.consent";
const readConsent = () => { try { return localStorage.getItem(CONSENT_KEY) === "yes"; } catch { return false; } };

const labels: Record<AgentState, string> = {
  disconnected: "Ready when you are", connecting: "Connecting…", listening: "Listening", thinking: "Thinking…", speaking: "Speaking", error: "Connection issue"
};

export default function App() {
  const browser = useBrowserAgent();
  const session = useRealtimeSession({ runBrowserTool: browser.runTool });
  const [showSettings, setShowSettings] = useState(false);
  const [company, setCompany] = useState<{ companyName: string; phoneNumber: string | null; agent: VoiceName } | null>(null);
  // The company picks the agent and may publish a phone number; load both for the header.
  useEffect(() => {
    fetch("/api/agent").then((r) => r.ok ? r.json() : null).then((info) => {
      if (!info || !Object.hasOwn(VOICES, info.agent)) return;
      setCompany({ companyName: info.companyName || "", phoneNumber: info.phoneNumber || null, agent: info.agent });
      session.setVoice(info.agent, "(The company changed the agent. Introduce yourself by your new name in one short line.)");
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const companyLabel = company?.companyName || "the company";
  const [showStart, setShowStart] = useState(false);
  const [eligibilityConfirmed, setEligibilityConfirmed] = useState(readConsent);
  const [elapsed, setElapsed] = useState("00:00");

  useEffect(() => {
    if (!session.startedAt) { setElapsed("00:00"); return; }
    const update = () => { const sec = Math.floor((Date.now() - session.startedAt!) / 1000); setElapsed(`${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`); };
    update(); const timer = window.setInterval(update, 1000); return () => window.clearInterval(timer);
  }, [session.startedAt]);
  useEffect(() => {
    if (session.state === "disconnected" || session.state === "error") browser.cancelPending();
  }, [session.state, browser.cancelPending]);

  const active = session.state !== "disconnected" && session.state !== "error";
  const textMode = session.responseMode === "text";
  // The data notice is shown once. Vox learns the user's name by asking out loud.
  const requestStart = () => {
    if (eligibilityConfirmed) { void session.start(); return; }
    setShowStart(true);
  };
  const confirmStart = () => {
    try { localStorage.setItem(CONSENT_KEY, "yes"); } catch { /* storage unavailable */ }
    setEligibilityConfirmed(true);
    setShowStart(false);
    void session.start();
  };
  const stateLabel = session.speakingAgent
    ? (session.state === "speaking" ? `${session.speakingAgent} is speaking` : `${session.speakingAgent} is joining…`)
    : active && session.state === "speaking" && !textMode ? `${session.voice} is speaking`
    : session.state === "speaking" && textMode ? "Writing…" : labels[session.state];
  const hint = session.state === "disconnected" ? "Talk naturally. Interrupt anytime."
    : session.state === "connecting" ? "Setting up a secure audio line"
    : session.state === "error" ? "Tap retry to reconnect"
    : session.state === "speaking" ? (textMode ? "Text-only replies are on" : "Speak to interrupt")
    : session.state === "thinking" ? "One moment…" : "Go ahead, I'm here";

  return <main className="app">
    <header className="bar">
      <span className="brand"><span className="brand-mark"><AudioLines size={16}/></span><span>{company?.companyName || <>vox<span className="brand-dot">.</span></>}</span></span>
      {company?.phoneNumber && <a className="phone-pill" href={`tel:${company.phoneNumber.replace(/[^+\d]/g, "")}`} title="Call our voice agent"><Phone size={13}/><span>{company.phoneNumber}</span></a>}
      <span className={`pill ${active ? "on" : ""}`}><span className="dot"/>{active ? elapsed : session.state === "error" ? "Offline" : "AI voice"}</span>
      <button className={`news-toggle ${session.liveNews ? "on" : ""}`} onClick={() => session.setLiveNews(!session.liveNews)} aria-pressed={session.liveNews} title={session.liveNews ? "Live news is on: Vox can read the latest news feed and search the web" : "Live news is off: Vox has no internet access"}><Newspaper size={15}/><span className="news-label">Live news</span><span className="switch"/></button>
      <button className="icon-btn" onClick={() => setShowSettings(true)} title="Settings and privacy" aria-label="Settings and privacy"><Settings2 size={18}/></button>
    </header>

    <div className="layout">
      <section className="stage">
        <div className={`orb state-${session.state}`}><AudioOrb state={session.state} level={session.level}/></div>
        <div className="stage-copy">
          <h1>{stateLabel}</h1>
          <p>{hint}</p>
        </div>
        {active && <div className="roster" aria-label="Agents in this call">
          {[session.voice, ...session.guests].map((name, i) => {
            const talking = session.speakingAgent ? session.speakingAgent === name : i === 0 && session.state === "speaking";
            return <span key={name} className={`roster-chip ${talking ? "talking" : ""}`}>
              <span className={`agent-avatar ${VOICES[name].gender}`}>{name[0]}</span>{name}{i === 0 && <small>host</small>}
              {i > 0 && <button onClick={() => session.dismissGuest(name)} aria-label={`Remove ${name} from the call`}><X size={12}/></button>}
            </span>;
          })}
        </div>}
        {session.pendingLink && <div className="link-card" role="status">
        <a className="link-open" href={session.pendingLink.url} target="_blank" rel="noopener noreferrer" onClick={() => window.setTimeout(session.clearLink, 300)}><ExternalLink size={16}/>{session.pendingLink.label}</a>
        <button className="icon-btn" onClick={session.clearLink} aria-label="Dismiss"><X size={16}/></button>
      </div>}
        {session.error && <div className="error" role="alert"><X size={14}/><span>{session.error}</span></div>}
      </section>

      <section className="dock" aria-label="Call controls">
        {!active ? <button className="start" onClick={requestStart} disabled={session.state === "connecting"}>
          <Mic size={18}/>{session.state === "connecting" ? "Connecting…" : session.state === "error" ? "Retry" : "Start talking"}
        </button> : <>
          <button className={`ctl ${session.muted ? "off" : ""}`} onClick={session.toggleMute} title={session.muted ? "Unmute" : "Mute"} aria-label={session.muted ? "Unmute microphone" : "Mute microphone"}>{session.muted ? <MicOff size={19}/> : <Mic size={19}/>}</button>
          <button className={`ctl ${textMode ? "off" : ""}`} onClick={session.toggleResponseMode} title={textMode ? "Voice replies" : "Text-only replies"} aria-label={textMode ? "Enable spoken replies" : "Switch to text-only replies"}>{textMode ? <VolumeX size={19}/> : <Volume2 size={19}/>}</button>
          <button className={`ctl ${session.ambienceOn ? "" : "off"}`} onClick={session.toggleAmbience} title="Room ambience" aria-label={session.ambienceOn ? "Turn off room ambience" : "Turn on room ambience"} aria-pressed={session.ambienceOn}><Waves size={19}/></button>
          <button className="ctl" onClick={session.interrupt} disabled={session.state !== "speaking" || textMode} title="Stop audio" aria-label="Stop audio"><Square size={16}/></button>
          <button className="ctl end" onClick={session.end} title="End call" aria-label="End conversation"><PhoneOff size={19}/></button>
        </>}
      </section>

      <aside className="chat">
        <Transcript entries={session.transcript} visible/>
      </aside>
    </div>

    {showSettings && <div className="sheet-backdrop" onClick={() => setShowSettings(false)}>
      <section className="sheet" role="dialog" aria-modal="true" aria-label="Settings" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-head"><h2>Settings</h2><button className="icon-btn" onClick={() => setShowSettings(false)} aria-label="Close"><X size={18}/></button></div>
        <section className="voice-picker" aria-label="Agent">
          <div className="voice-head"><span>Agent</span><span className="fine">Chosen by {companyLabel}</span></div>
          <div className="voice-chip on"><strong>{session.voice}</strong><span>{VOICES[session.voice].gender === "male" ? "Male" : "Female"} · {VOICES[session.voice].style}</span></div>
        </section>
        <section className={`browser-agent-card ${browser.enabled ? "browser-agent-on" : ""}`} aria-label="Browser agent">
          <div className="browser-agent-heading"><span><Globe size={14}/> Browser agent</span><span>{browser.enabled ? "Enabled" : "Off"}</span></div>
          <p>{browser.status.connected ? `Authorized tab: ${browser.status.title || browser.status.origin}` : browser.status.message}</p>
          <div className="browser-agent-actions">
            <button onClick={browser.toggleEnabled} aria-pressed={browser.enabled}>{browser.enabled ? "Disable browser tools" : "Enable browser tools"}</button>
            <button className="browser-refresh" onClick={() => void browser.refresh()} title="Refresh extension status" aria-label="Refresh extension status"><RefreshCw size={13}/></button>
          </div>
          <small>Needs the VOX Browser Bridge extension from the repository’s browser-extension folder.</small>
        </section>
        <div className="sheet-grid">
          <div><span>Call</span><strong>{session.diagnostics.connection}</strong></div>
          <div><span>Replies</span><strong>{textMode ? "Text" : "Voice"}</strong></div>
          <div><span>Live news</span><strong>{session.liveNews ? "On" : "Off"}</strong></div>
          <div><span>Language</span><strong>{session.replyLanguage === "auto" ? "Auto-detect" : session.replyLanguage}</strong></div>
          <div className="wide"><span>Vox calls you</span><strong>{session.userName || "Will ask you"}</strong>{session.userName && <button className="link" onClick={session.forgetName}>Forget</button>}</div>
        </div>
        <p className="fine">Vox is an AI. Audio and transcripts go to Google Gemini; free-tier content may be reviewed and used to improve Google's services. Page text is shared only after you ask and confirm.</p>
      </section>
    </div>}

    {showStart && <div className="sheet-backdrop center">
      <form className="sheet start-sheet" role="dialog" aria-modal="true" aria-labelledby="start-title" onSubmit={(event) => { event.preventDefault(); confirmStart(); }}>
        <h2 id="start-title">Before we start</h2>
        <p className="fine">By starting, you confirm you're 18+ and outside the EEA, Switzerland and the UK. Google may use your audio, transcripts and responses to improve its services, and human reviewers may see them. Don't share sensitive information.</p>
        <div className="row">
          <button type="button" className="ghost" onClick={() => setShowStart(false)}>Cancel</button>
          <button type="submit" className="start" autoFocus>Agree and start</button>
        </div>
      </form>
    </div>}

    {browser.pendingConfirmation && <div className="browser-confirm-backdrop">
      <section className="browser-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="browser-confirm-title">
        <span className="eyebrow">{browser.pendingConfirmation.kind === "share-page" ? "PAGE DATA SHARING" : "BROWSER ACTION"}</span>
        <h2 id="browser-confirm-title">{browser.pendingConfirmation.title}</h2>
        <p>{browser.pendingConfirmation.details}</p>
        <div className="row">
          <button className="ghost" onClick={browser.cancelPending}>Cancel</button>
          <button className="start" onClick={() => void browser.confirmPending()}>{browser.pendingConfirmation.kind === "share-page" ? "Share once" : "Confirm submission"}</button>
        </div>
      </section>
    </div>}
  </main>;
}
