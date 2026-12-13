// Project Manager tab: the AI project assistant of a project.
//   Inbox     customer message in -> drafted reply (checked against the project data) -> a person approves
//   Meetings  e-mail the customer for availability, read the answer, confirm with a calendar invite
//   Technical data   the values the assistant may quote (seal, seal system, motor, pump, coupling)
//   Contacts & settings
//
// NOTE: written without backtick (template literal) strings on purpose.

import { useEffect, useState } from "react";

import api from "../api";
import "./project-manager.css";

const TOPICS = [
  { value: "seal", label: "Seal" },
  { value: "seal_system", label: "Seal system" },
  { value: "motor", label: "Motor" },
  { value: "pump", label: "Pump" },
  { value: "coupling", label: "Coupling" },
];

const CATEGORIES = ["seal", "seal_system", "motor", "pump", "coupling", "other"];

function errorText(err, fallback) {
  return (err && err.response && err.response.data && err.response.data.message) || fallback;
}

function when(value) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function speak(text) {
  try {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new window.SpeechSynthesisUtterance(String(text || "")));
  } catch (ignore) {
    // no speech support in this browser
  }
}

export default function ProjectManagerTab({ projectId }) {
  const [data, setData] = useState(null);
  const [section, setSection] = useState("inbox");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");

  const base = "/project-manager/" + projectId;

  async function load() {
    try {
      const response = await api.get(base + "/overview");
      setData(response.data);
    } catch (err) {
      setError(errorText(err, "Unable to load the Project Manager."));
    }
  }

  useEffect(function () {
    setData(null);
    load();
  }, [projectId]);

  async function run(label, fn, done) {
    try {
      setBusy(label);
      setError("");
      setNotice("");
      const result = await fn();
      if (done) setNotice(done);
      await load();
      return result;
    } catch (err) {
      setError(errorText(err, "Something went wrong."));
      return null;
    } finally {
      setBusy("");
    }
  }

  if (!data) {
    return (
      <div className="pm-wrap">
        {error ? <div className="pm-error">{error}</div> : <div className="pm-muted">Loading the Project Manager...</div>}
      </div>
    );
  }

  const canManage = data.status.can_manage;

  return (
    <div className="pm-wrap">
      <div className="pm-head">
        <div>
          <h3>Project Manager</h3>
          <p>
            AI assistant of {data.settings.company_name}. It answers only from this project's data, says that it is an AI, and
            {data.settings.autonomy === "AUTO_SCHEDULING"
              ? " sends meeting e-mails by itself; every technical answer waits for a person."
              : " waits for a person to approve every message."}
          </p>
        </div>
        <div className="pm-chips">
          <span className={data.status.ai ? "pm-chip pm-on" : "pm-chip pm-off"}>{data.status.ai ? "AI on" : "AI off (no API key)"}</span>
          <span className={data.status.email ? "pm-chip pm-on" : "pm-chip pm-off"}>{data.status.email ? "E-mail ready" : "E-mail not set up"}</span>
          <span className={data.status.whatsapp ? "pm-chip pm-on" : "pm-chip pm-off"}>{data.status.whatsapp ? "WhatsApp ready" : "WhatsApp not set up"}</span>
        </div>
      </div>

      {error && <div className="pm-error">{error}<button onClick={function () { setError(""); }}>×</button></div>}
      {notice && <div className="pm-notice">{notice}<button onClick={function () { setNotice(""); }}>×</button></div>}

      <div className="pm-tabs">
        {[["inbox", "Inbox & drafts (" + data.drafts.length + ")"], ["meetings", "Meetings (" + data.meetings.length + ")"], ["facts", "Technical data (" + data.facts.length + ")"], ["setup", "Contacts & settings"]].map(function (t) {
          return (
            <button key={t[0]} className={section === t[0] ? "pm-tab pm-tab-on" : "pm-tab"} onClick={function () { setSection(t[0]); }}>{t[1]}</button>
          );
        })}
      </div>

      {section === "inbox" && <Inbox data={data} base={base} run={run} busy={busy} canManage={canManage} />}
      {section === "meetings" && <Meetings data={data} base={base} run={run} busy={busy} canManage={canManage} />}
      {section === "facts" && <Facts data={data} base={base} run={run} busy={busy} canManage={canManage} />}
      {section === "setup" && <Setup data={data} base={base} run={run} busy={busy} canManage={canManage} />}
    </div>
  );
}

// ---------------------------------------------------------------- inbox

