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

const box = { background: "#fff", borderRadius: 16, padding: 20, marginBottom: 16, color: "#172554" };
const input = { boxSizing: "border-box", width: "100%", padding: "10px 12px", border: "1.5px solid #CBD5E1", borderRadius: 10, fontSize: 14, marginBottom: 10 };
const button = { padding: "9px 16px", border: 0, borderRadius: 10, background: "#2563EB", color: "#fff", fontWeight: 700, cursor: "pointer" };
const plain = { ...button, background: "#E2E8F0", color: "#172554" };

export default function PlatformPage() {
  const [user, setUser] = useState(undefined);
  const [allowed, setAllowed] = useState(undefined);
  const [schools, setSchools] = useState([]);
  const [login, setLogin] = useState({ email: "", password: "" });
  const [form, setForm] = useState(EMPTY);
  const [note, setNote] = useState(null); // {ok, text}
  const [busy, setBusy] = useState(false);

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
    setBusy(true); setNote(null);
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

  const message = note && (
    <div role="status" style={{ ...box, background: note.ok ? "#D1FAE5" : "#FEE2E2", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{note.text}</div>
  );

  return (
    <div style={{ minHeight: "100vh", background: "#1E3A8A", padding: 16, fontFamily: "var(--font-th)" }}>
      <div style={{ maxWidth: 640, margin: "0 auto" }}>
        <h1 style={{ color: "#fff", fontSize: 20, margin: "8px 0 16px" }}>ผู้ดูแลกลาง · ระบบนิเทศการสอน</h1>
        {message}
        {user === null && (
          <form onSubmit={doLogin} style={box}>
            <input style={input} type="email" autoComplete="username" aria-label="อีเมล" placeholder="อีเมล" value={login.email} onChange={e => setLogin({ ...login, email: e.target.value })} />
            <input style={input} type="password" autoComplete="current-password" aria-label="รหัสผ่าน" placeholder="รหัสผ่าน" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })} />
            <button style={button} type="submit">เข้าสู่ระบบ</button>
          </form>
        )}
        {user && allowed === false && <div style={box}>บัญชีนี้ไม่ใช่ผู้ดูแลกลาง <button style={plain} onClick={() => signOut(auth)}>ออกจากระบบ</button></div>}
        {user && allowed && (<>
          <form onSubmit={create} style={box}>
            <h2 style={{ fontSize: 16, marginBottom: 12 }}>เพิ่มโรงเรียน</h2>
            {FIELDS.map(([key, label, hint]) => (
              <label key={key} style={{ display: "block", fontSize: 13 }}>{label}
                <input style={input} type={key === "email" ? "email" : "text"} required={key !== "domain"} placeholder={hint} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} />
              </label>
            ))}
            <button style={button} type="submit" disabled={busy}>{busy ? "กำลังทำ..." : "เพิ่มโรงเรียน"}</button>
          </form>
          <div style={box}>
            <h2 style={{ fontSize: 16, marginBottom: 12 }}>โรงเรียนทั้งหมด ({schools.length})</h2>
            {schools.map(s => (
              <div key={s.id} style={{ borderTop: "1px solid #E2E8F0", padding: "10px 0", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <b>{s.name}</b> {!s.active && <span style={{ color: "#B91C1C" }}>(ปิดอยู่)</span>}
                  <div style={{ fontSize: 12, overflowWrap: "anywhere" }}><a href={schoolUrl(s.id)}>{schoolUrl(s.id)}</a></div>
                </div>
                <button style={plain} disabled={busy} onClick={() => reset(s)}>ตั้งรหัสผู้ดูแล</button>
                <button style={plain} disabled={busy} onClick={() => toggle(s)}>{s.active ? "ปิดใช้งาน" : "เปิดใช้งาน"}</button>
              </div>
            ))}
          </div>
          <button style={plain} onClick={() => signOut(auth)}>ออกจากระบบ</button>
        </>)}
      </div>
    </div>
  );
}
