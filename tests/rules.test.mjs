// ทดสอบว่าโรงเรียนหนึ่งอ่าน/แก้ของอีกโรงเรียนไม่ได้
// รัน: npx -y firebase-tools@14 emulators:exec --project demo-sv "npm run test:rules"
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, writeBatch } from "firebase/firestore";

let env;
const as = uid => env.authenticatedContext(uid, { email: `${uid}@x.th` }).firestore();
const booking = teacherId => ({ teacherId, date: "2027-01-05", time: "1", createdAt: "x" });
const person = (role, extra = {}) => ({ email: "p@x.th", displayName: "P", role, approved: true, ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "demo-sv", firestore: { rules: readFileSync("firestore.rules", "utf8") } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for (const s of ["aa", "bb", "off"]) {
      await setDoc(doc(db, "schools", s), { name: s, active: s !== "off", mainAdminId: `sys_${s}` });
      await setDoc(doc(db, "schools", s, "sv_config", "settings"), { value: { schoolName: s } });
      await setDoc(doc(db, "schools", s, "sv_config", "structure"), { value: [] });
      await setDoc(doc(db, "schools", s, "sv_users", `sys_${s}`), person("sysadmin"));
      await setDoc(doc(db, "schools", s, "sv_users", `t_${s}`), person("teacher"));
      await setDoc(doc(db, "schools", s, "sv_bookings", "b1"), booking(`t_${s}`));
      for (const u of [`sys_${s}`, `t_${s}`]) await setDoc(doc(db, "sv_accounts", u), { schoolId: s });
    }
    await setDoc(doc(db, "sv_platformAdmins", "root"), {});
    await setDoc(doc(db, "sv_users", "old"), person("teacher"));
  });
});
after(() => env?.cleanup());

test("สมาชิกใช้ข้อมูลโรงเรียนตนเองได้", async () => {
  await assertSucceeds(getDocs(collection(as("t_aa"), "schools/aa/sv_bookings")));
  await assertSucceeds(getDocs(collection(as("t_aa"), "schools/aa/sv_users")));
  await assertSucceeds(setDoc(doc(as("t_aa"), "schools/aa/sv_bookings/b2"), booking("t_aa")));
  await assertSucceeds(setDoc(doc(as("sys_aa"), "schools/aa/sv_config/structure"), { value: [] }));
});

test("ข้ามโรงเรียนไม่ได้ แม้เป็นผู้ดูแลระบบ", async () => {
  for (const uid of ["sys_aa", "t_aa"]) {
    const db = as(uid);
    await assertFails(getDocs(collection(db, "schools/bb/sv_bookings")));
    await assertFails(getDocs(collection(db, "schools/bb/sv_users")));
    await assertFails(getDoc(doc(db, "schools/bb/sv_config/structure")));
    await assertFails(setDoc(doc(db, "schools/bb/sv_config/structure"), { value: [] }));
    await assertFails(setDoc(doc(db, "schools/bb/sv_bookings/b3"), booking(uid)));
    await assertFails(updateDoc(doc(db, "schools/bb/sv_users/t_bb"), { approved: false }));
    await assertFails(deleteDoc(doc(db, "schools/bb/sv_bookings/b1")));
    await assertFails(getDocs(collection(db, "schools/bb/sv_resetRequests")));
  }
});

test("สมัครได้เฉพาะหนึ่งโรงเรียน และต้องรออนุมัติ", async () => {
  const register = (uid, sid, extra = {}) => {
    const db = as(uid), batch = writeBatch(db);
    batch.set(doc(db, "sv_accounts", uid), { schoolId: sid });
    batch.set(doc(db, "schools", sid, "sv_users", uid), { email: `${uid}@x.th`, displayName: "N", role: "teacher", approved: false, createdAt: "x", ...extra });
    return batch.commit();
  };
  await assertFails(register("n1", "aa", { role: "sysadmin" }));
  await assertFails(register("n1", "aa", { approved: true }));
  await assertFails(register("n1", "off"));
  await assertFails(register("t_aa", "bb"));
  await assertFails(setDoc(doc(as("n2"), "sv_accounts/n2"), { schoolId: "aa" }));
  await assertSucceeds(register("n1", "aa"));
  await assertFails(getDocs(collection(as("n1"), "schools/aa/sv_bookings")));
  await assertFails(updateDoc(doc(as("n1"), "sv_accounts/n1"), { schoolId: "bb" }));
});

