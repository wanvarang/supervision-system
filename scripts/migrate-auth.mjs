// ย้ายบัญชีจาก sv_users (รหัสผ่านข้อความธรรมดา) ไป Firebase Authentication
// โดยใช้ id เอกสารเดิมเป็น Auth UID ผลการจอง/ประเมินเก่าจึงยังผูกกับคนเดิม
//
// ตั้งค่า:  set GOOGLE_APPLICATION_CREDENTIALS=<ไฟล์ service account .json เก็บไว้นอกโฟลเดอร์โปรเจกต์>
// วิธีใช้:
//   node scripts/migrate-auth.mjs              ตรวจอย่างเดียว ไม่แก้อะไร
//   node scripts/migrate-auth.mjs --apply      สร้างบัญชี Auth (ข้อมูลเดิมยังอยู่ ระบบเก่าใช้ได้ต่อ)
//   node scripts/migrate-auth.mjs --cleanup    ลบช่องรหัสผ่านใน Firestore (ทำหลังยืนยันว่าระบบใหม่ใช้ได้)
//   node scripts/migrate-auth.mjs --set-password <อีเมล> <รหัสใหม่>   กรณีผู้ดูแลระบบลืมรหัส
import { randomBytes, createHmac } from "node:crypto";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const [mode, ...args] = process.argv.slice(2);
if (mode && !["--apply", "--cleanup", "--set-password"].includes(mode)) {
  console.error("ไม่รู้จักตัวเลือก: " + mode); process.exit(1);
}

initializeApp(process.env.FIREBASE_AUTH_EMULATOR_HOST
  ? { projectId: process.env.GCLOUD_PROJECT }
  : { credential: applicationDefault() });
const auth = getAuth(), db = getFirestore();

const WEAK = ["admin", "school1234"]; // รหัสตั้งต้นที่เดาได้ → บังคับตั้งใหม่
const users = (await db.collection("sv_users").get()).docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
const existing = async id => auth.getUser(id).catch(e => { if (e.code === "auth/user-not-found") return null; throw e; });

if (mode === "--set-password") {
  const [email, password] = args;
  const u = users.find(x => x.email?.toLowerCase() === email?.toLowerCase());
  if (!u || !password || password.length < 6) { console.error("ต้องระบุอีเมลที่มีในระบบ และรหัสอย่างน้อย 6 ตัว"); process.exit(1); }
  if (await existing(u.id)) await auth.updateUser(u.id, { password });
  else await auth.createUser({ uid: u.id, email: u.email, password });
  await u.ref.update({ mustChangePassword: true });
  console.log("ตั้งรหัสแล้ว:", u.email);
  process.exit(0);
}

if (mode === "--cleanup") {
  let n = 0;
  for (const u of users) {
    if (u.password === undefined) continue;
    if (!await existing(u.id)) { console.warn("ข้าม (ยังไม่มีบัญชี Auth):", u.email); continue; }
    await u.ref.update({ password: FieldValue.delete() }); n++;
  }
  console.log(`ลบช่องรหัสผ่านแล้ว ${n} บัญชี`);
  process.exit(0);
}

// ── ตรวจปัญหาก่อนย้าย ──
const byEmail = new Map();
users.forEach(u => { const k = (u.email || "").trim().toLowerCase(); byEmail.set(k, [...(byEmail.get(k) || []), u.id]); });
const problems = [...byEmail].filter(([k, ids]) => !k || ids.length > 1)
  .map(([k, ids]) => k ? `อีเมลซ้ำ ${k}: ${ids.join(", ")}` : `ไม่มีอีเมล: ${ids.join(", ")}`);
if (problems.length) {
  console.error("แก้ข้อมูลต่อไปนี้ใน Firestore ก่อน:\n" + problems.join("\n"));
  process.exit(1);
}

const todo = [], skipped = [];
for (const u of users) {
  const a = await existing(u.id);
  // เคยเข้าระบบใหม่แล้ว → ห้ามเขียนทับรหัสด้วยรหัสเก่า
  if (a?.metadata.lastSignInTime) skipped.push(`${u.email} (ใช้ระบบใหม่แล้ว)`);
  else if (!u.password) skipped.push(`${u.email} (ไม่มีรหัสผ่านเดิม)`);
  else todo.push(u);
}
const weak = todo.filter(u => WEAK.includes(u.password));
console.log(`ผู้ใช้ทั้งหมด ${users.length} · จะย้าย ${todo.length} · ข้าม ${skipped.length} · ใช้รหัสตั้งต้น ${weak.length}`);
skipped.forEach(s => console.log("  ข้าม:", s));
weak.forEach(u => console.log("  รหัสตั้งต้น (จะบังคับตั้งใหม่):", u.email));

if (mode !== "--apply") { console.log("\nยังไม่ได้แก้อะไร — ใส่ --apply เพื่อย้ายจริง"); process.exit(0); }

// รหัส 6 ตัวขึ้นไป: สร้างบัญชีด้วยรหัสเดิมตรง ๆ
// รหัสสั้นกว่านั้น createUser ไม่รับ จึงต้องนำเข้าเป็น hash แล้วบังคับตั้งใหม่
// (Auth Emulator ตรวจรหัสแบบ hash ไม่ได้ — ต้องลองกับ Firebase จริง)
const short = todo.filter(u => u.password.length < 6);
const key = randomBytes(32);
let failed = 0;
for (const u of todo.filter(u => u.password.length >= 6)) {
  const data = { email: u.email.trim().toLowerCase(), password: u.password, displayName: u.displayName };
  try {
    if (await existing(u.id)) await auth.updateUser(u.id, data);
    else await auth.createUser({ uid: u.id, ...data });
  } catch (e) { failed++; console.error("  ไม่สำเร็จ:", u.email, e.message); }
}
for (let i = 0; i < short.length; i += 1000) {
  const chunk = short.slice(i, i + 1000);
  const res = await auth.importUsers(chunk.map(u => ({
    uid: u.id,
    email: u.email.trim().toLowerCase(),
    displayName: u.displayName,
    passwordHash: createHmac("sha256", key).update(u.password).digest(),
  })), { hash: { algorithm: "HMAC_SHA256", key } });
  failed += res.failureCount;
  res.errors.forEach(e => console.error("  ไม่สำเร็จ:", chunk[e.index].email, e.error.message));
}
short.forEach(u => console.log("  รหัสสั้นกว่า 6 ตัว (ให้ลองเข้าระบบหลังย้าย):", u.email));
for (const u of new Set([...weak, ...short])) await u.ref.update({ mustChangePassword: true });
console.log(`สร้างบัญชี Auth แล้ว ${todo.length - failed} · ไม่สำเร็จ ${failed}`);
process.exit(failed ? 1 : 0);
