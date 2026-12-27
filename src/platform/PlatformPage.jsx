// หน้าผู้ดูแลกลาง (?platform) — เพิ่ม/ปิดโรงเรียน และตั้งรหัสชั่วคราวให้ผู้ดูแลของโรงเรียน
// ไม่แสดงและไม่มีสิทธิ์อ่านข้อมูลการนิเทศของโรงเรียนใด
import { useEffect, useState } from "react";
import { doc, getDoc, collection, onSnapshot } from "firebase/firestore";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { db, auth } from "../firebase.js";
import { SCHOOL_ID_PATTERN, schoolUrl } from "../school.js";

const api = async (action, data) => {
  const token = await auth.currentUser.getIdToken();
  const res = await fetch("/api/users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...data }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `เรียกเซิร์ฟเวอร์ไม่สำเร็จ (${res.status})`);
  return out;
};

const tempPassword = () => {
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(crypto.getRandomValues(new Uint32Array(10)), x => c[x % c.length]).join("");
};

const EMPTY = { schoolId: "", name: "", domain: "", displayName: "", email: "" };
const FIELDS = [
  ["schoolId", "รหัสโรงเรียน (ใช้ในลิงก์ เปลี่ยนไม่ได้)", "เช่น banmi"],
  ["name", "ชื่อโรงเรียน", ""],
  ["domain", "โดเมนอีเมลโรงเรียน (ไม่บังคับ)", "school.ac.th"],
  ["displayName", "ชื่อ-สกุลผู้ดูแลระบบของโรงเรียน", ""],
  ["email", "อีเมลผู้ดูแลระบบ", ""],
];

// สไตล์ของหน้านี้ ใช้โทนน้ำเงินเดียวกับระบบหลัก
const STYLE = `
@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+Thai:wght@100..900&display=swap');
.pf{--font-th:'Noto Serif Thai',serif;min-height:100vh;background:#F1F5F9;color:#172554;font-family:var(--font-th);text-align:left}
.pf *{box-sizing:border-box}
.pf h1,.pf h2,.pf p{margin:0;font-family:inherit;letter-spacing:0}
.pf-head{background:radial-gradient(circle at 85% 0%,rgba(14,165,233,.45),transparent 45%),linear-gradient(135deg,#0F1A3D,#1E3A8A 55%,#2563EB);color:#fff;padding:22px 20px 76px}
.pf-wrap{max-width:1040px;margin:0 auto}
.pf-bar{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.pf-logo{width:52px;height:52px;border-radius:16px;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.25);display:flex;align-items:center;justify-content:center;font-size:27px;flex-shrink:0}
.pf-title{flex:1;min-width:200px}
.pf-head h1{color:#fff;font-size:21px;font-weight:800;line-height:1.35}
.pf-title p{color:#BFDBFE;font-size:13px}
.pf-user{display:flex;align-items:center;gap:10px;font-size:13px;color:#DBEAFE;flex-wrap:wrap}
.pf-out{background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.3);color:#fff;border-radius:10px;padding:8px 14px;cursor:pointer;font:600 13px var(--font-th)}
.pf-main{max-width:1040px;margin:-52px auto 0;padding:0 16px 40px}
.pf-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:16px}
.pf-stat{background:#fff;border-radius:16px;padding:14px 16px;box-shadow:0 10px 28px -16px rgba(15,26,61,.4)}
.pf-stat b{display:block;font-size:28px;line-height:1.2}
.pf-stat span{font-size:12.5px;color:#64748B}
.pf-grid{display:grid;grid-template-columns:minmax(0,380px) minmax(0,1fr);gap:16px;align-items:start}
.pf-card{background:#fff;border-radius:18px;padding:22px;box-shadow:0 10px 28px -18px rgba(15,26,61,.35)}
.pf-card h2{font-size:16px;font-weight:800;color:#172554;margin-bottom:4px}
.pf-sub{font-size:12.5px;color:#64748B;margin-bottom:16px!important}
.pf-field{display:block;font-size:13px;font-weight:600;color:#334155;margin-bottom:12px}
.pf-input{display:block;width:100%;margin-top:5px;padding:10px 13px;border:1.5px solid #CBD5E1;border-radius:12px;font:400 14px var(--font-th);color:#1E293B;background:#fff;outline:none}
.pf-input:focus{border-color:#2563EB;box-shadow:0 0 0 3px rgba(37,99,235,.18)}
.pf-btn{border:0;border-radius:12px;padding:11px 18px;cursor:pointer;font:700 14px var(--font-th);color:#fff;background:linear-gradient(135deg,#1E3A8A,#2563EB 60%,#0EA5E9)}
.pf-btn:disabled,.pf-ghost:disabled{opacity:.55;cursor:default}
.pf-wide{width:100%}
.pf-ghost{border:1.5px solid #CBD5E1;border-radius:10px;padding:7px 12px;background:#fff;color:#1E3A8A;cursor:pointer;font:600 12.5px var(--font-th)}
.pf-danger{color:#B91C1C;border-color:#FECACA}
.pf-school{display:flex;gap:12px;align-items:center;flex-wrap:wrap;border:1.5px solid #E2E8F0;border-radius:14px;padding:12px 14px;margin-top:10px}
.pf-ava{width:42px;height:42px;border-radius:12px;background:#DBEAFE;color:#1E3A8A;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15px;flex-shrink:0;text-transform:uppercase}
.pf-info{flex:1;min-width:180px}
.pf-info a{display:block;font-size:12px;color:#2563EB;overflow-wrap:anywhere}
.pf-tag{display:inline-block;margin-left:8px;padding:1px 9px;border-radius:99px;font-size:11px;font-weight:700;background:#DCFCE7;color:#166534}
.pf-tag.off{background:#FEE2E2;color:#991B1B}
.pf-actions{display:flex;gap:8px;flex-wrap:wrap}
.pf-note{border-radius:16px;padding:14px 18px;margin-bottom:16px;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:0 10px 28px -18px rgba(15,26,61,.35)}
.pf-note.ok{background:#ECFDF5;border:1.5px solid #6EE7B7;color:#065F46}
.pf-note.bad{background:#FEF2F2;border:1.5px solid #FCA5A5;color:#991B1B}
.pf-note button{display:block;margin-top:10px}
.pf-narrow{max-width:420px;margin:0 auto}
@media (max-width:760px){.pf-grid{grid-template-columns:1fr}.pf-stat{padding:12px}.pf-stat b{font-size:22px}}
`;

export default function PlatformPage() {
  const [user, setUser] = useState(undefined);
  const [allowed, setAllowed] = useState(undefined);
  const [schools, setSchools] = useState([]);
  const [login, setLogin] = useState({ email: "", password: "" });
  const [form, setForm] = useState(EMPTY);
  const [note, setNote] = useState(null); // {ok, text}
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => onAuthStateChanged(auth, u => { setAllowed(undefined); setUser(u); }), []);
  useEffect(() => {
    if (!user) return;
    getDoc(doc(db, "sv_platformAdmins", user.uid)).then(s => setAllowed(s.exists()), () => setAllowed(false));
  }, [user]);
  useEffect(() => {
    if (!user || !allowed) return;
    return onSnapshot(collection(db, "schools"),
      s => setSchools(s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id))),
      () => setNote({ ok: false, text: "โหลดรายชื่อโรงเรียนไม่สำเร็จ" }));
  }, [user, allowed]);

  const run = async fn => {
    setBusy(true); setNote(null); setCopied(false);
    try { setNote({ ok: true, text: await fn() }); }
    catch (e) { setNote({ ok: false, text: e.message }); }
    setBusy(false);
  };

  const doLogin = e => {
    e.preventDefault();
    signInWithEmailAndPassword(auth, login.email.trim(), login.password)
      .then(() => setNote(null), () => setNote({ ok: false, text: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" }));
  };

  const create = e => {
    e.preventDefault();
    const sid = form.schoolId.trim().toLowerCase();
    if (!SCHOOL_ID_PATTERN.test(sid)) return setNote({ ok: false, text: "รหัสโรงเรียนใช้ได้เฉพาะ a-z 0-9 และ - (2-30 ตัว)" });
    const password = tempPassword();
    run(async () => {
      await api("createSchool", { ...form, schoolId: sid, password });
      setForm(EMPTY);
      return `เพิ่มแล้ว ส่งให้ผู้ดูแลของโรงเรียน:\nลิงก์ ${schoolUrl(sid)}\nอีเมล ${form.email.trim().toLowerCase()}\nรหัสชั่วคราว ${password}`;
    });
  };

  const toggle = s => {
    const active = !s.active;
    if (!confirm(`${active ? "เปิด" : "ปิด"}ใช้งาน ${s.name}?`)) return;
    run(async () => { await api("setSchoolActive", { schoolId: s.id, active }); return `${active ? "เปิด" : "ปิด"}ใช้งาน ${s.name} แล้ว`; });
  };

  const reset = s => {
    if (!confirm(`ตั้งรหัสชั่วคราวใหม่ให้ผู้ดูแลหลักของ ${s.name}?`)) return;
    const password = tempPassword();
    run(async () => { const { email } = await api("resetSchoolAdmin", { schoolId: s.id, password }); return `${email}\nรหัสชั่วคราว ${password}`; });
  };

  const copyNote = () => navigator.clipboard.writeText(note.text).then(() => setCopied(true), () => {});
  const openCount = schools.filter(s => s.active).length;
  const ready = user && allowed;

  return (
    <div className="pf">
      <style>{STYLE}</style>
      <header className="pf-head">
        <div className="pf-wrap pf-bar">
          <div className="pf-logo" aria-hidden="true">🏫</div>
          <div className="pf-title">
            <h1>ระบบนิเทศการสอน</h1>
            <p>ศูนย์ผู้ดูแลกลาง · จัดการโรงเรียนในระบบ</p>
          </div>
          {user && (
            <div className="pf-user">
              <span>{user.email}</span>
              <button className="pf-out" onClick={() => signOut(auth)}>ออกจากระบบ</button>
            </div>
          )}
        </div>
      </header>

      <main className="pf-main">
        {note && (
          <div role="status" className={`pf-note ${note.ok ? "ok" : "bad"}`}>
            {note.text}
            {note.ok && note.text.includes("รหัสชั่วคราว") && (
              <button className="pf-ghost" onClick={copyNote}>{copied ? "✓ คัดลอกแล้ว" : "📋 คัดลอกข้อความ"}</button>
            )}
          </div>
        )}

        {user === null && (
          <form onSubmit={doLogin} className="pf-card pf-narrow">
            <h2>เข้าสู่ระบบผู้ดูแลกลาง</h2>
            <p className="pf-sub">สำหรับผู้ดูแลระบบส่วนกลางเท่านั้น</p>
            <label className="pf-field">อีเมล
              <input className="pf-input" type="email" autoComplete="username" value={login.email} onChange={e => setLogin({ ...login, email: e.target.value })} />
            </label>
            <label className="pf-field">รหัสผ่าน
              <input className="pf-input" type="password" autoComplete="current-password" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })} />
            </label>
            <button className="pf-btn pf-wide" type="submit">เข้าสู่ระบบ</button>
          </form>
        )}
        {(user === undefined || (user && allowed === undefined)) && <div className="pf-card pf-narrow">กำลังตรวจสอบ...</div>}
        {user && allowed === false && <div className="pf-card pf-narrow">บัญชีนี้ไม่ใช่ผู้ดูแลกลาง กรุณาออกจากระบบแล้วใช้บัญชีอื่น</div>}

        {ready && (<>
          <div className="pf-stats">
            <div className="pf-stat"><b>{schools.length}</b><span>โรงเรียนทั้งหมด</span></div>
            <div className="pf-stat"><b style={{ color: "#16A34A" }}>{openCount}</b><span>เปิดใช้งาน</span></div>
            <div className="pf-stat"><b style={{ color: "#DC2626" }}>{schools.length - openCount}</b><span>ปิดอยู่</span></div>
          </div>
          <div className="pf-grid">
            <form onSubmit={create} className="pf-card">
              <h2>➕ เพิ่มโรงเรียน</h2>
              <p className="pf-sub">ระบบสร้างรหัสชั่วคราวให้ผู้ดูแลของโรงเรียน</p>
              {FIELDS.map(([key, label, hint]) => (
                <label key={key} className="pf-field">{label}
                  <input className="pf-input" type={key === "email" ? "email" : "text"} required={key !== "domain"} placeholder={hint} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} />
                </label>
              ))}
              <button className="pf-btn pf-wide" type="submit" disabled={busy}>{busy ? "กำลังทำ..." : "เพิ่มโรงเรียน"}</button>
            </form>
            <section className="pf-card">
              <h2>โรงเรียนในระบบ</h2>
              <p className="pf-sub">ผู้ดูแลกลางไม่เห็นข้อมูลการนิเทศของโรงเรียน</p>
              {schools.map(s => (
                <div key={s.id} className="pf-school">
                  <div className="pf-ava" aria-hidden="true">{s.id.slice(0, 2)}</div>
                  <div className="pf-info">
                    <b>{s.name}</b><span className={`pf-tag${s.active ? "" : " off"}`}>{s.active ? "เปิดใช้งาน" : "ปิดอยู่"}</span>
                    <a href={schoolUrl(s.id)} target="_blank" rel="noreferrer">{schoolUrl(s.id)}</a>
                  </div>
                  <div className="pf-actions">
                    <button className="pf-ghost" disabled={busy} onClick={() => reset(s)}>🔑 ตั้งรหัสผู้ดูแล</button>
                    <button className={`pf-ghost${s.active ? " pf-danger" : ""}`} disabled={busy} onClick={() => toggle(s)}>{s.active ? "ปิดใช้งาน" : "เปิดใช้งาน"}</button>
                  </div>
                </div>
              ))}
            </section>
          </div>
        </>)}
      </main>
    </div>
  );
}
