import { useEffect, useRef, useState } from "react";
import { Lock, Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { useRealtimeSession, VOICES } from "./hooks/useRealtimeSession";
import type { VoiceName } from "./hooks/useRealtimeSession";

const CONSENT_KEY = "vox.consent";
const readConsent = () => { try { return localStorage.getItem(CONSENT_KEY) === "yes"; } catch { return false; } };
const noBrowserTools = async () => ({ error: "Not available on calls." });

/** Indian-style ringback (400+450 Hz, ring-ring, pause) while the call connects. */
function useRingback(on: boolean) {
  const ref = useRef<{ ctx: AudioContext; gain: GainNode; timer: number } | null>(null);
  useEffect(() => {
    if (!on) return;
    let ctx: AudioContext;
    try { ctx = new AudioContext(); } catch { return; }
    const gain = ctx.createGain(); gain.gain.value = 0; gain.connect(ctx.destination);
    [400, 450].forEach((f) => { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(gain); o.start(); });
    const ring = () => {
      const t = ctx.currentTime;
      [[0, 0.4], [0.6, 1.0]].forEach(([a, b]) => { gain.gain.setTargetAtTime(0.06, t + a, 0.01); gain.gain.setTargetAtTime(0, t + b, 0.01); });
    };
    ring();
    const timer = window.setInterval(ring, 3000);
    ref.current = { ctx, gain, timer };
    return () => { window.clearInterval(timer); gain.gain.setTargetAtTime(0, ctx.currentTime, 0.02); window.setTimeout(() => void ctx.close().catch(() => undefined), 100); ref.current = null; };
  }, [on]);
}

export default function App() {
  const session = useRealtimeSession({ runBrowserTool: noBrowserTools });
  const [company, setCompany] = useState<{ companyName: string; phoneNumber: string | null } | null>(null);
  const [showConsent, setShowConsent] = useState(false);
  const [consented, setConsented] = useState(readConsent);
  const [elapsed, setElapsed] = useState("00:00");

  // The company picks the agent and may publish a phone number.
  useEffect(() => {
    fetch("/api/agent").then((r) => (r.ok ? r.json() : null)).then((info) => {
      if (!info || !Object.hasOwn(VOICES, info.agent)) return;
      setCompany({ companyName: info.companyName || "", phoneNumber: info.phoneNumber || null });
      session.setVoice(info.agent as VoiceName);
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session.startedAt) { setElapsed("00:00"); return; }
    const tick = () => { const sec = Math.floor((Date.now() - session.startedAt!) / 1000); setElapsed(`${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`); };
    tick(); const timer = window.setInterval(tick, 1000); return () => window.clearInterval(timer);
  }, [session.startedAt]);

  useEffect(() => { const t = window.setTimeout(session.prefetchToken, 900); return () => window.clearTimeout(t); }, [session.prefetchToken]);
  const connecting = session.state === "connecting";
  const inCall = session.state === "listening" || session.state === "thinking" || session.state === "speaking";
  const failed = session.state === "error";
  useRingback(connecting);

  const call = () => { if (consented) void session.start(); else setShowConsent(true); };
  const agree = () => {
    try { localStorage.setItem(CONSENT_KEY, "yes"); } catch { /* storage unavailable */ }
    setConsented(true); setShowConsent(false); void session.start();
  };

  const agent = session.voice;
  const companyName = company?.companyName || "";
  const status = connecting ? "Calling…" : inCall ? (session.muted ? `${elapsed} · Muted` : elapsed) : failed ? "Call failed" : "Tap to call";
  const talking = inCall && session.state === "speaking";

  return <main className={`dial ${inCall ? "in-call" : ""} ${connecting ? "ringing" : ""}`}>
    <header className="dial-top">
      <span className="dial-secure"><Lock size={12}/> {companyName ? `${companyName} · ` : ""}Voice call</span>
    </header>

    <section className="dial-who" aria-live="polite">
      <div className={`dial-avatar ${VOICES[agent].gender} ${talking ? "talking" : ""}`} style={{ ["--lvl" as string]: String(talking ? session.level : 0) }}>
        <span className="dial-ring r1"/><span className="dial-ring r2"/>
        <span className="dial-initial">{agent[0]}</span>
      </div>
      <h1 className="dial-name">{agent}</h1>
      <p className="dial-company">{companyName || "Customer support"}</p>
      <p className="dial-status">{status}</p>
      {session.guests.length > 0 && <p className="dial-guests">with {session.guests.join(", ")}</p>}
      {failed && session.error && <p className="dial-error" role="alert">{session.error}</p>}
    </section>

    <section className="dial-pad" aria-label="Call controls">
      {inCall || connecting ? <>
        <div className="dial-row">
          <button className={`dial-btn ${session.muted ? "on" : ""}`} onClick={session.toggleMute} disabled={!inCall} aria-pressed={session.muted} aria-label={session.muted ? "Unmute" : "Mute"}>
            <span>{session.muted ? <MicOff size={26}/> : <Mic size={26}/>}</span><small>{session.muted ? "Unmute" : "Mute"}</small>
          </button>
        </div>
        <button className="dial-end" onClick={session.end} aria-label="End call"><PhoneOff size={30}/></button>
      </> : <>
        <button className="dial-call" onPointerDown={session.prefetchToken} onClick={call} aria-label={`Call ${agent}`}><Phone size={30}/></button>
        {company?.phoneNumber && <a className="dial-alt" href={`tel:${company.phoneNumber.replace(/[^+\d]/g, "")}`}>or call {company.phoneNumber}</a>}
      </>}
    </section>

    {showConsent && <div className="sheet-backdrop center">
      <form className="sheet start-sheet" role="dialog" aria-modal="true" aria-labelledby="consent-title" onSubmit={(e) => { e.preventDefault(); agree(); }}>
        <h2 id="consent-title">Before we call</h2>
        <p className="fine">This call is handled by an AI voice assistant. By continuing, you confirm you're 18+ and outside the EEA, Switzerland and the UK. Google may use the audio to improve its services, and human reviewers may hear it. Don't share sensitive information.</p>
        <div className="row">
          <button type="button" className="ghost" onClick={() => setShowConsent(false)}>Cancel</button>
          <button type="submit" className="start" autoFocus>Agree and call</button>
        </div>
      </form>
    </div>}
  </main>;
}
