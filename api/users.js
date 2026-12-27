// Vercel Serverless Function — งานจัดการบัญชีที่ต้องใช้สิทธิ์ Admin SDK
// ต้องตั้ง Environment Variable ใน Vercel: FIREBASE_SERVICE_ACCOUNT = เนื้อหาไฟล์ service account (JSON)
// ต้องส่ง Firebase ID token มาใน Authorization
//   งานในโรงเรียน: เฉพาะผู้ดูแลระบบของโรงเรียนนั้น
//   งานของผู้ดูแลกลาง: เฉพาะบัญชีที่มีใน sv_platformAdmins
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const MIN_PASSWORD = 6;
const SCHOOL_ID = /^[a-z0-9][a-z0-9-]{1,29}$/;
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

const db = () => getFirestore();
const schoolDoc = sid => db().doc(`schools/${sid}`);
const userDoc = (sid, uid) => db().doc(`schools/${sid}/sv_users/${uid}`);
const accountDoc = uid => db().doc(`sv_accounts/${uid}`);

async function requireSignIn(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) throw new HttpError(401, "กรุณาเข้าสู่ระบบ");
  try { return (await getAuth().verifyIdToken(token, true)).uid; }
  catch { throw new HttpError(401, "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่"); }
}

const schoolIdOf = body => {
  const sid = text(body.schoolId, 40);
  if (!SCHOOL_ID.test(sid)) throw new HttpError(400, "รหัสโรงเรียนใช้ได้เฉพาะ a-z 0-9 และ - (2-30 ตัว)");
  return sid;
};

async function loadSchool(sid) {
  const school = (await schoolDoc(sid).get()).data();
  if (!school) throw new HttpError(404, "ไม่พบโรงเรียน");
  return school;
}

async function requireSysAdmin(uid, body) {
  const sid = schoolIdOf(body);
  const school = await loadSchool(sid);
  const me = (await userDoc(sid, uid).get()).data();
  const roles = me?.roles?.length ? me.roles : [me?.role];
  if (!roles.includes("sysadmin") || school.active !== true) throw new HttpError(403, "เฉพาะผู้ดูแลระบบของโรงเรียนนี้");
  return { sid, school, uid };
}

// บัญชีเป้าหมายต้องอยู่ในโรงเรียนของผู้สั่งเท่านั้น
async function requireTarget({ sid }, body) {
  const id = text(body.id, 128);
  if (!id || id.includes("/")) throw new HttpError(400, "ไม่พบบัญชี");
  const [user, account] = await Promise.all([userDoc(sid, id).get(), accountDoc(id).get()]);
  if (!user.data() || account.data()?.schoolId !== sid) throw new HttpError(404, "ไม่พบบัญชี");
  return { id, user: user.data() };
}

async function createAccount(sid, { email, displayName, password }, profile) {
  const { uid } = await getAuth().createUser({ email, password, displayName });
  const batch = db().batch();
  batch.set(accountDoc(uid), { schoolId: sid });
  batch.set(userDoc(sid, uid), {
    email, displayName, ...profile,
    approved: true, mustChangePassword: true, createdAt: new Date().toISOString(),
  });
  try { await batch.commit(); }
  catch (e) { await getAuth().deleteUser(uid); throw e; }
  return uid;
}

async function forcePassword(sid, id, email, password) {
  try {
    await getAuth().updateUser(id, { password });
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
    await getAuth().createUser({ uid: id, email, password });
  }
  await getAuth().revokeRefreshTokens(id);
  await userDoc(sid, id).update({ mustChangePassword: true, password: FieldValue.delete() });
}

const newPerson = body => {
  const email = text(body.email, 120).toLowerCase();
  const displayName = text(body.displayName, 120);
  if (!email || !displayName) throw new HttpError(400, "กรุณากรอกชื่อและอีเมล");
  return { email, displayName, password: checkPassword(body.password) };
};