function Inbox({ data, base, run, busy, canManage }) {
  const [contactId, setContactId] = useState("");
  const [channel, setChannel] = useState("EMAIL");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [edits, setEdits] = useState({});
  const [open, setOpen] = useState(null);
  const [thread, setThread] = useState(null);

  async function submit() {
    const result = await run("incoming", function () {
      return api.post(base + "/incoming", { contact_id: contactId || null, channel: channel, subject: subject, body: body });
    }, "Message stored. A drafted reply is waiting below.");
    if (result) { setBody(""); setSubject(""); }
  }

  async function openThread(id) {
    try {
      const response = await api.get(base + "/conversations/" + id + "/messages");
      setThread(response.data);
    } catch (err) {
      setThread(null);
    }
  }

  return (
    <div className="pm-grid">
      <section className="pm-card">
        <h4>Customer message received</h4>
        <p className="pm-muted">Paste an e-mail or WhatsApp message. The assistant finds the documents and equipment it mentions and drafts a reply from your project data.</p>
        <div className="pm-row">
          <select value={contactId} onChange={function (e) { setContactId(e.target.value); }}>
            <option value="">Contact (optional)</option>
            {data.contacts.map(function (c) { return <option key={c.id} value={c.id}>{c.name}{c.company ? " - " + c.company : ""}</option>; })}
          </select>
          <select value={channel} onChange={function (e) { setChannel(e.target.value); }}>
            <option value="EMAIL">E-mail</option>
            <option value="WHATSAPP">WhatsApp</option>
          </select>
        </div>
        <input type="text" placeholder="Subject" value={subject} onChange={function (e) { setSubject(e.target.value); }} />
        <textarea rows={6} placeholder="Paste the customer's message here..." value={body} onChange={function (e) { setBody(e.target.value); }} />
        <button className="pm-primary" disabled={!body.trim() || busy === "incoming"} onClick={submit}>{busy === "incoming" ? "Drafting..." : "Draft a reply"}</button>
      </section>

      <section className="pm-card">
        <h4>Drafts waiting for a person ({data.drafts.length})</h4>
        {data.drafts.length === 0 && <p className="pm-muted">No drafts waiting.</p>}
        {data.drafts.map(function (m) {
          const text = edits[m.id] !== undefined ? edits[m.id] : m.body;
          const g = m.grounding || {};
          const cited = (g.cited || []).map(function (id) { return (g.citations || {})[id] || id; });
          return (
            <div key={m.id} className={m.needs_human ? "pm-draft pm-attention" : "pm-draft"}>
              <div className="pm-draft-top">
                <strong>{m.contact_name || "No contact"} · {m.channel === "WHATSAPP" ? "WhatsApp" : "E-mail"}{m.subject ? " · " + m.subject : ""}</strong>
                <span className="pm-muted">{when(m.created_at)}</span>
              </div>
              {m.needs_human ? (
                <div className="pm-flag">Needs a person: {m.needs_human_reason || "please check before sending"}</div>
              ) : (
                <div className="pm-ok">Drafted from the project data and checked.</div>
              )}
              <textarea rows={7} value={text} onChange={function (e) { const v = e.target.value; setEdits(function (cur) { const n = Object.assign({}, cur); n[m.id] = v; return n; }); }} placeholder="Write the reply here..." />
              {cited.length > 0 && <div className="pm-cited">Based on: {cited.map(function (c, i) { return <span key={i} className="pm-pill">{c}</span>; })}</div>}
              {g.context_text && (
                <div>
                  <button className="pm-link" onClick={function () { setOpen(open === m.id ? null : m.id); }}>{open === m.id ? "Hide" : "Show"} what the assistant was given</button>
                  {open === m.id && <pre className="pm-context">{g.context_text}</pre>}
                </div>
              )}
              <div className="pm-actions">
                <button className="pm-primary" disabled={!canManage || !text.trim() || busy === "send" + m.id} title={canManage ? "" : "Only administrators and document controllers can send"}
                  onClick={function () { run("send" + m.id, function () { return api.post(base + "/messages/" + m.id + "/send", { body: text }); }, "Sent."); }}>
                  {busy === "send" + m.id ? "Sending..." : "Approve & send"}
                </button>
                <button className="pm-ghost" disabled={!canManage} onClick={function () { run("reject" + m.id, function () { return api.post(base + "/messages/" + m.id + "/reject"); }, "Draft rejected."); }}>Reject</button>
                <button className="pm-ghost" onClick={function () { speak(text); }} title="Read the reply aloud">🔊 Read aloud</button>
              </div>
            </div>
          );
        })}
      </section>

      <section className="pm-card pm-wide">
        <h4>Conversations</h4>
        <div className="pm-list">
          {data.conversations.length === 0 && <p className="pm-muted">No conversations yet.</p>}
          {data.conversations.map(function (c) {
            return (
              <button key={c.id} className="pm-item" onClick={function () { openThread(c.id); }}>
                <strong>{c.contact_name || "No contact"}</strong>
                <span>{c.subject || c.channel} · {when(c.last_message_at)}{c.open_drafts ? " · " + c.open_drafts + " draft(s)" : ""}</span>
              </button>
            );
          })}
        </div>
        {thread && (
          <div className="pm-thread">
            {thread.messages.map(function (m) {
              return (
                <div key={m.id} className={m.direction === "IN" ? "pm-msg pm-in" : "pm-msg pm-out"}>
                  <div className="pm-muted">{m.direction === "IN" ? "Customer" : "Assistant"} · {m.status} · {when(m.created_at)}</div>
                  <div className="pm-body">{m.body}</div>
                  {m.error_message && <div className="pm-flag">{m.error_message}</div>}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- meetings

function Meetings({ data, base, run, busy, canManage }) {
  const [contactId, setContactId] = useState("");
  const [title, setTitle] = useState("");
  const [agenda, setAgenda] = useState("");
  const [topics, setTopics] = useState([]);
  const [replies, setReplies] = useState({});

  function toggle(value) {
    setTopics(function (cur) { return cur.indexOf(value) !== -1 ? cur.filter(function (x) { return x !== value; }) : cur.concat([value]); });
  }

  return (
    <div className="pm-grid">
      <section className="pm-card">
        <h4>Ask the customer for a meeting</h4>
        <p className="pm-muted">The assistant e-mails four times inside your working hours. When the customer answers, paste the reply: it reads it, confirms the slot and sends a calendar invite.</p>
        <select value={contactId} onChange={function (e) { setContactId(e.target.value); }}>
          <option value="">Choose a contact with an e-mail address</option>
          {data.contacts.filter(function (c) { return c.email; }).map(function (c) { return <option key={c.id} value={c.id}>{c.name} ({c.email})</option>; })}
        </select>
        <input type="text" placeholder="Meeting title, e.g. Seal system and coupling review" value={title} onChange={function (e) { setTitle(e.target.value); }} />
        <div className="pm-topics">
          {TOPICS.map(function (t) {
            return <label key={t.value}><input type="checkbox" checked={topics.indexOf(t.value) !== -1} onChange={function () { toggle(t.value); }} /> {t.label}</label>;
          })}
        </div>
        <textarea rows={4} placeholder="Agenda (optional)" value={agenda} onChange={function (e) { setAgenda(e.target.value); }} />
        <button className="pm-primary" disabled={!canManage || !contactId || !title.trim() || busy === "propose"}
          onClick={function () {
            run("propose", function () { return api.post(base + "/meetings", { contact_id: contactId, title: title, topics: topics, agenda: agenda }); },
              data.settings.autonomy === "AUTO_SCHEDULING" ? "Availability request sent." : "Availability request drafted. Approve it in Inbox & drafts.");
          }}>
          {busy === "propose" ? "Working..." : "Request availability by e-mail"}
        </button>
      </section>

      <section className="pm-card">
        <h4>Meetings</h4>
        {data.meetings.length === 0 && <p className="pm-muted">No meetings yet.</p>}
        {data.meetings.map(function (m) {
          return (
            <div key={m.id} className="pm-meeting">
              <div className="pm-draft-top">
                <strong>{m.title}</strong>
                <span className={"pm-status pm-" + String(m.status).toLowerCase()}>{m.status}</span>
              </div>
              <div className="pm-muted">{m.contact_name || ""}{m.topics && m.topics.length ? " · " + m.topics.map(function (t) { return String(t).replace("_", " "); }).join(", ") : ""}</div>
              {m.status === "CONFIRMED" && <div className="pm-ok">Confirmed: {when(m.confirmed_start)} ({m.timezone})</div>}
              {m.status === "PROPOSED" && (
                <div>
                  <ol className="pm-slots">{(m.proposed_slots || []).map(function (s, i) { return <li key={i}>{s.label}</li>; })}</ol>
                  <textarea rows={3} placeholder="Paste the customer's answer here..." value={replies[m.id] || ""} onChange={function (e) { const v = e.target.value; setReplies(function (cur) { const n = Object.assign({}, cur); n[m.id] = v; return n; }); }} />
                  <div className="pm-actions">
                    <button className="pm-primary" disabled={!canManage || !(replies[m.id] || "").trim() || busy === "reply" + m.id}
                      onClick={function () { run("reply" + m.id, function () { return api.post(base + "/meetings/" + m.id + "/reply", { text: replies[m.id] }); }, "Reply processed. Check Inbox & drafts for the message to send."); }}>
                      {busy === "reply" + m.id ? "Reading..." : "Process the customer's answer"}
                    </button>
                    <button className="pm-ghost" disabled={!canManage} onClick={function () { run("cancel" + m.id, function () { return api.post(base + "/meetings/" + m.id + "/cancel"); }, "Meeting cancelled."); }}>Cancel</button>
                  </div>
                </div>
              )}
              {m.status === "CONFIRMED" && (
                <div className="pm-actions"><button className="pm-ghost" disabled={!canManage} onClick={function () { run("cancel" + m.id, function () { return api.post(base + "/meetings/" + m.id + "/cancel"); }, "Meeting cancelled."); }}>Cancel meeting</button></div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- technical data

function Facts({ data, base, run, busy, canManage }) {
  const empty = { equipment_tag: "", category: "seal", fact_key: "", fact_value: "", unit: "", source_note: "" };
  const [form, setForm] = useState(empty);

  function set(key, value) { setForm(function (cur) { const n = Object.assign({}, cur); n[key] = value; return n; }); }

  return (
    <div className="pm-grid">
      <section className="pm-card">
        <h4>Add a technical value</h4>
        <p className="pm-muted">Only these values can be quoted to a customer. Engineering marks each one as verified; an unverified value always sends the reply to a person.</p>
        <input type="text" placeholder="Equipment tag, e.g. 110-P-003" value={form.equipment_tag} onChange={function (e) { set("equipment_tag", e.target.value); }} />
        <select value={form.category} onChange={function (e) { set("category", e.target.value); }}>
          {CATEGORIES.map(function (c) { return <option key={c} value={c}>{c.replace("_", " ")}</option>; })}
        </select>
        <input type="text" placeholder="Name, e.g. API plan / design pressure" value={form.fact_key} onChange={function (e) { set("fact_key", e.target.value); }} />
        <div className="pm-row">
          <input type="text" placeholder="Value" value={form.fact_value} onChange={function (e) { set("fact_value", e.target.value); }} />
          <input type="text" placeholder="Unit" value={form.unit} onChange={function (e) { set("unit", e.target.value); }} />
        </div>
        <input type="text" placeholder="Source, e.g. datasheet MZ-010-SUL-IC-DAT-S00002 sheet 1" value={form.source_note} onChange={function (e) { set("source_note", e.target.value); }} />
        <button className="pm-primary" disabled={!canManage || !form.equipment_tag.trim() || !form.fact_key.trim() || !form.fact_value.trim() || busy === "fact"}
          onClick={async function () { const r = await run("fact", function () { return api.post(base + "/facts", form); }, "Value saved (not verified yet)."); if (r) setForm(empty); }}>Save value</button>
      </section>

      <section className="pm-card pm-wide">
        <h4>Values the assistant may quote ({data.facts.length})</h4>
        <div className="pm-table-wrap">
          <table className="pm-table">
            <thead><tr><th>Tag</th><th>Category</th><th>Name</th><th>Value</th><th>Source</th><th>Verified</th><th></th></tr></thead>
            <tbody>
              {data.facts.map(function (f) {
                return (
                  <tr key={f.id}>
                    <td>{f.equipment_tag}</td>
                    <td>{String(f.category).replace("_", " ")}</td>
                    <td>{f.fact_key}</td>
                    <td><strong>{f.fact_value}{f.unit ? " " + f.unit : ""}</strong></td>
                    <td>{f.source_note || ""}</td>
                    <td>
                      <label><input type="checkbox" checked={Boolean(f.verified)} disabled={!canManage}
                        onChange={function (e) { run("verify" + f.id, function () { return api.post(base + "/facts/" + f.id + "/verify", { verified: e.target.checked }); }); }} /> {f.verified ? "Yes" : "No"}</label>
                    </td>
                    <td><button className="pm-link" disabled={!canManage} onClick={function () { if (window.confirm("Remove this value?")) run("del" + f.id, function () { return api.delete(base + "/facts/" + f.id); }); }}>Remove</button></td>
                  </tr>
                );
              })}
              {data.facts.length === 0 && <tr><td colSpan={7} className="pm-muted">No values yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- contacts & settings

function Setup({ data, base, run, busy, canManage }) {
  const [settings, setSettings] = useState(data.settings);
  const [contact, setContact] = useState({ name: "", email: "", whatsapp_number: "", company: "", role_title: "" });

  function setS(key, value) { setSettings(function (cur) { const n = Object.assign({}, cur); n[key] = value; return n; }); }
  function setC(key, value) { setContact(function (cur) { const n = Object.assign({}, cur); n[key] = value; return n; }); }

  return (
    <div className="pm-grid">
      <section className="pm-card">
        <h4>Settings</h4>
        <label>Company name<input type="text" value={settings.company_name || ""} onChange={function (e) { setS("company_name", e.target.value); }} /></label>
        <label>Project manager (name used in messages)<input type="text" value={settings.sender_name || ""} onChange={function (e) { setS("sender_name", e.target.value); }} /></label>
        <label>Sender e-mail<input type="text" value={settings.sender_email || ""} onChange={function (e) { setS("sender_email", e.target.value); }} /></label>
        <label>Signature (optional)<textarea rows={3} value={settings.signature || ""} onChange={function (e) { setS("signature", e.target.value); }} /></label>
        <div className="pm-row">
          <label>Time zone<input type="text" value={settings.timezone || ""} onChange={function (e) { setS("timezone", e.target.value); }} /></label>
          <label>Meeting minutes<input type="number" value={settings.meeting_minutes} onChange={function (e) { setS("meeting_minutes", e.target.value); }} /></label>
        </div>
        <div className="pm-row">
          <label>Work starts (hour)<input type="number" value={settings.work_start_hour} onChange={function (e) { setS("work_start_hour", e.target.value); }} /></label>
          <label>Work ends (hour)<input type="number" value={settings.work_end_hour} onChange={function (e) { setS("work_end_hour", e.target.value); }} /></label>
        </div>
        <label>Meeting link (Teams / Meet / Zoom)<input type="text" value={settings.meeting_link || ""} onChange={function (e) { setS("meeting_link", e.target.value); }} /></label>
        <label>Who sends?
          <select value={settings.autonomy} onChange={function (e) { setS("autonomy", e.target.value); }}>
            <option value="APPROVAL">A person approves every message</option>
            <option value="AUTO_SCHEDULING">Meeting e-mails go out by themselves, technical answers wait for a person</option>
          </select>
        </label>
        <button className="pm-primary" disabled={!canManage || busy === "settings"} onClick={function () { run("settings", function () { return api.put(base + "/settings", settings); }, "Settings saved."); }}>Save settings</button>
      </section>

      <section className="pm-card">
        <h4>Customer contacts</h4>
        <input type="text" placeholder="Name" value={contact.name} onChange={function (e) { setC("name", e.target.value); }} />
        <input type="text" placeholder="E-mail" value={contact.email} onChange={function (e) { setC("email", e.target.value); }} />
        <input type="text" placeholder="WhatsApp number with country code, e.g. 919812345678" value={contact.whatsapp_number} onChange={function (e) { setC("whatsapp_number", e.target.value); }} />
        <div className="pm-row">
          <input type="text" placeholder="Company" value={contact.company} onChange={function (e) { setC("company", e.target.value); }} />
          <input type="text" placeholder="Role" value={contact.role_title} onChange={function (e) { setC("role_title", e.target.value); }} />
        </div>
        <button className="pm-primary" disabled={!canManage || !contact.name.trim() || busy === "contact"}
          onClick={async function () { const r = await run("contact", function () { return api.post(base + "/contacts", contact); }, "Contact added."); if (r) setContact({ name: "", email: "", whatsapp_number: "", company: "", role_title: "" }); }}>Add contact</button>
        <div className="pm-list">
          {data.contacts.map(function (c) {
            return (
              <div key={c.id} className="pm-item">
                <strong>{c.name}{c.company ? " · " + c.company : ""}</strong>
                <span>{[c.email, c.whatsapp_number].filter(Boolean).join(" · ")}</span>
                <button className="pm-link" disabled={!canManage} onClick={function () { if (window.confirm("Remove " + c.name + "?")) run("rc" + c.id, function () { return api.delete(base + "/contacts/" + c.id); }); }}>Remove</button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
