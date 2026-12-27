// ย้ายข้อมูลชุดเดิม (โรงเรียนเดียว) เข้า schools/{รหัสโรงเรียน}/ และตั้งผู้ดูแลกลาง
// ต้องย้ายบัญชีไป Firebase Authentication (migrate-auth.mjs) ให้เสร็จก่อน
//
// ตั้งค่า:  set GOOGLE_APPLICATION_CREDENTIALS=<ไฟล์ service account เก็บไว้นอกโฟลเดอร์โปรเจกต์>
// วิธีใช้:
//   node scripts/migrate-schools.mjs <รหัสโรงเรียน>            ตรวจอย่างเดียว ไม่แก้อะไร
//   node scripts/migrate-schools.mjs <รหัสโรงเรียน> --apply    สำรองข้อมูลแล้วคัดลอก (ข้อมูลเดิมไม่ถูกลบ)
//   node scripts/migrate-schools.mjs --platform-admin <อีเมล> <รหัสผ่าน>   สร้างบัญชีผู้ดูแลกลาง
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { TIMETABLE, TIMETABLE_TERM } from "../src/timetable.js";

const COLLECTIONS = ["sv_config", "sv_users", "sv_bookings", "sv_resetRequests"];
const MAIN_ADMIN = "u_sa1";
// ค่าเดิมที่เคยเขียนไว้ในโค้ด
const OLD_DEFAULTS = {
  schoolName: "โรงเรียนบ้านหมี่วิทยา",
  logo: null,
  domain: "banmi.ac.th",
  timetableUrl: "https://script.google.com/macros/s/AKfycby3jK0NcHmPGXZ2AU7ZEpD_7WQnVRGgLGGKUhMg6AG236wZNo7AS0D33fgRNVtPguPZ9Q/exec",
};

const args = process.argv.slice(2);
const fail = msg => { console.error(msg); process.exit(1); };

initializeApp(process.env.FIREBASE_AUTH_EMULATOR_HOST
  ? { projectId: process.env.GCLOUD_PROJECT }
  : { credential: applicationDefault() });
const auth = getAuth(), db = getFirestore();

if (args[0] === "--platform-admin") {
  const [, email, password] = args;
  if (!email || !password || password.length < 10) fail("ต้องระบุอีเมล และรหัสผ่านอย่างน้อย 10 ตัว");
  // ใช้บัญชีใหม่แยกจากบัญชีในโรงเรียน ไม่เปลี่ยนรหัสของบัญชีที่มีอยู่แล้ว
  const user = await auth.createUser({ email, password }).catch(e => {
    if (e.code === "auth/email-already-exists") fail("อีเมลนี้มีบัญชีอยู่แล้ว ให้ใช้อีเมลอื่นสำหรับผู้ดูแลกลาง");
    throw e;
  });
  await db.doc(`sv_platformAdmins/${user.uid}`).set({ email, createdAt: new Date().toISOString() });
  console.log("สร้างผู้ดูแลกลางแล้ว:", email);
  process.exit(0);
}

const [sid, mode] = args;
if (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(sid || "") || (mode && mode !== "--apply")) fail("วิธีใช้: node scripts/migrate-schools.mjs <รหัสโรงเรียน> [--apply]");

const old = {};
for (const name of COLLECTIONS) old[name] = (await db.collection(name).get()).docs.map(d => ({ id: d.id, data: d.data() }));
console.log(COLLECTIONS.map(n => `${n}: ${old[n].length}`).join(" · "));

const school = db.doc(`schools/${sid}`);
const current = (await school.get()).data();
if (current?.active) fail(`schools/${sid} เปิดใช้งานอยู่แล้ว ไม่คัดลอกทับ`);
if (!old.sv_users.some(u => u.id === MAIN_ADMIN)) fail(`ไม่พบบัญชีผู้ดูแลหลัก (${MAIN_ADMIN}) ในข้อมูลเดิม`);
if (old.sv_users.some(u => u.data.password !== undefined)) console.warn("หมายเหตุ: ยังมีรหัสผ่านแบบเก่าในข้อมูล จะไม่คัดลอกไปชุดใหม่ (ลบของเดิมด้วย migrate-auth.mjs --cleanup)");

const noAuth = [];
for (const u of old.sv_users) {
  await auth.getUser(u.id).catch(e => { if (e.code !== "auth/user-not-found") throw e; noAuth.push(u.data.email); });
}
if (noAuth.length) console.warn(`ยังไม่มีบัญชี Auth ${noAuth.length} บัญชี (เข้าระบบไม่ได้จนกว่าจะตั้งรหัส):\n  ` + noAuth.join("\n  "));

if (mode !== "--apply") { console.log("\nยังไม่ได้แก้อะไร — ใส่ --apply เพื่อย้ายจริง"); process.exit(0); }

// สำรองไว้นอกโฟลเดอร์โปรเจกต์ เพราะมีข้อมูลบุคคล
const backup = join(homedir(), `supervision-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(backup, JSON.stringify(old, null, 2), { flag: "wx" });
console.log("สำรองข้อมูลไว้ที่", backup);

const settings = { ...OLD_DEFAULTS, ...old.sv_config.find(d => d.id === "settings")?.data.value };
if (!settings.timetableUrl) settings.timetableUrl = OLD_DEFAULTS.timetableUrl;

await school.set({ name: settings.schoolName, active: false, mainAdminId: MAIN_ADMIN, createdAt: new Date().toISOString() });
const writer = db.bulkWriter();
for (const name of COLLECTIONS) {
  for (const { id, data } of old[name]) {
    const copy = { ...data };
    if (name === "sv_users") {
      delete copy.password;
      writer.set(db.doc(`sv_accounts/${id}`), { schoolId: sid });
    }
    writer.set(school.collection(name).doc(id), copy);
  }
}
writer.set(school.collection("sv_config").doc("settings"), { value: settings });
if (!old.sv_config.find(d => d.id === "timetable")?.data.value?.teachers?.length) {
  writer.set(school.collection("sv_config").doc("timetable"), { value: { term: TIMETABLE_TERM, teachers: TIMETABLE, uploadedAt: new Date().toISOString() } });
}
await writer.close();

for (const name of COLLECTIONS) {
  const n = (await school.collection(name).count().get()).data().count;
  if (n < old[name].length) fail(`คัดลอก ${name} ไม่ครบ (${n}/${old[name].length}) — โรงเรียนยังปิดอยู่ รันใหม่ได้`);
}
await school.update({ active: true });
console.log(`ย้ายเสร็จแล้ว เปิดใช้งาน schools/${sid} (ข้อมูลเดิมยังอยู่)`);
process.exit(0);