const schoolActions = {
  async create(body, ctx) {
    const person = newPerson(body);
    const roles = (body.roles || []).filter(r => ROLES.includes(r));
    if (!roles.length) roles.push("teacher");
    const uid = await createAccount(ctx.sid, person, {
      roles, role: roles[0],
      subjectGroup: text(body.subjectGroup, 100), subjectTrack: text(body.subjectTrack, 50),
    });
    return { id: uid };
  },

  async setPassword(body, ctx) {
    if (text(body.id, 128) === ctx.uid) throw new HttpError(400, "เปลี่ยนรหัสของตัวเองได้ที่หน้าโปรไฟล์");
    const password = checkPassword(body.password);
    const { id, user } = await requireTarget(ctx, body);
    await forcePassword(ctx.sid, id, user.email, password);
    return {};
  },

  async setEmail(body, ctx) {
    const email = text(body.email, 120).toLowerCase();
    if (!email) throw new HttpError(400, "กรุณากรอกอีเมล");
    const { id } = await requireTarget(ctx, body);
    await getAuth().updateUser(id, { email });
    await userDoc(ctx.sid, id).update({ email });
    return {};
  },

  async remove(body, ctx) {
    const { id } = await requireTarget(ctx, body);
    if (id === ctx.school.mainAdminId || id === ctx.uid) throw new HttpError(400, "ลบบัญชีนี้ไม่ได้");
    try { await getAuth().deleteUser(id); }
    catch (e) { if (e.code !== "auth/user-not-found") throw e; }
    const batch = db().batch();
    batch.delete(userDoc(ctx.sid, id));
    batch.delete(accountDoc(id));
    await batch.commit();
    return {};
  },
};

const platformActions = {
  async createSchool(body) {
    const sid = schoolIdOf(body);
    const name = text(body.name, 150);
    if (!name) throw new HttpError(400, "กรุณากรอกชื่อโรงเรียน");
    const domain = text(body.domain, 100).toLowerCase().replace(/^@/, "");
    const admin = newPerson(body);
    // create() ล้มถ้ารหัสซ้ำ จึงไม่ทับโรงเรียนเดิม
    try { await schoolDoc(sid).create({ name, active: false, createdAt: new Date().toISOString() }); }
    catch (e) {
      if (e.code === 6) throw new HttpError(409, "มีรหัสโรงเรียนนี้แล้ว");
      throw e;
    }
    try {
      const uid = await createAccount(sid, admin, { roles: ["sysadmin"], role: "sysadmin" });
      await schoolDoc(sid).collection("sv_config").doc("settings").set({ value: { schoolName: name, logo: null, domain } });
      await schoolDoc(sid).update({ active: true, mainAdminId: uid });
    } catch (e) {
      await schoolDoc(sid).delete();
      throw e;
    }
    return { schoolId: sid };
  },

  async setSchoolActive(body) {
    const sid = schoolIdOf(body);
    await loadSchool(sid);
    await schoolDoc(sid).update({ active: body.active === true });
    return {};
  },

  async resetSchoolAdmin(body) {
    const sid = schoolIdOf(body);
    const password = checkPassword(body.password);
    const { mainAdminId } = await loadSchool(sid);
    const { id, user } = await requireTarget({ sid }, { id: mainAdminId });
    await forcePassword(sid, id, user.email, password);
    return { email: user.email };
  },
};

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  try {
    init();
    const uid = await requireSignIn(req);
    const body = req.body || {};
    const name = String(body.action);
    if (Object.hasOwn(platformActions, name)) {
      if (!(await db().doc(`sv_platformAdmins/${uid}`).get()).exists) throw new HttpError(403, "เฉพาะผู้ดูแลกลาง");
      return res.status(200).json(await platformActions[name](body));
    }
    if (!Object.hasOwn(schoolActions, name)) throw new HttpError(400, "คำสั่งไม่ถูกต้อง");
    return res.status(200).json(await schoolActions[name](body, await requireSysAdmin(uid, body)));
  } catch (e) {
    if (e.code === "auth/email-already-exists") return res.status(409).json({ error: "อีเมลนี้มีในระบบแล้ว" });
    if (e.code === "auth/invalid-email") return res.status(400).json({ error: "รูปแบบอีเมลไม่ถูกต้อง" });
    if (!e.status) console.error(e);
    return res.status(e.status || 500).json({ error: e.status ? e.message : "เซิร์ฟเวอร์ขัดข้อง กรุณาลองใหม่" });
  }
}