test("ผู้ดูแลกลางเห็นรายชื่อโรงเรียน แต่ไม่เห็นข้อมูลภายใน", async () => {
  await assertSucceeds(getDocs(collection(as("root"), "schools")));
  await assertFails(getDocs(collection(as("sys_aa"), "schools")));
  await assertFails(getDocs(collection(as("root"), "schools/aa/sv_bookings")));
  await assertFails(getDocs(collection(as("root"), "schools/aa/sv_users")));
  await assertFails(updateDoc(doc(as("sys_aa"), "schools/aa"), { active: false }));
});

test("โรงเรียนที่ปิด และข้อมูลชุดเดิม เข้าถึงไม่ได้", async () => {
  await assertFails(getDocs(collection(as("sys_off"), "schools/off/sv_bookings")));
  await assertFails(getDoc(doc(as("t_aa"), "sv_users/old")));
});

test("ลดบทบาทผู้ดูแลหลักไม่ได้", async () => {
  await assertFails(updateDoc(doc(as("sys_aa"), "schools/aa/sv_users/sys_aa"), { role: "teacher" }));
});

test("งานประจำวันทำได้", async () => {
  const anon = env.unauthenticatedContext().firestore();
  // ก่อนเข้าสู่ระบบ: เห็นชื่อโรงเรียนและการตั้งค่า ส่งคำขอรีเซ็ตรหัสได้
  await assertSucceeds(getDoc(doc(anon, "schools/aa")));
  await assertSucceeds(getDoc(doc(anon, "schools/aa/sv_config/settings")));
  await assertSucceeds(setDoc(doc(anon, "schools/aa/sv_resetRequests/rr_p_x_th"), { email: "p@x.th", note: "", createdAt: "x" }));
  await assertFails(getDocs(collection(anon, "schools/aa/sv_users")));
  // กรรมการส่งผลประเมินของตนเอง
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "schools/aa/sv_bookings/e1"), { ...booking("sys_aa"), teacher1Id: "t_aa", evals: {} }));
  await assertSucceeds(updateDoc(doc(as("t_aa"), "schools/aa/sv_bookings/e1"), { "evals.t_aa": { submitted: true } }));
  await assertFails(updateDoc(doc(as("t_aa"), "schools/aa/sv_bookings/e1"), { "evals.sys_aa": { submitted: true } }));
  // ครูแก้ชื่อตนเอง และยกเลิกการจองของตนเอง
  await assertSucceeds(updateDoc(doc(as("t_aa"), "schools/aa/sv_users/t_aa"), { displayName: "ชื่อใหม่" }));
  await assertSucceeds(setDoc(doc(as("t_aa"), "schools/aa/sv_bookings/own"), booking("t_aa")));
  await assertSucceeds(deleteDoc(doc(as("t_aa"), "schools/aa/sv_bookings/own")));
  // ผู้ดูแลโรงเรียนอนุมัติครู จองแทน บันทึกการตั้งค่า และจัดการคำขอรีเซ็ต
  await assertSucceeds(updateDoc(doc(as("sys_aa"), "schools/aa/sv_users/t_aa"), { approved: true }));
  await assertSucceeds(setDoc(doc(as("sys_aa"), "schools/aa/sv_bookings/byadmin"), booking("t_aa")));
  await assertSucceeds(setDoc(doc(as("sys_aa"), "schools/aa/sv_config/settings"), { value: { schoolName: "aa" } }));
  await assertSucceeds(getDocs(collection(as("sys_aa"), "schools/aa/sv_resetRequests")));
  await assertSucceeds(deleteDoc(doc(as("sys_aa"), "schools/aa/sv_resetRequests/rr_p_x_th")));
});

test("กรรมการท่านที่ 4 และ 5 ส่งผลประเมินของตนเองได้", async () => {
  for (const field of ["member4Id", "member5Id"]) {
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "schools/aa/sv_bookings/m"), { ...booking("sys_aa"), [field]: "t_aa", evals: {} }));
    await assertSucceeds(updateDoc(doc(as("t_aa"), "schools/aa/sv_bookings/m"), { "evals.t_aa": { submitted: true } }));
    await assertFails(updateDoc(doc(as("t_aa"), "schools/aa/sv_bookings/m"), { subject: "แก้" }));
  }
});
