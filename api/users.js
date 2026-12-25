// Vercel Serverless Function — งานจัดการบัญชีที่ต้องใช้สิทธิ์ Admin SDK
// ต้องตั้ง Environment Variable ใน Vercel: FIREBASE_SERVICE_ACCOUNT = เนื้อหาไฟล์ service account (JSON)
// เรียกได้เฉพาะผู้ดูแลระบบที่เข้าสู่ระบบแล้ว (ส่ง Firebase ID token มาใน Authorization)
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const MIN_PASSWORD = 6;
const MAIN_ADMIN = "u_sa1";
const ROLES = ["teacher", "admin", "sysadmin"];

const init = () => {
  if (getApps().length) return;
  // ตอนทดสอบกับ emulator ไม่ต้องใช้ service account
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) initializeApp({ projectId: process.env.GCLOUD_PROJECT });
  else initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const text = (v, max) => String(v ?? "").trim().slice(0, max);
const checkPassword = pw => {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD) throw new HttpError(400, `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`);
  return pw;
};

async function requireSysAdmin(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) throw new HttpError(401, "กรุณาเข้าสู่ระบบ");
  let decoded;
  try { decoded = await getAuth().verifyIdToken(token, true); }
  catch { throw new HttpError(401, "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่"); }
  const snap = await getFirestore().doc(`sv_users/${decoded.uid}`).get();
  const me = snap.data();
  const roles = me?.roles?.length ? me.roles : [me?.role];
  if (!roles.includes("sysadmin")) throw new HttpError(403, "เฉพาะผู้ดูแลระบบ");
  return decoded.uid;
}

const actions = {
  async create(body) {
    const email = text(body.email, 120).toLowerCase();
    const displayName = text(body.displayName, 120);
    if (!email || !displayName) throw new HttpError(400, "กรุณากรอกชื่อและอีเมล");
    const password = checkPassword(body.password);
    const roles = (body.roles || []).filter(r => ROLES.includes(r));
    if (!roles.length) roles.push("teacher");
    const { uid } = await getAuth().createUser({ email, password, displayName });
    await getFirestore().doc(`sv_users/${uid}`).set({
      email, displayName, roles, role: roles[0],
      subjectGroup: text(body.subjectGroup, 100), subjectTrack: text(body.subjectTrack, 50),
      approved: true, mustChangePassword: true, createdAt: new Date().toISOString(),
    });
    return { id: uid };
  },

  async setPassword(body, callerId) {
    const id = text(body.id, 128);
    if (id === callerId) throw new HttpError(400, "เปลี่ยนรหัสของตัวเองได้ที่หน้าโปรไฟล์");
    const password = checkPassword(body.password);
    const ref = getFirestore().doc(`sv_users/${id}`);
    const user = (await ref.get()).data();
    if (!user) throw new HttpError(404, "ไม่พบบัญชี");
    try {
      await getAuth().updateUser(id, { password });
    } catch (e) {
      if (e.code !== "auth/user-not-found") throw e;
      await getAuth().createUser({ uid: id, email: user.email, password });
    }
    await getAuth().revokeRefreshTokens(id);
    await ref.update({ mustChangePassword: true, password: FieldValue.delete() });
    return {};
  },

  async setEmail(body) {
    const id = text(body.id, 128);
    const email = text(body.email, 120).toLowerCase();
    if (!email) throw new HttpError(400, "กรุณากรอกอีเมล");
    await getAuth().updateUser(id, { email });
    await getFirestore().doc(`sv_users/${id}`).update({ email });
    return {};
  },

  async remove(body, callerId) {
    const id = text(body.id, 128);
    if (id === MAIN_ADMIN || id === callerId) throw new HttpError(400, "ลบบัญชีนี้ไม่ได้");
    try { await getAuth().deleteUser(id); }
    catch (e) { if (e.code !== "auth/user-not-found") throw e; }
    await getFirestore().doc(`sv_users/${id}`).delete();
    return {};
  },
};

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  try {
    init();
    const callerId = await requireSysAdmin(req);
    const action = actions[req.body?.action];
    if (!action) throw new HttpError(400, "คำสั่งไม่ถูกต้อง");
    return res.status(200).json(await action(req.body, callerId));
  } catch (e) {
    if (e.code === "auth/email-already-exists") return res.status(409).json({ error: "อีเมลนี้มีในระบบแล้ว" });
    if (e.code === "auth/invalid-email") return res.status(400).json({ error: "รูปแบบอีเมลไม่ถูกต้อง" });
    if (!e.status) console.error(e);
    return res.status(e.status || 500).json({ error: e.status ? e.message : "เซิร์ฟเวอร์ขัดข้อง กรุณาลองใหม่" });
  }
}
