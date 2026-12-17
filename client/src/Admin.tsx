import { useEffect, useRef, useState } from "react";
import { AudioLines, FileText, LogOut, Phone, Save, Trash2, Upload } from "lucide-react";

type Voices = Record<string, { gender: "male" | "female"; style: string }>;
type Settings = { agent: string; companyName: string; purpose: string; greeting: string; allowGroup: boolean; liveNews: boolean; phoneEnabled: boolean };
type Doc = { id: string; name: string; type: string; chars: number; chunkCount: number; uploadedAt: string };
type PhoneInfo = { number: string; configured: boolean; outboundConfigured: boolean; signatureCheck: boolean; webhookUrl: string; enabled: boolean; activeCalls: number };
type Data = { settings: Settings; voices: Voices; phone: PhoneInfo; knowledge: Doc[]; supported: string[] };

const TOKEN_KEY = "voxii.adminToken";
const PERSONALITY: Record<string, string> = {
  Charon: "Calm, composed lead", Algieba: "Thoughtful analyst", Puck: "Playful, upbeat", Fenrir: "Bold motivator",
  Sulafat: "Warm and caring", Aoede: "Creative, gentle", Kore: "Decisive strategist", Leda: "Young and curious"
};

export default function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || "");
  const [draftToken, setDraftToken] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [callTo, setCallTo] = useState("");
  const [callPurpose, setCallPurpose] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const api = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(path, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) { sessionStorage.removeItem(TOKEN_KEY); setToken(""); }
    if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
    return payload;
  };

  useEffect(() => {
    if (!token) return;
    api("/api/admin/settings").then((d: Data) => { setData(d); setForm(d.settings); }).catch((e) => setStatus(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const save = async (patch: Partial<Settings> = {}) => {
    if (!form) return;
    setBusy(true); setStatus("");
    try {
      const { settings } = await api("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, ...patch }) });
      setForm(settings); setData((d) => d && { ...d, settings }); setStatus("Saved. New calls use these settings.");
    } catch (e) { setStatus((e as Error).message); } finally { setBusy(false); }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true); setStatus("");
    try {
      for (const file of Array.from(files)) {
        setStatus(`Uploading ${file.name}…`);
        const { knowledge } = await api("/api/admin/knowledge", { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) }, body: file });
        setData((d) => d && { ...d, knowledge });
      }
      setStatus("Dataset updated. New calls use it.");
    } catch (e) { setStatus((e as Error).message); } finally { setBusy(false); if (fileInput.current) fileInput.current.value = ""; }
  };

  const remove = async (doc: Doc) => {
    if (!window.confirm(`Remove ${doc.name} from the dataset?`)) return;
    try { const { knowledge } = await api(`/api/admin/knowledge/${doc.id}`, { method: "DELETE" }); setData((d) => d && { ...d, knowledge }); }
    catch (e) { setStatus((e as Error).message); }
  };

  const placeCall = async () => {
    const to = callTo.trim(), purpose = callPurpose.trim();
    if (!to || !purpose) { setStatus("Enter an international number and the reason for the call."); return; }
    if (!window.confirm(`Have ${form?.agent || "the agent"} call ${to} now? Twilio charges may apply.`)) return;
    setBusy(true); setStatus("Placing outbound call…");
    try {
      const result = await api("/api/admin/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to, purpose }) });
      setStatus(`Call ${result.status || "queued"} to ${result.to}.`);
      setCallPurpose("");
    } catch (e) { setStatus((e as Error).message); } finally { setBusy(false); }
  };

  if (!token) return <main className="admin admin-login">
    <form className="admin-card" onSubmit={(e) => { e.preventDefault(); sessionStorage.setItem(TOKEN_KEY, draftToken.trim()); setToken(draftToken.trim()); }}>
      <span className="brand"><span className="brand-mark"><AudioLines size={16}/></span>vox admin</span>
      <h1>Company sign-in</h1>
      <p className="fine">Enter the ADMIN_TOKEN set on the server.</p>
      <input className="name-input" type="password" autoFocus value={draftToken} onChange={(e) => setDraftToken(e.target.value)} placeholder="Admin token" autoComplete="current-password"/>
      {status && <p className="admin-status">{status}</p>}
      <button className="start" type="submit" disabled={draftToken.trim().length < 12}>Sign in</button>
    </form>
  </main>;

  if (!data || !form) return <main className="admin"><p className="fine">{status || "Loading…"}</p></main>;
  const { voices, phone, knowledge } = data;
  const set = (patch: Partial<Settings>) => setForm({ ...form, ...patch });

  return <main className="admin">
    <header className="admin-head">
      <span className="brand"><span className="brand-mark"><AudioLines size={16}/></span>vox admin</span>
      <a className="ghost" href="/">Open agent</a>
      <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => { sessionStorage.removeItem(TOKEN_KEY); setToken(""); setData(null); }}><LogOut size={16}/></button>
    </header>

    <section className="admin-card">
      <h2>1. Agent that talks to customers</h2>
      <p className="fine">Used on the website and the phone line. Customers can't change it.</p>
      {(["male", "female"] as const).map((g) => <div key={g} className="agent-group">
        <span className="agent-group-label">{g}</span>
        <div className="agent-grid">{Object.keys(voices).filter((v) => voices[v].gender === g).map((v) =>
          <button key={v} className={`agent-card ${form.agent === v ? "on" : ""}`} aria-pressed={form.agent === v} onClick={() => set({ agent: v })}>
            <span className={`agent-avatar ${g}`}>{v[0]}</span><strong>{v}</strong><span>{PERSONALITY[v] || voices[v].style}</span>{data.settings.agent === v && <em>Live</em>}
          </button>)}</div>
      </div>)}
    </section>

    <section className="admin-card">
      <h2>2. Purpose and context</h2>
      <label className="admin-field">Company name<input className="name-input" value={form.companyName} maxLength={80} onChange={(e) => set({ companyName: e.target.value })} placeholder="e.g. Jeevan Niti"/></label>
      <label className="admin-field">What is the agent for? How should it behave?
        <textarea className="admin-text" value={form.purpose} maxLength={8000} rows={9} onChange={(e) => set({ purpose: e.target.value })}
          placeholder={"e.g. You are the front desk for Jeevan Niti astrology consultations. Answer questions about our services, pricing and timings from the dataset, help callers book a consultation, and take their name and number if they want a call back. Never give medical or financial advice."}/>
        <small className="fine">{form.purpose.length}/8000</small></label>
      <label className="admin-field">Opening line (optional)<input className="name-input" value={form.greeting} maxLength={300} onChange={(e) => set({ greeting: e.target.value })} placeholder="e.g. Namaste, Jeevan Niti se Sulafat bol rahi hoon. Kaise madad karun?"/></label>
      <div className="admin-toggles">
        <label><input type="checkbox" checked={form.liveNews} onChange={(e) => set({ liveNews: e.target.checked })}/> Allow live news and web search</label>
        <label><input type="checkbox" checked={form.allowGroup} onChange={(e) => set({ allowGroup: e.target.checked })}/> Let the agent bring other agents into web calls</label>
        <label><input type="checkbox" checked={form.phoneEnabled} onChange={(e) => set({ phoneEnabled: e.target.checked })}/> Answer the phone line</label>
      </div>
      <button className="start" disabled={busy} onClick={() => void save()}><Save size={16}/> Save settings</button>
    </section>

    <section className="admin-card">
      <h2>3. Dataset</h2>
      <p className="fine">Upload what the agent should know: FAQs, services, prices, policies, product lists. Supported: {data.supported.join(", ")} (up to 8 MB each). A file with the same name replaces the old one.</p>
      <label className={`admin-drop ${busy ? "busy" : ""}`}>
        <Upload size={18}/> <span>Choose files to upload</span>
        <input ref={fileInput} type="file" multiple accept={data.supported.join(",")} onChange={(e) => void upload(e.target.files)} disabled={busy}/>
      </label>
      {knowledge.length ? <ul className="admin-docs">{knowledge.map((d) => <li key={d.id}>
        <FileText size={16}/><span><strong>{d.name}</strong><small>{d.chunkCount} sections · {(d.chars / 1000).toFixed(1)}k characters · {new Date(d.uploadedAt).toLocaleDateString()}</small></span>
        <button className="icon-btn" aria-label={`Remove ${d.name}`} onClick={() => void remove(d)}><Trash2 size={15}/></button></li>)}</ul>
        : <p className="fine">No dataset yet. The agent will follow the purpose above and say when it doesn't know something.</p>}
    </section>

    <section className="admin-card">
      <h2>4. Phone number</h2>
      <div className="admin-phone">
        <Phone size={18}/>
        <div>
          <strong>{phone.number || "No number yet"}</strong>
          <small className="fine">{phone.configured ? (phone.enabled ? `Live · ${phone.activeCalls} call(s) now` : "Configured, but answering is switched off above") : "Not set up yet: see the steps below"}</small>
        </div>
      </div>
      <ol className="admin-steps">
        <li>Buy a voice-capable number in the Twilio Console (Phone Numbers → Buy a number).</li>
        <li>Under that number's <em>Voice configuration</em>, set "A call comes in" to Webhook, HTTP POST: <code>{phone.webhookUrl}</code></li>
        <li>On the server set <code>TWILIO_ACCOUNT_SID</code>, <code>TWILIO_AUTH_TOKEN</code>, <code>TWILIO_PHONE_NUMBER</code> and <code>PUBLIC_URL</code>, then redeploy.</li>
      </ol>
      {!phone.signatureCheck && <p className="admin-warn">TWILIO_AUTH_TOKEN is not set, so calls are rejected in production.</p>}
      <div className="admin-outbound">
        <h3>Place an outbound agent call</h3>
        <p className="fine">The selected agent calls from {phone.number || "your Twilio number"}, introduces itself and the company, and follows the objective below. Use a full international number such as +919876543210.</p>
        <label className="admin-field">Number<input className="name-input" type="tel" value={callTo} onChange={(e) => setCallTo(e.target.value)} placeholder="+919876543210"/></label>
        <label className="admin-field">Purpose of this call<textarea className="admin-text" rows={4} maxLength={1000} value={callPurpose} onChange={(e) => setCallPurpose(e.target.value)} placeholder="Confirm tomorrow's consultation and answer questions about the appointment."/></label>
        <button className="start" disabled={busy || !phone.outboundConfigured || !callTo.trim() || !callPurpose.trim()} onClick={() => void placeCall()}><Phone size={16}/> Call now</button>
        {!phone.outboundConfigured && <p className="admin-warn">Outbound calling needs all four Twilio/server settings listed above.</p>}
      </div>
    </section>
    {status && <p className="admin-status" role="status">{status}</p>}
  </main>;
}
