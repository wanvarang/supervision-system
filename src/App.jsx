import { SEAT_FIELDS, WHO, seatsOf, bookingSeats, seatTag, members, evalIds, vacantSeats, seatCount, isFullyEval, drawnOf, seatData, isDefaultSeats } from "./committee.js";
import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from "react";
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc,
  collection, onSnapshot, query, where, writeBatch
} from "firebase/firestore";
import {
  onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signOut, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider
} from "firebase/auth";
import { db, auth } from "./firebase.js";
import { periodsOf, groupsOf, classLevelsOf, slotLabel, periodNumber, samePeriod, periodCode, MAX_PERIODS } from "./schoolConfig.js";
import { PeriodsEditor, GroupsEditor, ClassLevelsEditor, CommitteeEditor } from "./SchoolStructure.jsx";
import { SCHOOL_ID, rememberSchool, forgetSchool, schoolUrl } from "./school.js";

const MIN_PASSWORD = 6;
// งานจัดการบัญชีของผู้ดูแลระบบ (เพิ่ม/ลบ/ตั้งรหัส/เปลี่ยนอีเมล) ทำฝั่งเซิร์ฟเวอร์ — ดู api/users.js
const adminApi = async (action, data) => {
  const token = await auth.currentUser.getIdToken();
  const res = await fetch("/api/users", {
    method:"POST",
    headers:{ "Content-Type":"application/json", Authorization:`Bearer ${token}` },
    body: JSON.stringify({ action, schoolId: SCHOOL_ID, ...data }),
  });
  const out = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(out.error || `เรียกเซิร์ฟเวอร์ไม่สำเร็จ (${res.status})`);
  return out;
};
const authErrorText = e => ({
  "auth/invalid-credential":"อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  "auth/wrong-password":"อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  "auth/user-not-found":"อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  "auth/invalid-email":"รูปแบบอีเมลไม่ถูกต้อง",
  "auth/email-already-in-use":"อีเมลนี้มีในระบบแล้ว",
  "auth/weak-password":`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`,
  "auth/too-many-requests":"ลองผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่",
  "auth/network-request-failed":"เชื่อมต่ออินเทอร์เน็ตไม่ได้",
  "auth/requires-recent-login":"กรุณาออกจากระบบแล้วเข้าใหม่ ก่อนเปลี่ยนรหัสผ่าน",
}[e?.code] || "เกิดข้อผิดพลาด กรุณาลองใหม่");

// ข้อมูลของแต่ละโรงเรียนอยู่ใต้ schools/{รหัสโรงเรียน}/ เท่านั้น
const inSchool = (...path) => ["schools", SCHOOL_ID, ...path];
const schoolRef  = () => doc(db, ...inSchool());
const accountRef = (uid) => doc(db, "sv_accounts", uid); // บัญชีนี้อยู่โรงเรียนไหน
const cfgRef   = (key) => doc(db, ...inSchool("sv_config", key));
const bkCol    = () => collection(db, ...inSchool("sv_bookings"));
const bkRef    = (id) => doc(db, ...inSchool("sv_bookings", id));
const usersCol = () => collection(db, ...inSchool("sv_users"));
const userRef  = (id) => doc(db, ...inSchool("sv_users", id));
let mainAdminId = ""; // ผู้ดูแลระบบหลักของโรงเรียน ลบหรือลดบทบาทไม่ได้
// คำขอรีเซ็ตรหัสผ่าน (ส่งจากหน้า login → ผู้ดูแลระบบตั้งรหัสชั่วคราวให้)
const rrCol    = () => collection(db, ...inSchool("sv_resetRequests"));
const rrRef    = (id) => doc(db, ...inSchool("sv_resetRequests", id));
const rrIdOf   = (email) => "rr_" + email.toLowerCase().replace(/[^a-z0-9]/g, "_");
const genTempPassword = () => {
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"; // ไม่มีตัวที่สับสน เช่น 0/O 1/l/I
  const a = new Uint32Array(8); crypto.getRandomValues(a);
  return Array.from(a, x => c[x % c.length]).join("");
};

const fsGet = async (key) => {
  try { const s = await getDoc(cfgRef(key)); return s.exists() ? s.data().value : null; }
  catch { return null; }
};
const fsSet = async (key, val) => {
  try { await setDoc(cfgRef(key), { value: val }); return true; } catch(e) { console.error(e); return false; }
};

// ═══════════════════════════════════════════════
//  CONSTANTS
// ═══════════════════════════════════════════════
const DEFAULT_DOMAIN = ""; // แต่ละโรงเรียนกำหนดเองในหน้าตั้งค่า (เว้นว่าง = ไม่จำกัด)
const TH_MONTHS   = ["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน","กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];
const TH_MONTHS_S = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
const WEEKDAYS    = ["อา","จ","อ","พ","พฤ","ศ","ส"];
// คาบเรียน กลุ่มสาระ และระดับชั้น มาจากการตั้งค่าของโรงเรียน — ดู applySchoolConfig
let TIME_SLOTS = [];
const ROLES      = { sysadmin:"ผู้ดูแลระบบ", admin:"ผู้บริหาร", teacher:"ครูผู้สอน" };
const SEAT_MARK  = ["①","②","③","④","⑤"];
const ROLE_COLOR = { sysadmin:"#be0e0e", admin:"#1E3A8A", teacher:"#166634" };

let SUBJECT_GROUPS = [];
let CLASS_LEVELS = [];

// ── multi-role helpers ──
const getRoles       = (u) => { if(!u) return []; if(Array.isArray(u.roles)&&u.roles.length) return u.roles; if(u.role) return [u.role]; return []; };
const hasRole        = (u,r) => getRoles(u).includes(r);
// นับว่าเป็นผู้บริหาร/ครู ถ้า role หลัก หรือ roles อย่างใดอย่างหนึ่งระบุไว้ (ข้อมูลเก่าอาจไม่ตรงกัน)
const isAdminUser    = u => !!u && (u.role==="admin" || hasRole(u,"admin"));
const isTeacherUser  = u => !!u && (u.role==="teacher" || hasRole(u,"teacher"));

// ── ผู้บริหารประจำกลุ่มสาระ (กรรมการท่านที่ 1 ถูกล็อกตามกลุ่มสาระของครูผู้จอง) ──
// ค่าเริ่มต้น: จับคู่จากชื่อ/นามสกุลผู้บริหาร — ปรับได้ใน ตั้งค่า > ผู้บริหารประจำกลุ่ม
// กลุ่มวิทยาศาสตร์และเทคโนโลยี แยกสาขา: ครูวิทยาศาสตร์ / ครูเทคโนโลยี (ฟิลด์ subjectTrack ของผู้ใช้)
const SCI_GROUP   = "วิทยาศาสตร์และเทคโนโลยี";
const SCI_TRACKS  = ["วิทยาศาสตร์","เทคโนโลยี"];
const TECH_KEY    = "วิทยาศาสตร์และเทคโนโลยี (ครูเทคโนโลยี)";
const supervisorKeyOf = u => u?.subjectGroup===SCI_GROUP&&u?.subjectTrack==="เทคโนโลยี" ? TECH_KEY : (u?.subjectGroup||"");
const groupLabel = u => u?.subjectGroup===SCI_GROUP&&u?.subjectTrack ? `${SCI_GROUP} (${u.subjectTrack})` : (u?.subjectGroup||"");
let SUPERVISOR_ROWS = [];
const applySchoolConfig = settings => {
  TIME_SLOTS = periodsOf(settings).map(slotLabel);
  SUBJECT_GROUPS = groupsOf(settings);
  CLASS_LEVELS = classLevelsOf(settings);
  SUPERVISOR_ROWS = SUBJECT_GROUPS.flatMap(g=>g===SCI_GROUP
    ? [{key:SCI_GROUP,label:`${SCI_GROUP} — ครูวิทยาศาสตร์`},{key:TECH_KEY,label:`${SCI_GROUP} — ครูเทคโนโลยี`}]
    : [{key:g,label:g}]);
};
const roomsOf = level => CLASS_LEVELS.find(l=>l.name===level)?.rooms || [];
const DEFAULT_GROUP_SUPERVISOR_KEYS = {
  [TECH_KEY]:["ธเนศ","น้อยดี"],
  "คณิตศาสตร์":["ธเนศ","น้อยดี"], "แนะแนว":["ธเนศ","น้อยดี"],
  "สังคมศึกษา ศาสนา และวัฒนธรรม":["สิทธิริทธิ์","วรชื่น"], "สุขศึกษาและพลศึกษา":["สิทธิริทธิ์","วรชื่น"], "ศิลปะ":["สิทธิริทธิ์","วรชื่น"],
  "ภาษาไทย":["สิทธิชัย","อริยทรัพย์"], "ภาษาต่างประเทศ":["สิทธิชัย","อริยทรัพย์"],
  "วิทยาศาสตร์และเทคโนโลยี":["อารักษ์","แตงน้อย"], "การงานอาชีพ":["อารักษ์","แตงน้อย"],
};
const defaultGroupSupervisor = (group,admins) => {
  const keys = SCHOOL_ID==="banmi" && DEFAULT_GROUP_SUPERVISOR_KEYS[group]; if(!keys) return null;
  return admins.find(a=>keys.some(k=>(a.displayName||"").includes(k)))||null;
};
const groupSupervisor = (group,admins,settings) => {
  const id = settings?.groupSupervisors?.[group];
  return (id&&admins.find(a=>a.id===id)) || defaultGroupSupervisor(group,admins);
};
// ครูรายบุคคลที่กำหนดผู้บริหารเฉพาะ (เช่น ครูเทคโนโลยี) มีลำดับสูงกว่ากลุ่มสาระ
const lockedSupervisorFor = (teacher,admins,settings) => {
  if(!teacher) return null;
  const oid = settings?.teacherSupervisors?.[teacher.id];
  const o = oid&&admins.find(a=>a.id===oid);
  if(o) return o;
  const key = supervisorKeyOf(teacher);
  return key ? groupSupervisor(key,admins,settings) : null;
};
const getPrimaryRole = (u) => { const rs=getRoles(u); return ["sysadmin","admin","teacher"].find(r=>rs.includes(r))||rs[0]||"teacher"; };
const getRoleLabel   = (u) => getRoles(u).map(r=>ROLES[r]||r).join(" / ");
const DEF_SETTINGS   = { schoolName:"", logo:null, domain:DEFAULT_DOMAIN };

const DEF_STRUCTURE = [
  { id:"ds1", name:"การวางแผนการจัดการเรียนรู้", items:[
    { id:"di1a", name:"การกำหนดจุดประสงค์การเรียนรู้",    maxScore:5 },
    { id:"di1b", name:"การออกแบบกิจกรรมการเรียนรู้",      maxScore:5 },
    { id:"di1c", name:"การจัดเตรียมสื่อและแหล่งเรียนรู้", maxScore:5 },
  ]},
  { id:"ds2", name:"การจัดกิจกรรมการเรียนรู้", items:[
    { id:"di2a", name:"การนำเข้าสู่บทเรียน",              maxScore:5 },
    { id:"di2b", name:"การดำเนินกิจกรรมการเรียนรู้",       maxScore:5 },
    { id:"di2c", name:"การใช้สื่อและเทคโนโลยี",           maxScore:5 },
    { id:"di2d", name:"การกระตุ้นและส่งเสริมผู้เรียน",    maxScore:5 },
    { id:"di2e", name:"การจัดการชั้นเรียน",               maxScore:5 },
  ]},
  { id:"ds3", name:"การวัดและประเมินผล", items:[
    { id:"di3a", name:"การวัดผลตามจุดประสงค์",            maxScore:5 },
    { id:"di3b", name:"เครื่องมือการวัดและประเมินผล",      maxScore:5 },
    { id:"di3c", name:"การนำผลไปพัฒนาผู้เรียน",           maxScore:5 },
  ]},
  { id:"ds4", name:"คุณลักษณะของผู้สอน", items:[
    { id:"di4a", name:"บุคลิกภาพและการแต่งกาย",           maxScore:5 },
    { id:"di4b", name:"ความรู้ในเนื้อหาวิชา",             maxScore:5 },
    { id:"di4c", name:"ความกระตือรือร้นและมุ่งมั่น",      maxScore:5 },
  ]},
];

// ═══════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════
const uid     = () => Date.now().toString(36) + Math.random().toString(36).slice(2,6);
const today   = () => new Date().toISOString().slice(0,10);
const fmtDate = d => { if(!d) return ""; const [y,m,day]=d.split("-"); return `${+day} ${TH_MONTHS_S[+m-1]} ${+y+543}`; };
const daysInM = (y,m) => new Date(y,m+1,0).getDate();
const firstD  = (y,m) => new Date(y,m,1).getDay();

const calcOneEval = (ev,str) => {
  if(!ev?.submitted) return null;
  let total=0, maxTotal=0;
  const dims = str.map(d => {
    let dt=0,dm=0;
    d.items.forEach(i=>{ dt+=ev.scores[i.id]||0; dm+=i.maxScore; });
    total+=dt; maxTotal+=dm;
    return {name:d.name,score:dt,max:dm};
  });
  return {total,maxTotal,pct:maxTotal>0?Math.round(total/maxTotal*100):0,pctExact:maxTotal>0?total/maxTotal*100:0,dims};
};

// รายข้อที่ถูกประเมิน: คะแนนเฉลี่ยของแต่ละข้อจากกรรมการที่ส่งแบบประเมินแล้ว (ทศนิยม 2 ตำแหน่ง)
const itemRowsOf = (b,str) => {
  const evs = Object.values(b.evals||{}).filter(ev=>ev?.submitted);
  const rows = [];
  str.forEach(d=>d.items.forEach(i=>{
    const vals = evs.map(ev=>ev.scores?.[i.id]).filter(v=>v!==undefined&&v!==null);
    if(!vals.length) return;
    const score = Math.round(vals.reduce((a,v)=>a+v,0)/vals.length*100)/100;
    rows.push({no:rows.length+1,name:i.name,score,max:i.maxScore,pct:i.maxScore>0?Math.round(score/i.maxScore*100):0});
  }));
  return rows;
};

// ✅ แก้ไข: ฟังก์ชัน calcAvgScore เพื่อแสดงค่าเฉลี่ยรายด้านเป็นทศนิยม 2 ตำแหน่ง
const calcAvgScore = (b,str) => {
  const results = Object.values(b.evals||{}).map(ev=>calcOneEval(ev,str)).filter(Boolean);
  if(results.length===0) return null;
  const avgPct   = Math.round(results.reduce((a,r)=>a+r.pct,0)/results.length);
  const avgPctExact = Math.round(results.reduce((a,r)=>a+r.pctExact,0)/results.length*100)/100;
  const avgTotal = Math.round(results.reduce((a,r)=>a+r.total,0)/results.length);
  // ✅ เปลี่ยน: คำนวณค่าเฉลี่ยแล้วปัดเศษเป็น 2 ตำแหน่งทศนิยม
  //     แทนการปัดเป็นจำนวนเต็ม (Math.round())
  const dims = str.map((d,i)=>{
    const avgScore = results.reduce((a,r)=>a+r.dims[i].score,0)/results.length;
    return {name:d.name,max:results[0].dims[i].max,score:Math.round(avgScore*100)/100};
  });
  return {avgPct,avgPctExact,avgTotal,maxTotal:results[0].maxTotal,dims,count:results.length};
};

// "ม.3/7 (ห้อง 324)" → {cls:"ม.3/7", room:"324"}
const splitClassRoom = s => { const m=(s||"").match(/^(.*?)\s*\((?:ห้อง\s*)?(.*)\)\s*$/); return m?{cls:m[1].trim(),room:m[2].trim()}:{cls:s||"",room:""}; };
// "08:20 - 09:10\n(คาบที่ 1)" → {period:"คาบที่ 1", range:"08:20 - 09:10"}
const splitTime = t => { const [range="",p=""]=(t||"").split("\n"); return {period:p.replace(/[()]/g,"").trim(), range:range.trim()}; };
// ── ผู้ทรงคุณวุฒิ (บุคคลภายนอก): ไม่มีบัญชีผู้ใช้ เก็บรายชื่อใน settings.externalExperts [{id:"ext_…", name, position}]
//    ผู้ดูแลระบบใส่แทนกรรมการท่านใดก็ได้ในรายการจอง และกรอกคะแนนแทน — คะแนนเฉลี่ยรวมเท่ากับกรรมการคนอื่น
const EXT_PREFIX = "ext_";
const isExtId = id => typeof id==="string" && id.startsWith(EXT_PREFIX);
const extName = e => `${e.name} (ผู้ทรงคุณวุฒิ)`;
const extPendingOf = b => evalIds(b).filter(id=>isExtId(id)&&!b.evals?.[id]?.submitted);
const committeeOf = b => [
  ...members(b).map(e=>({...e,tag:isExtId(e.id)?"ผู้ทรงคุณวุฒิ":e.tag,submitted:!!b.evals?.[e.id]?.submitted})),
  ...vacantSeats(b).map(v=>({id:`vacant${v.i}`,name:"รอแต่งตั้ง",tag:seatTag(v),submitted:false})),
];
const committeeNames = b => committeeOf(b).map(e=>e.name).join(", ");
const submittedCount = b => evalIds(b).filter(id=>b.evals?.[id]?.submitted).length;
const evalStatusList = b => members(b).map(e=>({id:e.id,name:e.name,submitted:!!b.evals?.[e.id]?.submitted}));
const pendingEvaluatorNames = b => evalStatusList(b).filter(e=>!e.submitted).map(e=>e.name).filter(Boolean);
const gradeOf        = pct => pct>=90?{label:"ดีเยี่ยม",color:"#14532D",bg:"#D1FAE5"}:pct>=80?{label:"ดีมาก",color:"#166634",bg:"#DCFCE7"}:pct>=70?{label:"ดี",color:"#78350F",bg:"#FEF3C7"}:pct>=60?{label:"พอใช่",color:"#78350F",bg:"#FEF3C7"}:{label:"ปรับปรุง",color:"#7F1D1D",bg:"#FEE2E2"};
const userBusy       = (uid2,date,time,bks,excId=null) => { if(!uid2) return false; return bks.some(b=>b.id!==excId&&b.date===date&&samePeriod(b.time,time)&&(b.teacherId===uid2||evalIds(b).includes(uid2))); };
// ─── ตารางสอน — ใช้หาคาบว่างของครู ───
// ข้อมูลหลัก: อัปโหลด CSV ใน ตั้งค่า > ตารางสอน (เก็บที่ sv_config/timetable) ถ้ายังไม่เคยอัปโหลดจะเป็นตารางว่าง
// รายการโยก/ยกเว้นรายวัน: sv_config/timetableExceptions = [{id,userId,date,period,status:"busy"|"free",note}]
const NAME_PREFIX = /^(ว่าที่\s*ร(?:้อย)?\.?\s*ต(?:รี)?\.?(?:หญิง)?|นางสาว|น\.ส\.|นาง|นาย|ครู|ดร\.|Mrs?\.|Ms\.|Miss)\s*/i;
const normName = s => {
  let t=(s||"").trim(), prev;
  do { prev=t; t=t.replace(NAME_PREFIX,""); } while(t!==prev);
  return t.replace(/\([^)]*\)/g," ").replace(/[.\s]+/g," ").trim().toLowerCase();
};
const BUILTIN_TIMETABLE = { term:"", teachers:[], uploadedAt:null };
// รวมข้อมูลตารางสอนเป็น context เดียว ส่งให้ทุกหน้าที่ต้องเช็กคาบว่าง
const makeTT = (doc,map,exceptions) => {
  const d = doc?.teachers?.length ? doc : BUILTIN_TIMETABLE;
  const list = d.teachers.map(t=>{ const n=normName(t.name); const [first="",...rest]=n.split(" "); return {...t,norm:n,first,last:rest.join(" ")}; });
  const exc = {};
  (exceptions||[]).forEach(e=>{ exc[`${e.userId}|${e.date}|${e.period}`]=e; });
  return { term:d.term||"", uploadedAt:d.uploadedAt||null, builtin:d===BUILTIN_TIMETABLE, list, map:map||{}, exceptions:exceptions||[], exc };
};
const autoTimetableOf = (user,tt) => {
  const n=normName(user?.displayName); if(!n||!tt) return null;
  const exact=tt.list.find(t=>t.norm===n||t.norm.replace(/ /g,"")===n.replace(/ /g,""));
  if(exact) return exact;
  const [first="",...rest]=n.split(" "), last=rest.join(" ");
  const both=tt.list.filter(t=>t.first===first&&last&&(t.last===last||t.last.startsWith(last)||last.startsWith(t.last)));
  if(both.length===1) return both[0];
  const byFirst=tt.list.filter(t=>t.first===first);
  return byFirst.length===1 ? byFirst[0] : null;
};
// tt.map[userId] = รหัสครูในตารางสอน (หรือ "none" = ไม่มีตารางสอน) — ใช้แทนการจับคู่ชื่ออัตโนมัติ
const timetableOf = (user,tt) => {
  const code = tt?.map?.[user?.id];
  if(code==="none") return null;
  if(code) return tt.list.find(t=>t.code===code)||null;
  return autoTimetableOf(user,tt);
};
const periodOf  = periodNumber;
const weekdayOf = date => new Date(`${date}T00:00:00`).getDay();
const isSchoolDay = date => { const d=weekdayOf(date); return d>=1&&d<=5; };
// ตามตารางสอนปกติ (ไม่รวมรายการโยก): true = มีคาบสอน/กิจกรรม, false = ว่าง, null = ไม่มีข้อมูล
const baseTeachingAt = (user,date,period,tt) => {
  const row=timetableOf(user,tt); if(!row) return null;
  const d=weekdayOf(date); if(d<1||d>5) return false;
  return (row.busy[d-1]||"").includes(periodCode(period));
};
const exceptionAt = (user,date,period,tt) => tt?.exc?.[`${user?.id}|${date}|${period}`]||null;
// สถานะจริงของคาบนั้น (รายการโยกรายวันมีผลก่อนตารางสอนปกติ)
const teachingAt = (user,date,time,tt) => {
  const p=periodOf(time), e=exceptionAt(user,date,p,tt);
  if(e) return e.status==="busy";
  return baseTeachingAt(user,date,p,tt);
};
// แปลง CSV ของชีทตารางสอน (หัวตาราง a101..a509) → {term, teachers:[{code,name,busy}]}
const parseCSV = text => {
  const rows=[]; let row=[], cell="", q=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if(c==='"') q=true;
    else if(c===','){ row.push(cell); cell=""; }
    else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n') i++; row.push(cell); rows.push(row); row=[]; cell=""; }
    else cell+=c;
  }
  if(cell||row.length){ row.push(cell); rows.push(row); }
  return rows;
};
const parseTimetableCSV = text => {
  const rows=parseCSV(text.replace(/^\uFEFF/,""));
  const hi=rows.findIndex(r=>r.includes("a101")&&r.includes("a501"));
  if(hi<0) throw new Error("ไม่พบหัวตาราง a101–a501 — ต้องเป็นไฟล์ CSV จากชีทที่ 1 (ตารางสอนครู)");
  const hdr=rows[hi], col={};
  // รับจำนวนคาบตามที่ไฟล์มี (a101, a102, ... สูงสุดคาบที่ MAX_PERIODS)
  const periods=Array.from({length:MAX_PERIODS},(_,i)=>i+1);
  const keyOf=(d,p)=>`a${d}${String(p).padStart(2,"0")}`;
  for(let d=1;d<=5;d++) for(const p of periods){ const idx=hdr.indexOf(keyOf(d,p)); if(idx>=0) col[keyOf(d,p)]=idx; else if(p<=TIME_SLOTS.length) throw new Error(`ไม่พบคอลัมน์ ${keyOf(d,p)}`); }
  const teachers=[], seen=new Set(); let term="";
  rows.slice(hi+1).forEach(r=>{
    const title=r.find(c=>/ตารางสอน\s+\d{3,}/.test(c||""))||"";
    const m=title.match(/ตารางสอน\s+(\d{3,})\s+(.*?)\s+ภาคเรียนที่\s*(\S+)/);
    if(!m||seen.has(m[1])) return;
    seen.add(m[1]); term=term||m[3];
    const busy=[1,2,3,4,5].map(d=>periods.filter(p=>(r[col[keyOf(d,p)]]||"").trim()).map(periodCode).join(""));
    teachers.push({code:m[1],name:m[2].trim(),busy});
  });
  if(!teachers.length) throw new Error("ไม่พบข้อมูลครูในไฟล์ (คอลัมน์แรกต้องขึ้นต้นด้วย \"ตารางสอน <รหัส> <ชื่อ> ภาคเรียนที่ ...\")");
  return {term,teachers};
};
// วันปิดทำการ: เก็บเป็น [{date:"2026-12-05", reason:"วันพ่อแห่งชาติ"}] (ข้อมูลเก่าเป็นสตริงวันที่ล้วน — อ่านได้เหมือนกัน)
const BLOCK_REASONS = ["วันหยุดราชการ","สอบกลางภาค","สอบปลายภาค","กิจกรรมโรงเรียน","ประชุม/อบรมครู","ปิดภาคเรียน"];
const normBlocked = arr => {
  const m = new Map();
  (Array.isArray(arr)?arr:[]).forEach(x=>{
    const date = typeof x==="string" ? x : x?.date;
    if(typeof date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(date)) m.set(date,{date,reason:typeof x==="string"?"":String(x.reason||"").slice(0,120)});
  });
  return [...m.values()].sort((a,b)=>a.date.localeCompare(b.date));
};
const blockedMap = arr => Object.fromEntries(normBlocked(arr).map(b=>[b.date,b.reason]));
const isEvaluator    = (userId,bookings) => bookings.some(b=>evalIds(b).includes(userId));
const getStartOfAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  const startYear = now.getMonth() < 4 ? year - 1 : year;
  return `${startYear}-05-01`;
};

// ─── ภาคเรียน (ตั้งค่าใน ตั้งค่าระบบ > ภาคเรียน) ───
const termLabel    = t => t ? `ภาคเรียนที่ ${t.term} ปีการศึกษา ${t.year}` : "ทุกภาคเรียน";
const sortTerms    = ts => [...(ts||[])].sort((a,b)=>b.start.localeCompare(a.start));
const termOfDate   = (date,ts) => (ts||[]).find(t=>t.start&&t.end&&date>=t.start&&date<=t.end)||null;
const inTerm       = (b,t) => !t || (b.date>=t.start && b.date<=t.end);
const defaultTermId= ts => { const cur=termOfDate(today(),ts); if(cur) return cur.id; const past=sortTerms(ts).find(t=>t.start<=today()); return (past||sortTerms(ts)[0])?.id||""; };

function TermPicker({terms,value,onChange}){
  if(!terms||terms.length===0) return null;
  return (
    <select value={value} onChange={e=>onChange(e.target.value)} aria-label="เลือกภาคเรียน"
      style={{padding:"8px 12px",borderRadius:10,border:"1.5px solid rgba(255,255,255,.4)",background:"rgba(255,255,255,.15)",color:"#fff",fontFamily:"var(--font-th)",fontSize:13,fontWeight:700,cursor:"pointer",outline:"none",maxWidth:"100%"}}>
      {sortTerms(terms).map(t=><option key={t.id} value={t.id} style={{color:"#1F2937"}}>📆 {termLabel(t)}</option>)}
      <option value="" style={{color:"#1F2937"}}>📆 ทุกภาคเรียน</option>
    </select>
  );
}

// ═══════════════════════════════════════════════
//  CSS
// ═══════════════════════════════════════════════
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+Thai:wght@100..900&family=Sriracha&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
body{font-family:var(--font-th);}
button,input,select,textarea{font-family:inherit;}
:root{
  --font-th: 'Noto Serif Thai', serif;
  --P:#1E3A8A;--PD:#1E2F6B;--PL:#EEF2FF;
  --A:#F59E0B;--AD:#D97706;
  --G:#16A34A;--R:#DC2626;
  --T:#1E293B;--TS:#64748B;--BD:#E2E8F0;--BG:#F1F5F9;--W:#FFFFFF;
  --radius-lg:20px;--radius-md:14px;--radius-sm:12px;
  --shadow-card: 0 10px 30px -12px rgba(15,26,61,.18);
  --shadow-hover: 0 16px 36px -12px rgba(15,26,61,.26);
  --border-card: 1px solid rgba(15,26,61,.04);
  --grad: linear-gradient(135deg,#1E3A8A 0%,#2563EB 55%,#0EA5E9 100%);
}
body,#root{font-family:var(--font-th);background:var(--BG);color:var(--T);min-height:100vh;}
@keyframes fadeUp{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes pulse{0%,100%{opacity:1;box-shadow:0 0 0 2px rgba(34,197,94,.25);}50%{opacity:.5;box-shadow:0 0 0 5px rgba(34,197,94,.05);}}
@keyframes shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-5px)}75%{transform:translateX(5px)}}
@keyframes boxIdle{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-6px) rotate(-1.5deg)}}
@keyframes boxShake{0%,100%{transform:rotate(0) scale(1)}10%{transform:rotate(-9deg) scale(1.03)}20%{transform:rotate(8deg) scale(1.05)}30%{transform:rotate(-10deg) scale(1.04)}40%{transform:rotate(9deg) scale(1.07)}50%{transform:rotate(-7deg) scale(1.05)}60%{transform:rotate(10deg) scale(1.08)}70%{transform:rotate(-8deg) scale(1.06)}80%{transform:rotate(6deg) scale(1.09)}90%{transform:rotate(-4deg) scale(1.1)}}
@keyframes lidPop{0%{transform:translateY(0) rotate(0)}100%{transform:translate(70px,-130px) rotate(38deg);opacity:0}}
@keyframes boxSink{0%{transform:scale(1.1)}100%{transform:scale(.85) translateY(20px);opacity:0}}
@keyframes cardReveal{0%{transform:translateY(50px) scale(.4) rotateY(180deg);opacity:0}60%{transform:translateY(-12px) scale(1.08) rotateY(0);opacity:1}100%{transform:none;opacity:1}}
@keyframes raysSpin{from{transform:translate(-50%,-50%) rotate(0deg)}to{transform:translate(-50%,-50%) rotate(360deg)}}
@keyframes confettiFall{0%{transform:translate(0,0) rotate(0);opacity:1}100%{transform:translate(var(--dx),var(--dy)) rotate(var(--rot));opacity:0}}
@keyframes sparkle{0%,100%{opacity:.2;transform:scale(.6)}50%{opacity:1;transform:scale(1.15)}}
.draw-stage{position:relative;height:250px;display:flex;align-items:center;justify-content:center;overflow:hidden;border-radius:14px;background:radial-gradient(circle at 50% 60%,#FDF4FF 0%,#F5F3FF 45%,#EEF2FF 100%);}
.draw-rays{position:absolute;left:50%;top:50%;width:520px;height:520px;background:repeating-conic-gradient(rgba(245,158,11,.18) 0deg 10deg,transparent 10deg 20deg);border-radius:50%;transform:translate(-50%,-50%);animation:raysSpin 14s linear infinite;pointer-events:none;-webkit-mask-image:radial-gradient(circle,#000 20%,transparent 65%);mask-image:radial-gradient(circle,#000 20%,transparent 65%);}
.mbox{position:relative;width:130px;height:130px;cursor:pointer;}
.mbox-body{position:absolute;bottom:0;left:8px;right:8px;height:92px;border-radius:10px;background:linear-gradient(135deg,#A855F7,#7C3AED 55%,#5B21B6);box-shadow:0 12px 26px rgba(91,33,182,.35),inset 0 -6px 0 rgba(0,0,0,.12);display:flex;align-items:center;justify-content:center;color:#fff;font-size:40px;font-weight:900;text-shadow:0 2px 0 rgba(0,0,0,.2);}
.mbox-lid{position:absolute;top:14px;left:0;right:0;height:30px;border-radius:8px;background:linear-gradient(135deg,#C084FC,#9333EA);box-shadow:0 4px 10px rgba(91,33,182,.3);z-index:2;}
.mbox-ribbon-v{position:absolute;left:50%;top:0;bottom:0;width:18px;margin-left:-9px;background:linear-gradient(#FCD34D,#F59E0B);}
.mbox-bow{position:absolute;top:-16px;left:50%;margin-left:-22px;width:44px;height:22px;}
.mbox-bow::before,.mbox-bow::after{content:"";position:absolute;top:0;width:22px;height:22px;border:5px solid #F59E0B;border-radius:50% 50% 0 50%;background:#FCD34D;}
.mbox-bow::before{left:0;transform:rotate(-20deg);}
.mbox-bow::after{right:0;transform:scaleX(-1) rotate(-20deg);}
.mbox.idle{animation:boxIdle 2.2s ease-in-out infinite;}
.mbox.shaking{animation:boxShake .55s ease-in-out infinite;}
.mbox.opening .mbox-lid{animation:lidPop .55s cubic-bezier(.3,1.6,.6,1) forwards;}
.mbox.opening .mbox-body{animation:boxSink .6s .25s ease-in forwards;}
.draw-card{position:relative;z-index:3;background:linear-gradient(160deg,#fff,#FFFBEB);border:3px solid #F59E0B;border-radius:16px;padding:18px 26px;text-align:center;box-shadow:0 14px 34px rgba(245,158,11,.35);animation:cardReveal .8s cubic-bezier(.2,1.3,.5,1) both;min-width:220px;max-width:90%;}
.confetti{position:absolute;left:50%;top:50%;width:9px;height:14px;border-radius:2px;animation:confettiFall 1.4s ease-out forwards;pointer-events:none;z-index:2;}
.sparkle{position:absolute;font-size:18px;animation:sparkle 1.4s ease-in-out infinite;pointer-events:none;}
@keyframes slideDown{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.page-fade{animation:fadeUp .3s ease-out;}
.inp{width:100%;padding:10px 13px;border:1.5px solid var(--BD);border-radius:var(--radius-sm);font-family:var(--font-th);font-size:14px;background:var(--W);outline:none;transition:border-color .2s,box-shadow .2s;color:var(--T);}
.inp:focus{border-color:var(--P);box-shadow:0 0 0 3px rgba(30,58,138,.12);}
.inp:disabled{background:#F9FAFB;color:#9CA3AF;cursor:not-allowed;}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 18px;border-radius:var(--radius-sm);border:none;cursor:pointer;font-family:var(--font-th);font-size:14px;font-weight:600;transition:all .18s;white-space:nowrap;letter-spacing:.01em;min-height:40px;}
.btn:active{transform:scale(.97);}
.btn:disabled{opacity:.45;cursor:not-allowed;}
.bp{background:var(--grad);color:#fff;box-shadow:0 6px 16px -6px rgba(37,99,235,.55);}
.bp:hover:not(:disabled){filter:brightness(1.08);box-shadow:0 8px 20px -6px rgba(37,99,235,.6);}
.ba{background:var(--A);color:#422006;}
.ba:hover:not(:disabled){background:var(--AD);}
.bg{background:var(--G);color:#fff;box-shadow:0 2px 8px rgba(22,163,74,.22);}
.bg:hover:not(:disabled){background:#15803D;}
.br{background:var(--R);color:#fff;box-shadow:0 2px 8px rgba(220,38,38,.2);}
.br:hover:not(:disabled){background:#B91C1C;}
.bx{background:var(--PL);color:var(--P);border:1.5px solid #C7D2FE;}
.bx:hover:not(:disabled){background:#C7D2FE;}
.bo{background:var(--W);color:var(--T);border:1.5px solid var(--BD);}
.bo:hover:not(:disabled){background:#F5F7FF;}
.card{background:var(--W);border-radius:var(--radius-lg);box-shadow:var(--shadow-card);padding:22px;border:var(--border-card);transition:box-shadow .2s;}
.card:hover{box-shadow:var(--shadow-hover);}
.frow{display:flex;flex-direction:column;gap:5px;margin-bottom:14px;}
.flbl{font-size:12.5px;font-weight:700;color:#4B5563;letter-spacing:.02em;}
.g2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:16px;}
.g3{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:12px;}
.g4{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:12px;}
.badge-p{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:20px;font-size:11.5px;font-weight:700;background:#FEF3C7;color:#92400E;}
.badge-d{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:20px;font-size:11.5px;font-weight:700;background:#D1FAE5;color:#065F46;}
.badge-part{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:20px;font-size:11.5px;font-weight:700;background:#DBEAFE;color:#1E40AF;}
.rt-dot{width:7px;height:7px;border-radius:50%;background:#22c55e;display:inline-block;margin-right:6px;box-shadow:0 0 0 2px rgba(34,197,94,.25);animation:pulse 2s infinite;}
.score-btn{width:40px;height:40px;border-radius:50%;border:2px solid var(--BD);background:var(--W);cursor:pointer;font-family:var(--font-th);font-size:14px;font-weight:700;transition:all .15s;color:var(--TS);}
.score-btn:hover:not(:disabled){border-color:var(--P);color:var(--P);background:var(--PL);transform:scale(1.08);}
.score-btn.active{background:var(--grad);color:#fff;border-color:var(--P);box-shadow:0 2px 10px rgba(30,58,138,.35);}
.score-btn:disabled{opacity:.4;cursor:not-allowed;}
.progress-bar{height:8px;border-radius:99px;background:#E5E7EB;overflow:hidden;}
.progress-fill{height:100%;border-radius:99px;transition:width .6s cubic-bezier(.4,0,.2,1);}
.stat-card{border-radius:var(--radius-lg);padding:22px 20px;border:var(--border-card);box-shadow:var(--shadow-card);transition:transform .18s,box-shadow .18s;}
.stat-card:hover{transform:translateY(-2px);box-shadow:var(--shadow-hover);}
.tab-btn{padding:9px 18px;border:none;background:none;cursor:pointer;font-family:var(--font-th);font-size:14px;font-weight:600;color:var(--TS);border-bottom:2.5px solid transparent;transition:all .18s;}
.tab-btn.active{color:var(--P);border-bottom-color:var(--P);}
.tab-btn:hover:not(.active){color:var(--T);}
.tbl-row:hover td{background:#F5F7FF!important;}
.scroll-fade{position:relative;}
.scroll-fade::after{content:"";position:absolute;top:0;right:0;bottom:0;width:22px;background:linear-gradient(90deg,transparent,rgba(0,0,0,.06));pointer-events:none;}
.nav-toggle{display:none;}
.nav-desktop{display:flex;}
.nav-mobile{display:none;}
@media(max-width:860px){
  .nav-toggle{display:inline-flex;}
  .nav-desktop{display:none;}
  .nav-mobile{display:flex;}
}
@media(max-width:640px){
  .card{padding:16px;}
  .score-btn{width:36px;height:36px;}
}
@media(max-width:480px){
  .step-lbl{display:none;}
}
/* ── โครงหน้า: แถบเมนูด้านซ้าย + หัวหน้าแบบบาง ── */
.sidebar{position:fixed;top:0;bottom:0;left:0;width:248px;z-index:400;display:flex;flex-direction:column;color:#fff;background:linear-gradient(180deg,#0F1A3D 0%,#1E3A8A 60%,#1E40AF 100%);box-shadow:4px 0 24px rgba(15,26,61,.18);transition:transform .22s ease;}
.side-brand{display:flex;align-items:center;gap:12px;padding:16px 16px 14px;border-bottom:1px solid rgba(255,255,255,.1);}
.side-logo{width:48px;height:48px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;font-size:24px;flex-shrink:0;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.25);}
.side-logo img{width:100%;height:100%;object-fit:contain;padding:2px;}
.side-line2{font-weight:700;font-size:15px;color:#7DD3FC;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.side-user{display:flex;align-items:center;gap:10px;margin:12px 12px 4px;padding:9px 12px;border-radius:14px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);}
.side-avatar{width:34px;height:34px;border-radius:50%;background:rgba(125,211,252,.22);color:#E0F2FE;display:flex;align-items:center;justify-content:center;font-weight:800;flex-shrink:0;}
.side-nav{flex:1;overflow-y:auto;padding:8px 12px;display:flex;flex-direction:column;gap:2px;}
.side-nav::-webkit-scrollbar{width:6px;}
.side-nav::-webkit-scrollbar-thumb{background:rgba(255,255,255,.25);border-radius:6px;}
.nav-item{display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;border:none;border-radius:12px;background:transparent;color:#E0E7FF;font-size:14px;font-weight:500;cursor:pointer;text-align:left;transition:background .15s;}
.nav-item:hover{background:rgba(255,255,255,.08);}
.nav-item.active{background:rgba(255,255,255,.14);box-shadow:inset 3px 0 0 #38BDF8;color:#fff;font-weight:700;}
.nav-ic{width:22px;text-align:center;font-size:16px;flex-shrink:0;}
.side-sub{display:flex;flex-direction:column;gap:1px;margin:2px 0 6px 12px;padding-left:8px;border-left:1px solid rgba(255,255,255,.18);}
.side-sub-title{font-size:11px;font-weight:700;color:#7DD3FC;padding:8px 10px 3px;}
.side-nav .nav-item{flex-shrink:0;}
.nav-item.sub{padding:7px 10px;font-size:13px;gap:8px;line-height:1.35;}
.nav-item.sub .nav-ic{width:18px;font-size:13px;}
.settings-picker{display:none;margin-bottom:16px;font-weight:700;}
.nav-badge{background:#F59E0B;color:#1a0000;border-radius:20px;padding:0 7px;font-size:11px;font-weight:800;}
.side-logout{margin:6px 12px 14px;width:auto;color:#FECACA;border-top:1px solid rgba(255,255,255,.08);}
.side-logout:hover{background:rgba(220,38,38,.22);}
.app-main{margin-left:248px;min-height:100vh;}
.topbar{position:sticky;top:0;z-index:300;display:flex;align-items:center;gap:12px;min-height:54px;padding:8px 24px;background:rgba(255,255,255,.9);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-bottom:1px solid #E2E8F0;}
.topbar-title{flex:1;min-width:0;font-size:17px;font-weight:700;color:#172554;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.topbar-user{margin-left:auto;text-align:right;flex-shrink:1;min-width:0;max-width:45%;line-height:1.3;}
.topbar-user > div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.topbar-title{flex-shrink:0;max-width:60%;}
.topbar-menu{width:38px;height:38px;border-radius:12px;border:none;background:#F1F5F9;color:#172554;font-size:18px;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0;}
.side-backdrop{display:none;}
@media(max-width:860px){
  .sidebar{transform:translateX(-100%);}
  .sidebar.open{transform:none;}
  .side-backdrop{display:block;position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:350;animation:fadeUp .15s ease-out;}
  .app-main{margin-left:0;}
  .settings-picker{display:block;}
  .topbar{padding:8px 14px;}
  .topbar-title{font-size:16px;}
  .tb-clock{display:none;}
}
.bottom-nav{display:none;position:fixed;left:0;right:0;bottom:0;z-index:320;background:rgba(255,255,255,.96);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-top:1px solid #E2E8F0;padding:6px 4px calc(6px + env(safe-area-inset-bottom));justify-content:space-around;}
.bottom-nav button{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;background:none;border:none;cursor:pointer;color:#64748B;padding:4px 2px;min-width:0;}
.bottom-nav button.active{color:#1D4ED8;font-weight:700;}
.bn-ic{position:relative;font-size:19px;line-height:1.2;}
.bottom-nav button.active .bn-ic{filter:drop-shadow(0 2px 4px rgba(37,99,235,.35));}
.bn-lb{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
.bn-badge{position:absolute;top:-4px;right:-12px;background:#F59E0B;color:#1a0000;border-radius:20px;padding:0 5px;font-size:9.5px;font-weight:800;}
@media(max-width:860px){
  .bottom-nav{display:flex;}
  .app-content{padding-bottom:92px!important;}
}

/* ── หน้าแรก ── */
.home{display:flex;flex-direction:column;gap:18px;}
.home-hero{position:relative;overflow:hidden;border-radius:24px;padding:24px 26px;color:#fff;
  background-image:radial-gradient(circle at 12% 18%,rgba(14,165,233,.45),transparent 42%),radial-gradient(circle at 88% 85%,rgba(37,99,235,.5),transparent 48%),linear-gradient(135deg,#0F1A3D 0%,#1E3A8A 100%);
  box-shadow:0 18px 40px -18px rgba(15,26,61,.6);}
.home-hero-glow{position:absolute;right:-60px;top:-60px;width:220px;height:220px;border-radius:50%;background:rgba(255,255,255,.06);pointer-events:none;}
.home-hero-row{position:relative;display:flex;align-items:center;gap:18px;flex-wrap:wrap;}
.home-logo{width:72px;height:72px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;font-size:36px;flex-shrink:0;overflow:hidden;box-shadow:0 0 0 4px rgba(255,255,255,.18),0 6px 18px rgba(0,0,0,.3);}
.home-logo img{width:100%;height:100%;object-fit:contain;padding:4px;}
.home-greet{font-size:14px;color:#BAE6FD;font-weight:600;}
.home-name{font-size:clamp(22px,4.2vw,30px);font-weight:800;line-height:1.25;margin:2px 0 10px;color:#fff;overflow-wrap:anywhere;}
.home-chips{display:flex;flex-wrap:wrap;gap:6px;}
.home-chip{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:4px 11px;border-radius:99px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.18);color:#E0F2FE;}
.home-chip-term{background:rgba(252,211,77,.18);border-color:rgba(252,211,77,.4);color:#FDE68A;}
.home-slogan{font-family:'Sriracha',var(--font-th);color:#FCD34D;font-size:clamp(20px,2.6vw,28px);line-height:1.2;text-align:center;transform:rotate(-4deg);text-shadow:0 2px 12px rgba(0,0,0,.35);margin-left:auto;padding:0 6px;}
.home-slogan small{display:block;font-size:.62em;color:#E0E7FF;transform:rotate(2deg);margin-top:2px;}
.home-alerts{display:flex;flex-direction:column;gap:8px;}
.home-alert{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:12px 16px;border-radius:14px;border:1.5px solid;cursor:pointer;font-size:14px;font-weight:600;transition:transform .15s,box-shadow .15s;}
.home-alert:hover{transform:translateY(-1px);box-shadow:var(--shadow-card);}
.home-alert-warn{background:#FFFBEB;border-color:#FCD34D;color:#92400E;}
.home-alert-danger{background:#FEF2F2;border-color:#FECACA;color:#991B1B;}
.home-alert-info{background:#EFF6FF;border-color:#BFDBFE;color:#1E40AF;}
.home-alert-ic{font-size:20px;flex-shrink:0;}
.home-alert-tx{flex:1;min-width:0;}
.home-alert-cta{flex-shrink:0;font-weight:800;white-space:nowrap;}
.home-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;}
.home-stat{display:flex;align-items:center;gap:12px;padding:16px;border-radius:18px;border:1px solid rgba(15,26,61,.05);box-shadow:var(--shadow-card);}
.home-stat-ic{width:42px;height:42px;border-radius:12px;background:rgba(255,255,255,.65);display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;}
.home-stat-v{font-size:26px;font-weight:900;line-height:1.1;}
.home-stat-l{font-size:12.5px;font-weight:700;opacity:.85;margin-top:2px;}
.home-cols{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:18px;align-items:start;}
.home-sec-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;}
.home-sec-h h3{font-size:15px;font-weight:700;color:var(--P);}
.home-more{background:none;border:none;color:#1D4ED8;font-size:13px;font-weight:600;cursor:pointer;text-decoration:underline;padding:0;flex-shrink:0;}
.home-empty{padding:26px 10px;text-align:center;color:var(--TS);font-size:13.5px;background:#F8FAFC;border-radius:14px;}
.home-up{display:flex;flex-direction:column;gap:8px;}
.home-up-row{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:14px;background:#F8FAFC;border:1px solid var(--BD);}
.home-up-row.is-today{background:#FFFBEB;border-color:#FDE68A;}
.home-date{width:50px;flex-shrink:0;text-align:center;border-radius:12px;background:#fff;border:1px solid var(--BD);padding:4px 0;line-height:1.15;}
.home-date b{display:block;font-size:19px;color:var(--P);}
.home-date span{font-size:11px;color:var(--TS);font-weight:600;}
.home-up-name{font-weight:700;font-size:14px;}
.home-up-sub{font-size:12px;color:var(--TS);}
.home-tag{flex-shrink:0;font-size:11px;font-weight:700;padding:3px 9px;border-radius:99px;background:#E0E7FF;color:#3730A3;white-space:nowrap;}
.home-tag.self{background:#DCFCE7;color:#166534;}
.home-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
.home-tile{display:flex;align-items:center;gap:10px;text-align:left;padding:12px;border-radius:14px;border:1.5px solid var(--BD);background:#fff;cursor:pointer;transition:border-color .15s,transform .15s,box-shadow .15s;}
.home-tile:hover{border-color:#93C5FD;transform:translateY(-2px);box-shadow:var(--shadow-card);}
.home-tile-ic{position:relative;width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0;}
.home-tile-badge{position:absolute;top:-6px;right:-8px;background:#F59E0B;color:#1a0000;border-radius:99px;padding:0 6px;font-size:10.5px;font-weight:800;}
.home-tile-lb{display:block;font-size:14px;font-weight:700;color:var(--T);}
.home-tile-ds{display:block;font-size:11.5px;color:var(--TS);line-height:1.4;}
.home-foot{text-align:center;font-size:12px;color:var(--TS);padding:4px 0 8px;}
@media(max-width:1100px){ .home-cols{grid-template-columns:minmax(0,1fr);} }
@media(max-width:860px){ .home-stats{grid-template-columns:repeat(2,minmax(0,1fr));} }
@media(max-width:640px){
  .home{gap:14px;}
  .home-hero{padding:18px;border-radius:20px;}
  .home-logo{width:56px;height:56px;font-size:28px;}
  .home-slogan{margin:4px auto 0;}
  .home-stat{padding:12px;gap:10px;}
  .home-stat-ic{width:36px;height:36px;font-size:17px;}
  .home-stat-v{font-size:22px;}
  .home-alert{flex-wrap:wrap;}
}
@media(max-width:420px){ .home-tiles{grid-template-columns:minmax(0,1fr);} }

/* ── หัวหน้าเพจ ── */
.ph{border-radius:20px;padding:16px 22px;margin-bottom:20px;color:#fff;position:relative;overflow:hidden;background:var(--grad);box-shadow:0 10px 30px -12px rgba(15,26,61,.45);}
.ph-row{display:flex;align-items:center;gap:16px;position:relative;flex-wrap:wrap;}
.ph-right{flex:0 1 auto;min-width:0;max-width:100%;}
.ph-right select{max-width:100%;}

/* ── responsive ทั่วไป ── */
h1,h2,h3{margin:0;}
.tabs-scroll{display:flex;gap:0;border-bottom:2px solid var(--BD);margin-bottom:20px;overflow-x:auto;scrollbar-width:thin;-webkit-overflow-scrolling:touch;}
.tabs-scroll .tab-btn{white-space:nowrap;flex-shrink:0;}
.urow{flex-wrap:wrap;}
.urow-info{flex:1 1 180px!important;min-width:0;}
.urow-ctl{margin-left:auto;}
@media(max-width:860px){
  .app-content{padding-left:12px!important;padding-right:12px!important;padding-top:14px!important;}
}
@media(max-width:640px){
  .ph{padding:14px 16px;border-radius:18px;margin-bottom:14px;}
  .ph-title{font-size:17px!important;}
  .ph-right{flex:1 1 100%;}
  .ph-right > div{width:100%;}
  .btn{white-space:normal;}
  .tab-btn{padding:9px 12px;font-size:13.5px;}
  .urow{padding:12px!important;gap:10px!important;}
  .urow-ctl{margin-left:54px;}
  /* ตารางสรุปผล → การ์ดทีละรายการ */
  .rtable thead{display:none;}
  .rtable, .rtable tbody, .rtable tr, .rtable td{display:block;width:100%;}
  .rtable{min-width:0!important;}
  .rtable tr{padding:12px 14px;border-bottom:8px solid var(--BG)!important;}
  .rtable td{padding:3px 0!important;min-width:0!important;white-space:normal!important;}
  .rtable td[data-label]::before{content:attr(data-label);display:block;font-size:11px;font-weight:700;color:var(--TS);margin-top:4px;}
  .rtable td.rt-no{display:none;}
  .rtable td.rt-main{font-size:15px;}
  .rtable td.rt-act > div{flex-direction:row!important;flex-wrap:wrap;min-width:0!important;margin-top:8px;}
  .rtable td.rt-act .btn{flex:1 1 auto;}
  .rtable td.rt-inline{display:inline-block;width:auto;margin-right:22px;vertical-align:top;}
  .scroll-fade:has(.rtable)::after{display:none;}
}
@media print{
  .np{display:none!important;}
  .app-main{margin-left:0!important;}
  body{background:white;}
  .card{box-shadow:none!important;border:1px solid #ddd!important;}
}
`;

// ═══════════════════════════════════════════════
//  MINI CALENDAR
// ═══════════════════════════════════════════════
function MiniCal({year,month,onPrev,onNext,renderCell}){
  const dim=daysInM(year,month),fd=firstD(year,month);
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
        <button onClick={onPrev} style={{background:"none",border:"none",cursor:"pointer",fontSize:22,color:"var(--P)",padding:"2px 8px",lineHeight:1}}>‹</button>
        <span style={{fontWeight:700,fontSize:15}}>{TH_MONTHS[month]} {year+543}</span>
        <button onClick={onNext} style={{background:"none",border:"none",cursor:"pointer",fontSize:22,color:"var(--P)",padding:"2px 8px",lineHeight:1}}>›</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:3}}>
        {WEEKDAYS.map(d=><div key={d} style={{textAlign:"center",fontSize:11,fontWeight:700,color:"var(--TS)",paddingBottom:4}}>{d}</div>)}
        {Array.from({length:fd},(_,i)=><div key={"e"+i}/>)}
        {Array.from({length:dim},(_,i)=>{
          const day=i+1,ds=`${year}-${String(month+1).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
          return renderCell(day,ds);
        })}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  PAGE HEADER
// ═══════════════════════════════════════════════
function PageHeader({icon,title,subtitle,right}){
  return(
    <div className="ph">
      <div style={{position:"absolute",top:-50,right:-50,width:180,height:180,borderRadius:"50%",background:"rgba(255,255,255,.06)",pointerEvents:"none"}}/>
      <div style={{position:"absolute",bottom:-70,left:-30,width:220,height:220,borderRadius:"50%",background:"rgba(255,255,255,.04)",pointerEvents:"none"}}/>
      <div style={{position:"absolute",top:"50%",right:80,transform:"translateY(-50%)",width:60,height:60,borderRadius:"50%",background:"rgba(255,255,255,.04)",pointerEvents:"none"}}/>
      <div className="ph-row">
        <div style={{width:44,height:44,borderRadius:14,background:"rgba(255,255,255,.18)",border:"1.5px solid rgba(255,255,255,.30)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:21,flexShrink:0}}>
          {icon}
        </div>
        <div style={{flex:"1 1 220px",minWidth:0}}>
          <div className="ph-title" style={{fontWeight:800,fontSize:18.5,lineHeight:1.25,textShadow:"0 1px 4px rgba(0,0,0,.15)"}}>{title}</div>
          {subtitle&&<div style={{fontSize:13,opacity:.82,marginTop:4}}>{subtitle}</div>}
        </div>
        {right&&<div className="ph-right">{right}</div>}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  DONUT CHART
// ═══════════════════════════════════════════════
function DonutChart({segments,size=140,thickness=16,centerLabel,centerSub}){
  const total = segments.reduce((a,s)=>a+s.value,0);
  const r = (size-thickness)/2;
  const c = 2*Math.PI*r;
  let offset = 0;
  const shown = segments.filter(s=>s.value>0);
  return (
    <div style={{position:"relative",width:size,height:size,flexShrink:0}}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{transform:"rotate(-90deg)"}}>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="#EEF1F8" strokeWidth={thickness}/>
        {total>0&&shown.map((s,i)=>{
          const len=(s.value/total)*c, dash=`${len} ${c-len}`, dashOffset=-offset;
          offset+=len;
          return <circle key={i} cx={size/2} cy={size/2} r={r} fill="none" stroke={s.color} strokeWidth={thickness}
            strokeDasharray={dash} strokeDashoffset={dashOffset} strokeLinecap={shown.length>1?"butt":"round"}
            style={{transition:"stroke-dasharray .6s ease"}}/>;
        })}
      </svg>
      <div style={{position:"absolute",inset:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",textAlign:"center"}}>
        {centerLabel!=null&&<div style={{fontSize:size*0.17,fontWeight:800,color:"var(--P)",lineHeight:1}}>{centerLabel}</div>}
        {centerSub&&<div style={{fontSize:size*0.075,color:"var(--TS)",marginTop:3}}>{centerSub}</div>}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  LOGIN & REGISTER
// ═══════════════════════════════════════════════
function LoginPage({settings}){
  const [mode, setMode] = useState("login"); // login | register | forgot
  const isRegister = mode==="register", isForgot = mode==="forgot";
  const setIsRegister = v => setMode(v?"register":"login");
  const [note, setNote] = useState("");
  const [email,setEmail] = useState("");
  const [pw,setPw] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [show,setShow] = useState(false);
  const [err,setErr] = useState("");
  const [msg,setMsg] = useState("");
  const [agreed, setAgreed] = useState(false);
  const domain=settings.domain||DEFAULT_DOMAIN;

  const profileRef = user => userRef(user.uid);

  const doLogin=async()=>{
    const em=email.trim().toLowerCase();
    if(!em){setErr("กรุณากรอกอีเมล");return;}
    if(!pw){setErr("กรุณากรอกรหัสผ่าน");return;}
    try {
      const { user } = await signInWithEmailAndPassword(auth, em, pw);
      const snap = await getDoc(profileRef(user)).catch(()=>null);
      const me = snap?.data();
      if(!me){
        // บัญชีของโรงเรียนอื่น → บอกลิงก์ที่ถูกต้อง
        const home = (await getDoc(accountRef(user.uid)).catch(()=>null))?.data()?.schoolId;
        if(home && home!==SCHOOL_ID){ await signOut(auth); setErr(`บัญชีนี้เป็นของโรงเรียนอื่น กรุณาเข้าที่ ${schoolUrl(home)}`); return; }
      }
      if(!me || (!me.approved && !hasRole(me,"sysadmin"))){
        await signOut(auth);
        setErr(me ? "บัญชียังไม่ได้รับการอนุมัติ กรุณารอผู้ดูแลระบบ" : "ไม่พบข้อมูลผู้ใช้ กรุณาลงทะเบียน หรือติดต่อผู้ดูแลระบบ");
      }
    } catch (error) { setErr(authErrorText(error)); }
  };

  const doRegister=async()=>{
    const em=email.trim().toLowerCase();
    if(!displayName.trim()){setErr("กรุณากรอกชื่อ-สกุล");return;}
    if(!em){setErr("กรุณากรอกอีเมล");return;}
    if(domain&&!em.endsWith("@"+domain)){setErr(`อีเมลต้องเป็น @${domain} เท่านั้น`);return;}
    if(pw.length<MIN_PASSWORD){setErr(`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`);return;}
    if(!agreed){setErr("กรุณายอมรับเงื่อนไขการใช้งาน");return;}
    try {
      let user;
      try { ({ user } = await createUserWithEmailAndPassword(auth, em, pw)); }
      catch (error) {
        // สมัครค้างไว้ (มีบัญชีแต่ยังไม่มีข้อมูลผู้ใช้) → ลงทะเบียนต่อได้ถ้ารหัสถูก
        if(error.code!=="auth/email-already-in-use") throw error;
        ({ user } = await signInWithEmailAndPassword(auth, em, pw).catch(()=>{ throw error; }));
        if((await getDoc(accountRef(user.uid))).exists()){ await signOut(auth); throw error; }
      }
      // ดัชนีบัญชีและข้อมูลผู้ใช้ต้องสร้างพร้อมกัน
      const batch = writeBatch(db);
      batch.set(accountRef(user.uid), { schoolId: SCHOOL_ID });
      batch.set(profileRef(user), {
        email: em, displayName: displayName.trim(),
        role: "teacher", approved: false, createdAt: new Date().toISOString()
      });
      await batch.commit();
      await signOut(auth);
      setMsg("ลงทะเบียนสำเร็จ! กรุณารอผู้ดูแลระบบอนุมัติบัญชี");
      setIsRegister(false); setErr(""); setPw(""); setAgreed(false);
    } catch (error) { setErr(authErrorText(error)); }
  };

  const doForgot = async () => {
    const em=email.trim().toLowerCase();
    if(!em){setErr("กรุณากรอกอีเมลที่ใช้เข้าสู่ระบบ");return;}
    try {
      await setDoc(rrRef(rrIdOf(em)),{email:em,note:note.trim().slice(0,200),createdAt:new Date().toISOString()});
    } catch { setErr("ส่งคำขอไม่สำเร็จ กรุณาลองใหม่ หรือติดต่อผู้ดูแลระบบโดยตรง"); return; }
    setMode("login"); setNote(""); setErr("");
    setMsg("ส่งคำขอแล้ว — ผู้ดูแลระบบจะตั้งรหัสผ่านชั่วคราวและแจ้งให้ทราบ เมื่อเข้าสู่ระบบด้วยรหัสชั่วคราว ระบบจะให้ตั้งรหัสใหม่");
  };

  const curTerm = termOfDate(today(), settings.terms);
  const [nowText, setNowText] = useState(()=>new Date().toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"}));
  useEffect(()=>{ const t=setInterval(()=>setNowText(new Date().toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"})),30000); return ()=>clearInterval(t); },[]);
  const submit = isForgot?doForgot:isRegister?doRegister:doLogin;
  const onEnter = e => { if(e.key==="Enter") submit(); };

  return(
    <div className="login-bg">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Sriracha&display=swap');
        @keyframes loginFadeIn { from { opacity:0; transform:translateY(18px); } to { opacity:1; transform:none; } }
        .login-bg{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px;
          background-image:radial-gradient(circle at 15% 20%,rgba(14,165,233,.35),transparent 40%),radial-gradient(circle at 85% 80%,rgba(37,99,235,.35),transparent 45%),linear-gradient(135deg,#0F1A3D 0%,#1E3A8A 100%);}
        .lp-slogan{font-family:'Sriracha',var(--font-th);color:#FCD34D;text-align:center;line-height:1.2;font-size:clamp(1.6rem,6.2vw,2.2rem);transform:rotate(-4deg);text-shadow:0 2px 12px rgba(0,0,0,.35);margin:0 0 14px;}
        .lp-slogan small{display:block;font-size:.66em;color:#E0E7FF;transform:rotate(2deg);margin-top:2px;}
        .lp-card{width:100%;max-width:420px;background:#fff;border-radius:22px;padding:22px 26px 20px;box-shadow:0 24px 60px -18px rgba(2,6,23,.6);animation:loginFadeIn .45s ease-out;}
        .lp-chip{display:inline-flex;align-items:center;gap:5px;font-size:12px;border-radius:99px;padding:3px 11px;}
        .lp-field{position:relative;margin-bottom:12px;}
        .lp-field .lp-ic{position:absolute;left:13px;top:50%;transform:translateY(-50%);font-size:15px;opacity:.55;pointer-events:none;}
        .lp-input{width:100%;padding:11px 14px 11px 40px;border:1.5px solid #CBD5E1;border-radius:14px;font-size:14.5px;background:#fff;color:#1E293B;outline:none;transition:border-color .2s,box-shadow .2s;}
        .lp-input:focus{border-color:#2563EB;box-shadow:0 0 0 3px rgba(37,99,235,.18);}
        .lp-btn{width:100%;padding:12px;border:none;border-radius:14px;color:#fff;font-size:16px;font-weight:700;cursor:pointer;background:linear-gradient(135deg,#1E3A8A 0%,#2563EB 55%,#0EA5E9 100%);box-shadow:0 10px 22px -10px rgba(30,58,138,.7);transition:filter .15s;}
        .lp-btn:hover{filter:brightness(1.08);}
        .lp-link{background:none;border:none;color:#1D4ED8;text-decoration:underline;cursor:pointer;font-size:13px;padding:0;}
      `}</style>

      <div className="lp-slogan" aria-hidden="true">ร่วมนิเทศ ร่วมพัฒนา<small>ยกระดับการเรียนรู้สู่คุณภาพ</small></div>

      <div className="lp-card">
        <div style={{display:"flex",alignItems:"center",gap:12}}>
          <div style={{width:58,height:58,borderRadius:"50%",background:"linear-gradient(135deg,#E0F2FE,#DBEAFE)",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,overflow:"hidden",boxShadow:"0 0 0 4px #fff, 0 2px 8px rgba(15,26,61,.18)",fontSize:28}}>
            {settings.logo
              ? <img src={settings.logo} alt="" style={{width:"100%",height:"100%",objectFit:"contain",padding:3}} onError={e=>e.target.style.display="none"}/>
              : "🏫"}
          </div>
          <div style={{minWidth:0,lineHeight:1.3}}>
            <div style={{fontWeight:800,fontSize:17,color:"#172554"}}>ระบบนิเทศการสอน</div>
            <div style={{fontWeight:800,fontSize:17,color:"#2563EB"}}>{isForgot?"ลืมรหัสผ่าน":isRegister?"ลงทะเบียนบัญชีใหม่":"เข้าสู่ระบบ"}</div>
            <div style={{fontSize:12,color:"#64748B",marginTop:1}}>{settings.schoolName}</div>
          </div>
        </div>
        <div style={{display:"flex",flexWrap:"wrap",justifyContent:"center",gap:6,margin:"12px 0 14px"}}>
          {curTerm&&<span className="lp-chip" style={{background:"#E0F2FE",color:"#0369A1"}}>📆 ภาคเรียนที่ {curTerm.term}/{curTerm.year}</span>}
          <span className="lp-chip" style={{background:"#F1F5F9",color:"#475569"}}>🕘 {fmtDate(today())} · {nowText} น.</span>
        </div>

        {err&&<div style={{background:"#FEE2E2",color:"#991B1B",borderRadius:12,padding:"9px 13px",marginBottom:12,fontSize:13,fontWeight:600,animation:"shake .4s"}}>⚠️ {err}</div>}
        {msg&&<div style={{background:"#D1FAE5",color:"#065F46",borderRadius:12,padding:"9px 13px",marginBottom:12,fontSize:13,fontWeight:600}}>✅ {msg}</div>}

        {isForgot&&<div style={{fontSize:13,color:"#475569",background:"#F1F5F9",borderRadius:12,padding:"9px 13px",marginBottom:12,lineHeight:1.6}}>กรอกอีเมลที่ใช้เข้าสู่ระบบ แล้วกดส่งคำขอ ผู้ดูแลระบบจะตั้งรหัสผ่านชั่วคราวและแจ้งให้ทราบ</div>}
        {isRegister&&(
          <div className="lp-field">
            <span className="lp-ic">👤</span>
            <input className="lp-input" type="text" value={displayName} aria-label="ชื่อ-สกุล"
              onChange={e=>{setDisplayName(e.target.value);setErr("");}} onKeyDown={onEnter} placeholder="ชื่อ-สกุล เช่น นภา สวัสดี"/>
          </div>
        )}
        <div className="lp-field">
          <span className="lp-ic">✉️</span>
          <input className="lp-input" type="email" value={email} aria-label="อีเมลโรงเรียน" autoComplete="username"
            onChange={e=>{setEmail(e.target.value);setErr("");}} onKeyDown={onEnter} placeholder={domain?`อีเมล (ชื่อ@${domain})`:"อีเมล"}/>
        </div>
        {isForgot&&(
          <div className="lp-field">
            <span className="lp-ic">💬</span>
            <input className="lp-input" value={note} aria-label="หมายเหตุถึงผู้ดูแลระบบ" maxLength={200}
              onChange={e=>setNote(e.target.value)} onKeyDown={onEnter} placeholder="หมายเหตุ เช่น ช่องทางติดต่อกลับ (ไม่บังคับ)"/>
          </div>
        )}
        {!isForgot&&<div className="lp-field">
          <span className="lp-ic">🔒</span>
          <input className="lp-input" type={show?"text":"password"} value={pw} aria-label="รหัสผ่าน" autoComplete={isRegister?"new-password":"current-password"}
            onChange={e=>{setPw(e.target.value);setErr("");}} onKeyDown={onEnter} placeholder="รหัสผ่าน" style={{paddingRight:44}}/>
          <button type="button" onClick={()=>setShow(!show)} aria-label={show?"ซ่อนรหัสผ่าน":"แสดงรหัสผ่าน"}
            style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:16,opacity:.55,padding:0,lineHeight:1}}>{show?"🙈":"👁️"}</button>
        </div>}
        {isRegister&&(
          <label style={{display:"flex",alignItems:"center",gap:8,marginBottom:14,fontSize:13,color:"#475569",cursor:"pointer"}}>
            <input type="checkbox" checked={agreed} onChange={e=>setAgreed(e.target.checked)} style={{width:16,height:16,accentColor:"#2563EB"}}/>
            ฉันยอมรับ <span style={{color:"#1D4ED8",fontWeight:600}}>เงื่อนไขการใช้งาน</span>
          </label>
        )}

        <button className="lp-btn" onClick={submit} style={{marginTop:isRegister?0:4}}>{isForgot?"📨 ส่งคำขอรีเซ็ตรหัสผ่าน":isRegister?"📝 ลงทะเบียน":"➜ เข้าสู่ระบบ"}</button>

        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:14,flexWrap:"wrap"}}>
          {mode==="login"
            ? <span style={{display:"flex",gap:14,flexWrap:"wrap"}}>
                <button className="lp-link" onClick={()=>{setMode("forgot");setErr("");setMsg("");}}>ลืมรหัสผ่าน?</button>
                <button className="lp-link" onClick={()=>{setMode("register");setErr("");setMsg("");}}>ลงทะเบียน</button>
              </span>
            : <button className="lp-link" onClick={()=>{setMode("login");setErr("");setMsg("");}}>← กลับไปหน้าเข้าสู่ระบบ</button>}
          {domain&&<span style={{fontSize:11.5,color:"#94A3B8"}}>สำหรับบุคลากร @{domain}</span>}
        </div>
      </div>

      <div style={{marginTop:18,fontSize:12,color:"rgba(224,231,255,.65)",textAlign:"center",lineHeight:1.6}}>กลุ่มบริหารวิชาการ · {settings.schoolName}</div>
    </div>
  );
}



// ═══════════════════════════════════════════════
//  ตารางสอน — เมนูนี้ไม่มีหน้าในระบบ แต่เปิดระบบตารางสอน (Google Apps Script) ในแท็บใหม่
// ═══════════════════════════════════════════════

// ═══════════════════════════════════════════════
//  HOME — หน้าต้อนรับหลังเข้าสู่ระบบ
// ═══════════════════════════════════════════════
const NAV_DESC = {
  booking:"จองวันและคาบเพื่อรับการนิเทศ",
  dashboard:"ภาพรวมและสถิติการนิเทศ",
  summary:"ดูผล พิมพ์รายงาน ส่งออก Excel",
  evaluate:"กรอกแบบประเมินที่ได้รับมอบหมาย",
  schedule:"ตารางนิเทศตลอดภาคเรียน",
  timetable:"เปิดระบบตารางสอน (แท็บใหม่) ↗",
  users:"อนุมัติและจัดการบัญชีผู้ใช้",
  settings:"โรงเรียน ภาคเรียน แบบประเมิน",
  profile:"ข้อมูลส่วนตัวและรหัสผ่าน",
};
const NAV_TINT = {
  booking:["#DBEAFE","#1D4ED8"], dashboard:["#E0E7FF","#4338CA"], summary:["#DCFCE7","#15803D"],
  evaluate:["#FEF3C7","#B45309"], schedule:["#E0F2FE","#0369A1"], timetable:["#CCFBF1","#0F766E"], users:["#FCE7F3","#BE185D"],
  settings:["#F1F5F9","#334155"], profile:["#EDE9FE","#6D28D9"],
};
const greetingOf = h => h<11?"สวัสดีตอนเช้า":h<13?"สวัสดีตอนกลางวัน":h<16?"สวัสดีตอนบ่าย":h<19?"สวัสดีตอนเย็น":"สวัสดีตอนค่ำ";

function HomePage({currentUser,bookings,settings,term,navItems,pendingCount,extPendingCount=0,resetCount,clock,onGo}){
  const me = currentUser.id;
  const isStaff = hasRole(currentUser,"sysadmin")||hasRole(currentUser,"admin");
  const isTeacher = hasRole(currentUser,"teacher");
  const td = today();
  const involves = b => b.teacherId===me||evalIds(b).includes(me);
  const mine = bookings.filter(b=>b.teacherId===me);
  const weekEnd = (()=>{ const d=new Date(`${td}T00:00:00`); d.setDate(d.getDate()+7); return d.toISOString().slice(0,10); })();
  const upcoming = bookings.filter(b=>b.date>=td&&(isStaff||involves(b)))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)).slice(0,5);
  const nextMine = mine.filter(b=>b.date>=td).sort((a,b)=>a.date.localeCompare(b.date))[0];
  const done = bookings.filter(isFullyEval).length;

  const stats = isStaff ? [
    {icon:"📋",label:"การนิเทศภาคเรียนนี้",value:bookings.length,tint:["#EEF2FF","#1E3A8A"]},
    {icon:"✅",label:"ประเมินครบแล้ว",value:done,tint:["#DCFCE7","#166534"]},
    {icon:"⏳",label:"ยังประเมินไม่ครบ",value:bookings.length-done,tint:["#FEF3C7","#92400E"]},
    {icon:"📅",label:"7 วันข้างหน้า",value:bookings.filter(b=>b.date>=td&&b.date<weekEnd).length,tint:["#E0F2FE","#0369A1"]},
  ] : [
    {icon:"📋",label:"การนิเทศของฉัน",value:mine.length,tint:["#EEF2FF","#1E3A8A"]},
    {icon:"✅",label:"ประเมินครบแล้ว",value:mine.filter(isFullyEval).length,tint:["#DCFCE7","#166534"]},
    {icon:"📝",label:"รอฉันประเมิน",value:pendingCount,tint:["#FEF3C7","#92400E"]},
    {icon:"📅",label:"นัดถัดไป",value:nextMine?fmtDate(nextMine.date):"—",small:true,tint:["#E0F2FE","#0369A1"]},
  ];

  const alerts = [];
  if(pendingCount>0) alerts.push({icon:"📝",text:`มีแบบประเมินรอคุณกรอก ${pendingCount} รายการ`,cta:"ไปประเมิน",go:"evaluate",tone:"warn"});
  if(extPendingCount>0) alerts.push({icon:"🎓",text:`มีคะแนนผู้ทรงคุณวุฒิรอกรอกแทน ${extPendingCount} รายการ`,cta:"กรอกแทน",go:"evaluate",tone:"info"});
  if(resetCount>0) alerts.push({icon:"🔑",text:`มีคำขอรีเซ็ตรหัสผ่าน ${resetCount} รายการ`,cta:"จัดการ",go:"users",tone:"danger"});
  if(isTeacher&&mine.length===0&&navItems.some(n=>n[0]==="booking")) alerts.push({icon:"📅",text:"คุณยังไม่ได้จองเวลารับการนิเทศในภาคเรียนนี้",cta:"จองเวลา",go:"booking",tone:"info"});

  const tiles = navItems.filter(n=>n[0]!=="home");
  const first = (currentUser.displayName||"").replace(NAME_PREFIX,"").trim() || currentUser.displayName;

  return (
    <div className="home">
      <section className="home-hero">
        <div className="home-hero-glow"/>
        <div className="home-hero-row">
          <div className="home-logo">
            {settings.logo?<img src={settings.logo} alt="" onError={e=>{e.target.style.display="none";}}/>:"🏫"}
          </div>
          <div style={{minWidth:0,flex:"1 1 240px"}}>
            <div className="home-greet">{greetingOf(new Date().getHours())} 👋</div>
            <h1 className="home-name">{first}</h1>
            <div className="home-chips">
              <span className="home-chip">👤 {getRoleLabel(currentUser)}</span>
              {currentUser.subjectGroup&&<span className="home-chip">📚 {groupLabel(currentUser)}</span>}
              <span className="home-chip">🕘 {fmtDate(td)} · {clock}</span>
              {term&&<span className="home-chip home-chip-term">📆 {termLabel(term)}</span>}
            </div>
          </div>
          <div className="home-slogan" aria-hidden="true">ร่วมนิเทศ ร่วมพัฒนา<small>ยกระดับการเรียนรู้สู่คุณภาพ</small></div>
        </div>
      </section>

      {alerts.length>0&&(
        <div className="home-alerts">
          {alerts.map(a=>(
            <button key={a.go+a.text} className={`home-alert home-alert-${a.tone}`} onClick={()=>onGo(a.go)}>
              <span className="home-alert-ic">{a.icon}</span>
              <span className="home-alert-tx">{a.text}</span>
              <span className="home-alert-cta">{a.cta} →</span>
            </button>
          ))}
        </div>
      )}

      <div className="home-stats">
        {stats.map(s=>(
          <div key={s.label} className="home-stat" style={{background:s.tint[0],color:s.tint[1]}}>
            <span className="home-stat-ic">{s.icon}</span>
            <div style={{minWidth:0}}>
              <div className="home-stat-v" style={s.small?{fontSize:17}:undefined}>{s.value}</div>
              <div className="home-stat-l">{s.label}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="home-cols">
        <div className="card">
          <div className="home-sec-h">
            <h3>🗓️ กำหนดการนิเทศที่จะถึง</h3>
            {navItems.some(n=>n[0]==="schedule")&&<button className="lp-link home-more" onClick={()=>onGo("schedule")}>ดูทั้งหมด</button>}
          </div>
          {upcoming.length===0
            ? <div className="home-empty">ยังไม่มีกำหนดการนิเทศที่จะถึง{isTeacher&&!isStaff?" ที่เกี่ยวกับคุณ":""}</div>
            : <div className="home-up">
                {upcoming.map(b=>{
                  const [,m,d]=b.date.split("-"); const t=splitTime(b.time); const c=splitClassRoom(b.classRoom);
                  const role = b.teacherId===me?"คุณรับการนิเทศ":involves(b)?"คุณเป็นกรรมการ":null;
                  return (
                    <div key={b.id} className={`home-up-row${b.date===td?" is-today":""}`}>
                      <div className="home-date"><b>{+d}</b><span>{TH_MONTHS_S[+m-1]}</span></div>
                      <div style={{minWidth:0,flex:1}}>
                        <div className="home-up-name">{b.teacherName}</div>
                        <div className="home-up-sub">{[b.subject,c.cls&&`${c.cls}${c.room?` ห้อง ${c.room}`:""}`].filter(Boolean).join(" · ")}</div>
                        <div className="home-up-sub">{b.date===td?"วันนี้ · ":""}{t.period}{t.range?` (${t.range})`:""}</div>
                        {committeeOf(b).length>0&&<div className="home-up-sub" style={{marginTop:2,whiteSpace:"normal"}}>👥 กรรมการ: {committeeOf(b).map((e,i)=>(
                          <span key={e.id}>{i>0&&", "}<span style={e.id===me?{fontWeight:700,color:"var(--P)"}:undefined}>{e.name||"—"}</span>{e.submitted&&<span title="ประเมินแล้ว" style={{color:"#16A34A"}}> ✓</span>}</span>
                        ))}</div>}
                      </div>
                      {role&&<span className={`home-tag${b.teacherId===me?" self":""}`}>{role}</span>}
                    </div>
                  );
                })}
              </div>}
        </div>
        <div className="card">
          <div className="home-sec-h"><h3>⚡ เมนูลัด</h3></div>
          <div className="home-tiles">
            {tiles.map(([id,icon,lb])=>{
              const [bg,fg]=NAV_TINT[id]||["#F1F5F9","#334155"];
              const badge = id==="evaluate"?pendingCount+extPendingCount:id==="users"?resetCount:0;
              return (
                <button key={id} className="home-tile" onClick={()=>onGo(id)}>
                  <span className="home-tile-ic" style={{background:bg,color:fg}}>{icon}{badge>0&&<span className="home-tile-badge">{badge}</span>}</span>
                  <span style={{minWidth:0}}>
                    <span className="home-tile-lb">{lb}</span>
                    <span className="home-tile-ds">{NAV_DESC[id]||""}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="home-foot">กลุ่มบริหารวิชาการ · {settings.schoolName}</div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  DASHBOARD
// ═══════════════════════════════════════════════
function DashboardPage({bookings,users,structure,settings,term,termPicker}){
  const [filterGroup, setFilterGroup] = useState("");
  const teachers = users.filter(u=>u.role==="teacher"&&u.approved);
  const filteredTeachers = filterGroup ? teachers.filter(t=>t.subjectGroup===filterGroup) : teachers;
  const filteredBookings = filterGroup
    ? bookings.filter(b=>{ const t=teachers.find(u=>u.id===b.teacherId); return t&&t.subjectGroup===filterGroup; })
    : bookings;
  const total = filteredBookings.length;
  const done = filteredBookings.filter(isFullyEval).length;
  const pending = total - done;
  const thisMonth = new Date().toISOString().slice(0,7);
  const thisMonthBks = filteredBookings.filter(b=>b.date.startsWith(thisMonth));
  const doneScores = filteredBookings.filter(isFullyEval).map(b=>calcAvgScore(b,structure)).filter(Boolean);
  const overallAvgPct = doneScores.length>0 ? Math.round(doneScores.reduce((a,r)=>a+r.avgPct,0)/doneScores.length) : null;
  // ── ผลการประเมินรายข้อ + สรุปรายด้าน (เฉลี่ยต่อการนิเทศ 1 ครั้ง แล้วเฉลี่ยข้ามทุกครั้ง) ──
  const doneBks = filteredBookings.filter(isFullyEval);
  const itemAvgOfBooking = (b,itemId) => {
    const evs = Object.values(b.evals||{}).filter(ev=>ev?.submitted);
    return evs.length ? evs.reduce((a,ev)=>a+(ev.scores?.[itemId]||0),0)/evs.length : null;
  };
  const meanSd = vals => {
    if(!vals.length) return {mean:null,sd:null};
    const mean = vals.reduce((a,v)=>a+v,0)/vals.length;
    const sd = vals.length>1 ? Math.sqrt(vals.reduce((a,v)=>a+(v-mean)**2,0)/(vals.length-1)) : 0;
    return {mean,sd};
  };
  const dimAvg = structure.map(d=>{
    const items = d.items.map(i=>{
      const vals = doneBks.map(b=>itemAvgOfBooking(b,i.id)).filter(v=>v!==null);
      const {mean,sd} = meanSd(vals);
      return {id:i.id,name:i.name,max:i.maxScore,mean,sd,pct:mean!==null&&i.maxScore>0?Math.round(mean/i.maxScore*100):null};
    });
    const dMax = d.items.reduce((a,i)=>a+i.maxScore,0);
    // ค่าเฉลี่ยรายด้าน = ค่าเฉลี่ยต่อข้อของด้านนั้น (คะแนนรวมด้าน ÷ จำนวนข้อ) ในแต่ละครั้ง
    const dVals = doneBks.map(b=>{
      const iv = d.items.map(i=>itemAvgOfBooking(b,i.id));
      return iv.some(v=>v===null)||!d.items.length ? null : iv.reduce((a,v)=>a+v,0)/d.items.length;
    }).filter(v=>v!==null);
    const {mean,sd} = meanSd(dVals);
    const avgMax = d.items.length ? dMax/d.items.length : 0;
    return {id:d.id,name:d.name,items,mean,sd,avgMax,pct:mean!==null&&avgMax>0?Math.round(mean/avgMax*100):null};
  });
  const gradeCount = {ดีเยี่ยม:0,ดีมาก:0,ดี:0,พอใช้:0,ปรับปรุง:0};
  doneScores.forEach(s=>{ gradeCount[gradeOf(s.avgPct).label]++; });
  const teacherStats = filteredTeachers.map(t=>{
    const tBks = filteredBookings.filter(b=>b.teacherId===t.id&&isFullyEval(b));
    const scores = tBks.map(b=>calcAvgScore(b,structure)).filter(Boolean);
    if(!scores.length) return {name:t.displayName,subjectGroup:t.subjectGroup||"",count:0,avg:null};
    return {name:t.displayName,subjectGroup:t.subjectGroup||"",count:scores.length,avg:Math.round(scores.reduce((a,s)=>a+s.avgPctExact,0)/scores.length*100)/100};
  }).filter(t=>t.count>0).sort((a,b)=>b.avg-a.avg).reduce((acc,t,i)=>{acc.push({...t,rank:i>0&&acc[i-1].avg===t.avg?acc[i-1].rank:i+1});return acc;},[]);
  const months = [];
  const monthKeys = [];
  if(term){
    const [sy,sm]=term.start.split("-").map(Number), [ey,em]=term.end.split("-").map(Number);
    for(let y=sy,m=sm; (y<ey||(y===ey&&m<=em)) && monthKeys.length<12; m===12?(y++,m=1):m++) monthKeys.push([y,m-1]);
  } else {
    for(let i=5;i>=0;i--){ const d=new Date(); d.setDate(1); d.setMonth(d.getMonth()-i); monthKeys.push([d.getFullYear(),d.getMonth()]); }
  }
  monthKeys.forEach(([y,m])=>{
    const key=`${y}-${String(m+1).padStart(2,"0")}`;
    const mBks=filteredBookings.filter(b=>b.date.startsWith(key));
    months.push({label:TH_MONTHS_S[m],count:mBks.length,done:mBks.filter(isFullyEval).length});
  });

  const maxCount = Math.max(...months.map(m=>m.count),1);

  const usedGroups = [...new Set(teachers.map(t=>t.subjectGroup).filter(Boolean))].sort((a,b)=>SUBJECT_GROUPS.indexOf(a)-SUBJECT_GROUPS.indexOf(b));

  return(
    <div>
      <PageHeader icon="📊" title="Dashboard ภาพรวมการนิเทศ" subtitle={`${settings.schoolName} - ${term?termLabel(term):"ทุกภาคเรียน"}`} right={termPicker}/>
      {usedGroups.length>0&&(
        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:16,flexWrap:"wrap"}}>
          <span style={{fontSize:13,fontWeight:700,color:"var(--TS)"}}>📚 กลุ่มสาระ:</span>
          <button onClick={()=>setFilterGroup("")} style={{padding:"5px 14px",borderRadius:20,border:`1.5px solid ${!filterGroup?"var(--P)":"var(--BD)"}`,background:!filterGroup?"var(--P)":"var(--W)",color:!filterGroup?"#fff":"var(--T)",fontSize:12,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)"}}>ทั้งหมด</button>
          {usedGroups.map(g=>(
            <button key={g} onClick={()=>setFilterGroup(g===filterGroup?"":g)} style={{padding:"5px 14px",borderRadius:20,border:`1.5px solid ${filterGroup===g?"var(--P)":"var(--BD)"}`,background:filterGroup===g?"var(--P)":"var(--W)",color:filterGroup===g?"#fff":"var(--T)",fontSize:12,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)"}}>{g}</button>
          ))}
        </div>
      )}
      <div className="g4" style={{marginBottom:20}}>
        {[
          {label:"การนิเทศทั้งหมด",value:total,icon:"📋",grad:"linear-gradient(135deg,#EEF2FF,#DBEAFE)",tc:"var(--P)",bc:"rgba(30,58,138,.15)"},
          {label:"ประเมินครบแล้ว",value:done,icon:"✅",grad:"linear-gradient(135deg,#D1FAE5,#A7F3D0)",tc:"#065F46",bc:"rgba(5,150,105,.15)"},
          {label:"รอการประเมิน",value:pending,icon:"⏳",grad:"linear-gradient(135deg,#FEF3C7,#FDE68A)",tc:"#92400E",bc:"rgba(217,119,6,.15)"},
          {label:"เดือนนี้",value:thisMonthBks.length,icon:"📅",grad:"linear-gradient(135deg,#F0FDF4,#DCFCE7)",tc:"#166634",bc:"rgba(22,163,74,.15)"},
        ].map(s=>(
          <div key={s.label} className="stat-card" style={{background:s.grad,border:`1px solid ${s.bc}`}}>
            <div style={{width:44,height:44,borderRadius:12,background:"rgba(255,255,255,.6)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,marginBottom:12}}>{s.icon}</div>
            <div style={{fontSize:"clamp(22px,4vw,30px)",fontWeight:900,color:s.tc,lineHeight:1}}>{s.value}</div>
            <div style={{fontSize:12,color:s.tc,opacity:.85,fontWeight:700,marginTop:6}}>{s.label}</div>
          </div>
        ))}
      </div>
      <div className="g2" style={{marginBottom:20,alignItems:"start"}}>
        <div className="card">
          <h3 style={{fontWeight:700,fontSize:15,marginBottom:4,color:"var(--P)"}}>📈 แนวโน้มการนิเทศ 6 เดือนล่าสุด</h3>
          <div style={{display:"flex",gap:14,marginBottom:14}}>
            <span style={{display:"flex",alignItems:"center",gap:5,fontSize:11.5,color:"var(--TS)"}}><span style={{width:9,height:9,borderRadius:3,background:"#DBEAFE",display:"inline-block"}}/>ทั้งหมด</span>
            <span style={{display:"flex",alignItems:"center",gap:5,fontSize:11.5,color:"var(--TS)"}}><span style={{width:9,height:9,borderRadius:3,background:"var(--P)",display:"inline-block"}}/>ประเมินครบ</span>
          </div>
          <div style={{display:"flex",alignItems:"flex-end",gap:"clamp(6px,2vw,10px)",height:"clamp(90px,16vw,120px)",borderBottom:"1.5px solid #F1F5F9",paddingBottom:2}}>
            {months.map((m,i)=>(
              <div key={i} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:4,height:"100%",justifyContent:"flex-end"}} title={`${m.label}: ${m.count} รายการ (ครบ ${m.done})`}>
                <div style={{fontSize:10,fontWeight:700,color:"var(--P)"}}>{m.count||""}</div>
                <div style={{width:"100%",position:"relative",flex:1,display:"flex",alignItems:"flex-end"}}>
                  <div style={{position:"absolute",bottom:0,width:"100%",background:"#DBEAFE",borderRadius:"6px 6px 0 0",height:`${(m.count/maxCount)*100}%`,transition:"height .5s ease"}}/>
                  <div style={{position:"absolute",bottom:0,width:"100%",background:"linear-gradient(180deg,var(--P),var(--PD))",borderRadius:"6px 6px 0 0",height:`${(m.done/maxCount)*100}%`,transition:"height .5s ease"}}/>
                </div>
              </div>
            ))}
          </div>
          <div style={{display:"flex",gap:"clamp(6px,2vw,10px)",marginTop:6}}>
            {months.map((m,i)=><div key={i} style={{flex:1,textAlign:"center",fontSize:10.5,color:"var(--TS)"}}>{m.label}</div>)}
          </div>
        </div>
        <div className="card">
          <h3 style={{fontWeight:700,fontSize:15,marginBottom:16,color:"var(--P)"}}>🏅 การกระจายระดับคุณภาพ</h3>
          <div style={{display:"flex",alignItems:"center",gap:20,flexWrap:"wrap",justifyContent:"center"}}>
            <DonutChart size={132} thickness={18}
              segments={[
                {value:gradeCount.ดีเยี่ยม,color:"#16A34A"},
                {value:gradeCount.ดีมาก,color:"#4ADE80"},
                {value:gradeCount.ดี,color:"#F59E0B"},
                {value:gradeCount.พอใช่,color:"#DC2626"},
                {value:gradeCount.ควรปรับปรุง,color:"#DC2626"},
              ]}
              centerLabel={overallAvgPct!==null?`${overallAvgPct}%`:"—"}
              centerSub={overallAvgPct!==null?"เฉลี่ยรวม":"ยังไม่มีข้อมูล"}/>
            <div style={{display:"flex",flexDirection:"column",gap:9,flex:1,minWidth:150}}>
              {[
                {k:"ดีเยี่ยม",c:"#16A34A"},
                {k:"ดีมาก",c:"#4ADE80"},
                {k:"ดี",c:"#F59E0B"},
                {k:"พอใช้",c:"#DC2626"},
                {k:"ควรปรับปรุง",c:"#DC2626"},
              ].map(g=>(
                <div key={g.k} style={{display:"flex",alignItems:"center",gap:8}}>
                  <span style={{width:10,height:10,borderRadius:3,background:g.c,flexShrink:0}}/>
                  <span style={{flex:1,fontSize:12.5,fontWeight:600,color:"var(--T)"}}>{g.k}</span>
                  <span style={{fontSize:13,fontWeight:800,color:g.c}}>{gradeCount[g.k]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {teacherStats.length>0&&(
        <div className="card" style={{marginBottom:20}}>
          <h3 style={{fontWeight:700,fontSize:15,marginBottom:14,color:"var(--P)"}}>🏆 ผลการนิเทศครูรายบุคคล</h3>
          <div style={{display:"flex",flexDirection:"column",gap:10}}>
            {Object.values(teacherStats.reduce((m,t)=>{(m[t.rank]=m[t.rank]||[]).push(t);return m;},{})).map((grp,gi)=>{
              const rank=grp[0].rank;
              const g=gradeOf(Math.round(grp[0].avg));
              const medal=rank===1?"🥇":rank===2?"🥈":rank===3?"🥉":null;
              return(
                <div key={gi} style={{padding:"10px 14px",background:rank===1?"#FFFBEB":"#F9FAFB",borderRadius:10,border:`1px solid ${rank===1?"#FDE68A":"var(--BD)"}`}}>
                  <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",paddingBottom:8,marginBottom:8,borderBottom:"1px solid var(--BD)"}}>
                    <div style={{fontWeight:800,fontSize:15}}>{medal?`${medal} `:""}อันดับ {rank}{grp.length>1?` (${grp.length} คน)`:""}</div>
                    <div style={{marginLeft:"auto",textAlign:"right",display:"flex",alignItems:"center",gap:8}}>
                      <span style={{fontWeight:800,fontSize:18,color:g.color}}>{grp[0].avg.toFixed(2)}%</span>
                      <span style={{padding:"2px 8px",borderRadius:20,fontSize:11,fontWeight:700,background:g.bg,color:g.color}}>{g.label}</span>
                    </div>
                  </div>
                  <div style={{display:"flex",flexDirection:"column",gap:8}}>
                    {grp.map((t,i)=>(
                      <div key={i} style={{display:"flex",alignItems:"center",gap:12}}>
                        <UAvatar name={t.name} role="teacher" size={36}/>
                        <div style={{flex:1,minWidth:120}}>
                          <div style={{fontWeight:700,fontSize:14}}>{t.name}</div>
                          <div style={{fontSize:12,color:"var(--TS)"}}>
                            {t.subjectGroup&&<span style={{marginRight:6,background:"#e0f2fe",color:"#0369a1",borderRadius:10,padding:"1px 7px",fontWeight:600}}>📚 {t.subjectGroup}</span>}
                            นิเทศแล้ว {t.count} ครั้ง
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="card" style={{padding:0,overflow:"hidden",marginBottom:20}}>
        <div style={{padding:"16px 18px 10px"}}>
          <h3 style={{fontWeight:700,fontSize:15,color:"var(--P)"}}>🎯 ผลการประเมินรายข้อและรายด้าน</h3>
          <div style={{fontSize:12,color:"var(--TS)",marginTop:4}}>
            {doneBks.length>0?`จากการนิเทศที่ประเมินครบแล้ว ${doneBks.length} ครั้ง · x̄ = ค่าเฉลี่ย, S.D. = ส่วนเบี่ยงเบนมาตรฐาน`:"ยังไม่มีการนิเทศที่ประเมินครบ"}
          </div>
        </div>
        <div className="scroll-fade" style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:560}}>
            <thead><tr style={{background:"#F8FAFF"}}>
              {[["รายการประเมิน","left"],["x̄","center",64],["S.D.","center",60],["ร้อยละ","left",150],["ระดับ","center",90]].map(([h,al,w])=>(
                <th key={h} style={{padding:"9px 12px",textAlign:al,fontWeight:700,color:"var(--TS)",borderBottom:"1px solid var(--BD)",fontSize:12,width:w,whiteSpace:"nowrap"}}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {dimAvg.map((d,di)=>{
                const bar = pct => pct===null ? <span style={{color:"#D1D5DB"}}>—</span> : (
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    <div className="progress-bar" style={{height:7,flex:1,minWidth:60}}>
                      <div className="progress-fill" style={{width:`${pct}%`,background:pct>=80?"linear-gradient(90deg,#16A34A,#22C55E)":pct>=70?"linear-gradient(90deg,#22C55E,#4ADE80)":pct>=60?"linear-gradient(90deg,#F59E0B,#FBBF24)":"linear-gradient(90deg,#DC2626,#EF4444)"}}/>
                    </div>
                    <span style={{fontWeight:800,color:gradeOf(pct).color,minWidth:36,textAlign:"right"}}>{pct}%</span>
                  </div>
                );
                const badge = pct => pct===null ? <span style={{color:"#D1D5DB"}}>—</span> : (
                  <span style={{padding:"2px 8px",borderRadius:20,fontSize:11,fontWeight:700,background:gradeOf(pct).bg,color:gradeOf(pct).color,whiteSpace:"nowrap"}}>{gradeOf(pct).label}</span>
                );
                const num = v => v===null ? "—" : v.toFixed(2);
                const cell = {padding:"8px 12px",borderBottom:"1px solid var(--BD)"};
                return [
                  <tr key={d.id} style={{background:"#EEF2FF"}}>
                    <td style={{...cell,fontWeight:800,color:"var(--P)"}}>ด้านที่ {di+1} {d.name}</td>
                    <td style={{...cell,textAlign:"center",fontWeight:800,color:"var(--P)"}}>{num(d.mean)}</td>
                    <td style={{...cell,textAlign:"center",fontWeight:700,color:"var(--TS)"}}>{num(d.sd)}</td>
                    <td style={cell}>{bar(d.pct)}</td>
                    <td style={{...cell,textAlign:"center"}}>{badge(d.pct)}</td>
                  </tr>,
                  ...d.items.map((it,ii)=>(
                    <tr key={it.id} className="tbl-row" style={{background:"var(--W)"}}>
                      <td style={{...cell,textAlign:"left"}}>
                        <span style={{color:"var(--TS)",marginRight:6}}>{di+1}.{ii+1}</span>{it.name}
                        <span style={{fontSize:11,color:"var(--TS)",marginLeft:6}}>(เต็ม {it.max})</span>
                      </td>
                      <td style={{...cell,textAlign:"center",fontWeight:700}}>{num(it.mean)}</td>
                      <td style={{...cell,textAlign:"center",color:"var(--TS)"}}>{num(it.sd)}</td>
                      <td style={cell}>{bar(it.pct)}</td>
                      <td style={{...cell,textAlign:"center"}}>{badge(it.pct)}</td>
                    </tr>
                  )),
                ];
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────
// เนื่องจากโค้ดยาวมาก ส่วนต่าง ๆ เหลือเหมือนกับต้นฉบับ
// คือ: EvaluateTab, ScheduleSummary, BookingPage, SummaryPage, 
//      SettingsPage, ProfileTab, UAvatar, UserModal, USection, UsersTab, App
// 
// ✅ เปลี่ยนแปลงเพียงอย่างเดียว: ฟังก์ชัน calcAvgScore (บรรทัด 164-171)
//
// ─────────────────────────────────────────────────────

// [ส่วนที่เหลือทั้งหมด: EvaluateTab, ScheduleSummary, BookingPage, SummaryPage, SettingsPage, ProfileTab, UAvatar, UserModal, USection, UsersTab, App]
// ให้ใช้โค้ดต้นฉบับ เพราะเปลี่ยนแต่ฟังก์ชัน calcAvgScore เท่านั้น

function EvaluateTab({currentUser,bookings,allBookings=bookings,structure,terms=[],term,termPicker,onTermChange,onSaveEval}){
  const [selected, setSelected] = useState(null);
  const [scores, setScores] = useState({});
  const [strengthComments, setStrengthComments] = useState("");
  const [improveComments, setImproveComments] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [viewAs, setViewAs] = useState(currentUser.id); // กรรมการที่กำลังดูผล (ผู้ดูแลระบบดูผลของกรรมการคนอื่นได้ แต่กรอกแทนไม่ได้)

  // รายการที่ผู้ใช้เป็นกรรมการเอง — ผู้ดูแลระบบไม่ต้องประเมิน (ยกเว้นถูกตั้งเป็นกรรมการ) แต่ดูผลได้ทุกรายการ
  const isSys = hasRole(currentUser,"sysadmin");
  const mine = bks => bks.filter(b=>evalIds(b).includes(currentUser.id));
  const myQueue = mine(bookings);
  const overview = isSys ? bookings.filter(b=>!myQueue.includes(b)).sort((a,b)=>b.date.localeCompare(a.date)||b.time.localeCompare(a.time)) : [];

  // ผู้ดูแลระบบกรอกคะแนนแทนผู้ทรงคุณวุฒิ
  const proxyQueue = isSys ? bookings.flatMap(b=>extPendingOf(b).map(id=>({b,id}))).sort((x,y)=>x.b.date.localeCompare(y.b.date)||x.b.time.localeCompare(y.b.time)) : [];
  const pending = [...myQueue].filter(b=>!b.evals?.[currentUser.id]?.submitted);
  const done    = [...myQueue].filter(b=> b.evals?.[currentUser.id]?.submitted).sort((a,b)=>b.date.localeCompare(a.date)||b.time.localeCompare(a.time));
  // รายการค้างประเมินในภาคเรียนอื่น (แจ้งเตือนไว้ไม่ให้ตกหล่น)
  const otherPending = term ? mine(allBookings).filter(b=>!inTerm(b,term)&&!b.evals?.[currentUser.id]?.submitted) : [];
  const otherPendingTerms = [...new Set(otherPending.map(b=>termOfDate(b.date,terms)?.id).filter(Boolean))].map(id=>terms.find(t=>t.id===id));
  const termTag = b => { if(term) return null; const t=termOfDate(b.date,terms); return t?`ภาคเรียนที่ ${t.term}/${t.year}`:"ไม่อยู่ในภาคเรียนใด"; };

  const openEval = (b, evaluatorId=currentUser.id) => {
    setViewAs(evaluatorId);
    const existingEval = b.evals?.[evaluatorId];
    if(existingEval?.submitted){
      setScores(existingEval.scores||{});
      setStrengthComments(existingEval.strengthComments||"");
      setImproveComments(existingEval.improveComments||"");
    } else {
      const init={};
      structure.forEach(d=>d.items.forEach(i=>{ init[i.id]=0; }));
      setScores(init);
      setStrengthComments("");
      setImproveComments("");
    }
    setSelected(b);
    setMsg(null);
  };

  const setScore = (itemId, val) => setScores(prev=>({...prev,[itemId]:val}));

  const calcTotal = () => {
    let t=0,max=0;
    structure.forEach(d=>d.items.forEach(i=>{ t+=scores[i.id]||0; max+=i.maxScore; }));
    return {total:t,max,pct:max>0?Math.round(t/max*100):0};
  };

  const submitEval = async () => {
    if(selected&&selected.date>today()){setMsg({t:"e",s:"ยังไม่ถึงวันนิเทศ ไม่สามารถกรอกแบบประเมินได้"});return;}
    const total = calcTotal();
    if(total.total===0){setMsg({t:"e",s:"กรุณากรอกคะแนนอย่างน้อย 1 รายการ"});return;}
    const proxy = isSys && isExtId(viewAs);
    const evaluatorId = proxy ? viewAs : currentUser.id;
    const evaluatorName = proxy ? (evalStatusList(selected).find(e=>e.id===viewAs)?.name||"ผู้ทรงคุณวุฒิ") : currentUser.displayName;
    setSaving(true);
    try {
      await onSaveEval(selected.id, evaluatorId, {
        scores,strengthComments,improveComments,submitted:true,
        evaluatorName,
        submittedAt:new Date().toISOString(),
        ...(proxy?{enteredBy:currentUser.displayName,enteredById:currentUser.id}:{})
      });
      setMsg({t:"s",s:"✅ บันทึกการประเมินเรียบร้อยแล้ว"});
      setSelected(null);
    } catch(e){setMsg({t:"e",s:"เกิดข้อผิดพลาด"});}
    setSaving(false);
  };

   if(selected){
    const proxy = isSys && isExtId(viewAs);          // กรอกแทนผู้ทรงคุณวุฒิ (แก้ไขได้แม้ส่งแล้ว)
    const viewingOther = viewAs!==currentUser.id && !proxy;
    const already = selected.evals?.[viewAs]?.submitted;
    const notYetDue = !viewingOther && !already && selected.date>today();
    const locked = viewingOther||(already&&!proxy)||notYetDue;
    const viewName = evalStatusList(selected).find(e=>e.id===viewAs)?.name||selected.evals?.[viewAs]?.evaluatorName||"";
    const tot = calcTotal();
    const g = gradeOf(tot.pct);
    return(
      <div>
        <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:20}}>
          <button onClick={()=>setSelected(null)} className="btn bo" style={{padding:"8px 14px"}}>← กลับ</button>
          <div>
            <h2 style={{fontWeight:800,fontSize:18,color:"var(--P)"}}>{proxy?`🎓 กรอกแทน ${viewName}`:viewingOther?`🔍 ผลการประเมินโดย ${viewName}`:"📝 แบบประเมินการนิเทศ"}</h2>
            <p style={{color:"var(--TS)",fontSize:13}}>{selected.teacherName} — {selected.subject} ({selected.classRoom}) — {fmtDate(selected.date)} {selected.time}</p>
          </div>
        </div>
                {msg&&<div style={{padding:"12px 16px",borderRadius:8,marginBottom:14,fontWeight:600,fontSize:14,background:msg.t==="s"?"#D1FAE5":"#FEE2E2",color:msg.t==="s"?"#065F46":"#991B1B"}}>{msg.s}</div>}
        {proxy&&<div style={{padding:"12px 16px",borderRadius:8,marginBottom:14,fontWeight:600,fontSize:13.5,background:"#F5F3FF",color:"#5B21B6",border:"1px solid #DDD6FE"}}>🎓 คุณกำลังกรอกคะแนนแทนผู้ทรงคุณวุฒิ — คะแนนนับเป็นของ {viewName} และเฉลี่ยรวมกับกรรมการท่านอื่น{already&&selected.evals?.[viewAs]?.enteredBy?` · กรอกล่าสุดโดย ${selected.evals[viewAs].enteredBy}`:""}</div>}
        {notYetDue&&<div style={{padding:"12px 16px",borderRadius:8,marginBottom:14,fontWeight:600,fontSize:14,background:"#FEF3C7",color:"#92400E"}}>⏳ ยังไม่ถึงวันนิเทศ ({fmtDate(selected.date)}) ยังไม่สามารถกรอกแบบประเมินได้</div>}
        
        <div className="card" style={{marginBottom:16,background:"linear-gradient(135deg,#EEF2FF,#F0FDF4)",border:"1px solid #C7D2FE"}}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:10}}>
            <div>
              <div style={{fontSize:13,color:"var(--TS)",marginBottom:2}}>คะแนนรวมปัจจุบัน</div>
              <div style={{fontSize:32,fontWeight:800,color:"var(--P)"}}>{tot.total}<span style={{fontSize:16,color:"var(--TS)"}}>/{tot.max}</span></div>
            </div>
            <div style={{textAlign:"center"}}>
              <div style={{fontSize:28,fontWeight:800,color:g.color}}>{tot.pct}%</div>
              <span style={{padding:"4px 14px",borderRadius:20,background:g.bg,color:g.color,fontWeight:700,fontSize:14}}>{g.label}</span>
            </div>
            <div style={{flex:1,minWidth:160}}>
              <div className="progress-bar" style={{height:12}}>
                <div className="progress-fill" style={{width:`${tot.pct}%`,background:tot.pct>=80?"#16A34A":tot.pct>=70?"#22C55E":tot.pct>=60?"#F59E0B":"#DC2626"}}/>
              </div>
            </div>
          </div>
        </div>
        {structure.map(domain=>(
          <div key={domain.id} className="card" style={{marginBottom:14}}>
            <h3 style={{fontWeight:700,fontSize:15,color:"var(--P)",marginBottom:14,paddingBottom:10,borderBottom:"1px solid var(--BD)",textAlign:"left"}}>{domain.name}</h3>
            {domain.items.map(item=>(
  <div key={item.id} style={{marginBottom:14,paddingBottom:14,borderBottom:"1px solid #F3F4F6"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,marginBottom:8}}>
      <span style={{fontSize:14,fontWeight:600,flex:1,textAlign:"left"}}>{item.name}</span>
      <span style={{fontSize:11,color:"var(--TS)",whiteSpace:"nowrap",paddingTop:2}}>{item.maxScore} คะแนน</span>
    </div>
    <div style={{display:"flex",gap:5,flexWrap:"wrap"}}>
      {Array.from({length:item.maxScore+1},(_,v)=>(
        <button key={v} className={`score-btn${scores[item.id]===v?" active":""}`} onClick={()=>setScore(item.id,v)} disabled={locked}>{v}</button>
      ))}
    </div>
  </div>
))}
          </div>
        ))}
        <div className="card" style={{marginBottom:16}}>
          <h3 style={{fontWeight:700,fontSize:14,marginBottom:14,color:"var(--P)"}}>💬 ข้อเสนอแนะ / ความคิดเห็น</h3>
          <div style={{marginBottom:12}}>
            <div style={{fontSize:13,fontWeight:700,color:"#065F46",marginBottom:6}}>⭐ จุดเด่นในการจัดกิจกรรมการเรียนรู้</div>
            <textarea className="inp" rows={3} value={strengthComments} onChange={e=>setStrengthComments(e.target.value)} disabled={locked}
              placeholder="ระบุจุดเด่นของครูผู้สอนในการจัดกิจกรรมการเรียนรู้..."
              style={{resize:"vertical"}}/>
          </div>
          <div>
            <div style={{fontSize:13,fontWeight:700,color:"#92400E",marginBottom:6}}>🔧 จุดที่ควรพัฒนา</div>
            <textarea className="inp" rows={3} value={improveComments} onChange={e=>setImproveComments(e.target.value)} disabled={locked}
              placeholder="ระบุจุดที่ครูผู้สอนควรพัฒนาปรับปรุง..."
              style={{resize:"vertical"}}/>
          </div>
        </div>
                {!locked&&<button onClick={submitEval} disabled={saving} className="btn bg" style={{width:"100%",padding:"13px",fontSize:15}}>
          {saving?"กำลังบันทึก...":proxy&&already?"💾 บันทึกการแก้ไขคะแนน":proxy?"💾 บันทึกคะแนนแทนผู้ทรงคุณวุฒิ":"💾 ยืนยันส่งผลการประเมิน"}
        </button>}
        {already&&!proxy&&<div style={{textAlign:"center",padding:12,color:"#065F46",fontWeight:700,fontSize:14,background:"#D1FAE5",borderRadius:8}}>✅ {viewingOther?`${viewName} ส่งผลการประเมินแล้ว`:"ส่งผลการประเมินแล้ว (ไม่สามารถแก้ไขได้)"}</div>}
        {notYetDue&&<div style={{textAlign:"center",padding:12,color:"#92400E",fontWeight:700,fontSize:14,background:"#FEF3C7",borderRadius:8}}>⏳ ยังไม่ถึงวันนิเทศ ไม่สามารถกรอกแบบประเมินได้</div>}
      </div>
    );
  }

  return(
    <div>
      <PageHeader icon="📝" title="แบบประเมินการนิเทศ" subtitle={`${term?termLabel(term):"ทุกภาคเรียน"} · ${isSys&&!myQueue.length?`ทั้งหมด ${overview.length} รายการ · ประเมินครบ ${overview.filter(isFullyEval).length}`:`รอประเมิน ${pending.length} · ประเมินแล้ว ${done.length}`}`} right={termPicker}/>
      {otherPending.length>0&&(
        <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"10px 14px",borderRadius:9,marginBottom:16,fontSize:13,background:"#FEF3C7",color:"#92400E",border:"1px solid #FDE68A"}}>
          <span style={{fontWeight:600}}>⚠️ มีรายการค้างประเมินในภาคเรียนอื่น {otherPending.length} รายการ</span>
          {onTermChange&&otherPendingTerms.map(t=>(
            <button key={t.id} onClick={()=>onTermChange(t.id)} className="btn bx" style={{padding:"4px 10px",fontSize:12}}>ดู{termLabel(t)}</button>
          ))}
        </div>
      )}
      {proxyQueue.length>0&&(
        <div style={{marginBottom:24}}>
          <h3 style={{fontWeight:700,color:"#6D28D9",marginBottom:4,fontSize:15}}>🎓 รอกรอกคะแนนแทนผู้ทรงคุณวุฒิ ({proxyQueue.length})</h3>
          <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:10}}>นำคะแนนจากแบบประเมินของผู้ทรงคุณวุฒิมากรอกในระบบ</p>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {proxyQueue.map(({b,id})=>{
              const ex=evalStatusList(b).find(e=>e.id===id);
              const due=b.date<=today();
              return (
                <div key={b.id+id} className="card" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",padding:"14px 16px",borderLeft:"4px solid #8B5CF6"}}>
                  <div style={{flex:"1 1 220px",minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:15}}>{b.teacherName}</div>
                    <div style={{fontSize:12,color:"var(--TS)",marginTop:2}}>{b.subject} · {b.classRoom} · {fmtDate(b.date)} {b.time}</div>
                    <div style={{fontSize:12,color:"#6D28D9",fontWeight:700,marginTop:4}}>🎓 {ex?.name}</div>
                  </div>
                  <button onClick={()=>openEval(b,id)} className="btn" disabled={!due} title={due?undefined:"ยังไม่ถึงวันนิเทศ"}
                    style={{padding:"10px 18px",background:"#7C3AED",color:"#fff"}}>{due?"กรอกแทน →":`รอวันที่ ${fmtDate(b.date)}`}</button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {pending.length>0&&(
        <div style={{marginBottom:24}}>
          <h3 style={{fontWeight:700,color:"#92400E",marginBottom:10,fontSize:15}}>⏳ รอการประเมิน ({pending.length})</h3>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {pending.map(b=>(
              <div key={b.id} className="card" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"14px 16px",borderLeft:"4px solid var(--A)"}}>
                <div>
                  <div style={{fontWeight:700,fontSize:15}}>{b.teacherName}</div>
                  <div style={{fontSize:12,color:"var(--TS)",marginTop:2}}>{b.subject} · {b.classRoom} · {fmtDate(b.date)} {b.time}</div>
                  {termTag(b)&&<span style={{display:"inline-block",marginTop:4,fontSize:11,fontWeight:700,background:"var(--PL)",color:"var(--P)",borderRadius:10,padding:"1px 8px"}}>📆 {termTag(b)}</span>}
                  <div style={{fontSize:11,color:"#9CA3AF",marginTop:4}}>{b.seats?`👥 ${committeeNames(b)}`:<>👔 {b.adminName} · 👩‍🏫 {b.teacher1Name}, {b.teacher2Name}</>}</div>
                </div>
                <button onClick={()=>openEval(b)} className="btn bp" style={{padding:"10px 18px",whiteSpace:"nowrap"}}>กรอกประเมิน →</button>
              </div>
            ))}
          </div>
        </div>
      )}
      {done.length>0&&(
        <div>
          <h3 style={{fontWeight:700,color:"#065F46",marginBottom:10,fontSize:15}}>✅ ประเมินแล้ว ({done.length})</h3>
          <div style={{display:"flex",flexDirection:"column",gap:6}}>
            {done.map(b=>{
              const myEval=b.evals?.[currentUser.id];
              const res=calcOneEval(myEval,structure);
              return(
                <div key={b.id} className="card" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"12px 16px",opacity:.85}}>
                  <div>
                    <div style={{fontWeight:600,fontSize:14}}>{b.teacherName} — {b.subject}</div>
                    <div style={{fontSize:12,color:"var(--TS)"}}>{fmtDate(b.date)} {b.time}{termTag(b)&&<span style={{marginLeft:6,fontSize:11,fontWeight:700,background:"var(--PL)",color:"var(--P)",borderRadius:10,padding:"1px 8px"}}>📆 {termTag(b)}</span>}</div>
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:10}}>
                    {res&&<span style={{fontWeight:800,color:gradeOf(res.pct).color}}>{res.total}/{res.maxTotal} ({res.pct}%)</span>}
                    <button onClick={()=>openEval(b)} className="btn bx" style={{padding:"7px 12px",fontSize:12}}>ดูผล</button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {overview.length>0&&(
        <div style={{marginTop:(pending.length||done.length)?24:0}}>
          <h3 style={{fontWeight:700,color:"var(--P)",marginBottom:4,fontSize:15}}>🔍 ผลการประเมินทั้งหมด ({overview.length})</h3>
          <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:10}}>ผู้ดูแลระบบดูผลได้อย่างเดียว — กดชื่อกรรมการที่ส่งผลแล้วเพื่อดูคะแนนและข้อเสนอแนะ (ยกเว้น 🎓 ผู้ทรงคุณวุฒิ ที่กรอก/แก้คะแนนแทนได้)</p>
          <div style={{display:"flex",flexDirection:"column",gap:6}}>
            {overview.map(b=>{
              const avg=calcAvgScore(b,structure), list=evalStatusList(b), full=isFullyEval(b);
              return(
                <div key={b.id} className="card" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",padding:"12px 16px",borderLeft:`4px solid ${full?"#16A34A":"#F59E0B"}`}}>
                  <div style={{flex:"1 1 260px"}}>
                    <div style={{fontWeight:700,fontSize:14}}>{b.teacherName} — {b.subject}</div>
                    <div style={{fontSize:12,color:"var(--TS)",marginTop:2}}>{b.classRoom} · {fmtDate(b.date)} {b.time}{termTag(b)&&<span style={{marginLeft:6,fontSize:11,fontWeight:700,background:"var(--PL)",color:"var(--P)",borderRadius:10,padding:"1px 8px"}}>📆 {termTag(b)}</span>}</div>
                    <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:8}}>
                      {list.map(e=>{
                        const ext=isExtId(e.id), can=e.submitted||(ext&&b.date<=today());
                        return (
                        <button key={e.id} disabled={!can} onClick={()=>openEval(b,e.id)} title={ext&&!e.submitted?"กรอกคะแนนแทนผู้ทรงคุณวุฒิ":undefined}
                          style={{fontSize:11.5,fontWeight:700,borderRadius:12,padding:"3px 10px",fontFamily:"var(--font-th)",border:ext&&!e.submitted?"1px dashed #8B5CF6":"none",cursor:can?"pointer":"default",background:e.submitted?"#D1FAE5":ext?"#F5F3FF":"#F3F4F6",color:e.submitted?"#065F46":ext?"#6D28D9":"#6B7280"}}>
                          {e.submitted?"✅":ext?"🎓":"⏳"} {e.name}{ext&&!e.submitted&&b.date<=today()?" · กรอกแทน":""}
                        </button>);
                      })}
                    </div>
                  </div>
                  <div style={{textAlign:"right"}}>
                    {avg
                      ? <><div style={{fontWeight:800,fontSize:16,color:gradeOf(avg.avgPct).color}}>{avg.avgPct}%</div><div style={{fontSize:11,color:"var(--TS)"}}>เฉลี่ยจาก {avg.count}/{list.length} ท่าน</div></>
                      : <span style={{fontSize:12,color:"var(--TS)"}}>ยังไม่มีผล</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {pending.length===0&&done.length===0&&overview.length===0&&(
        <div className="card" style={{textAlign:"center",padding:40,color:"#D1D5DB"}}>
          <div style={{fontSize:40,marginBottom:10}}>📋</div>
          <div>ไม่มีแบบประเมินใน{term?termLabel(term):"ระบบ"}</div>
        </div>
      )}
    </div>
  );
}

function ScheduleSummary({bookings,users,term,termPicker}){
  const [viewDate,setViewDate]=useState(today());
  const [calY,setCalY]=useState(new Date().getFullYear());
  const [calM,setCalM]=useState(new Date().getMonth());
  const admins=users.filter(u=>isAdminUser(u)&&u.approved);
  const dayBks=bookings.filter(b=>b.date===viewDate);
  const prevMon=()=>{if(calM===0){setCalY(y=>y-1);setCalM(11);}else setCalM(m=>m-1);};
  const nextMon=()=>{if(calM===11){setCalY(y=>y+1);setCalM(0);}else setCalM(m=>m+1);};
  const short=name=>name.replace("ผอ.","").replace("รองผอ.","").replace("หัวหน้าวิชาการ ","").replace("หน.กลุ่มสาระ ","").replace("ครู","").trim().split(" ")[0];

  return(
    <div>
      <PageHeader icon="🗓️" title={`ตารางนิเทศ ${term?termLabel(term):""}`} subtitle="● ข้อมูลอัปเดตทันทีเมื่อมีการจองใหม่" right={termPicker}/>
      <div className="g2" style={{alignItems:"start",marginBottom:20}}>
        <div className="card">
          <h4 style={{fontWeight:700,fontSize:14,marginBottom:12}}>เลือกวันที่</h4>
          <MiniCal year={calY} month={calM} onPrev={prevMon} onNext={nextMon}
            renderCell={(day,ds)=>{
              const hasBk=bookings.some(b=>b.date===ds),isSel=ds===viewDate;
              let bg="var(--W)",col="var(--T)",bc="var(--BD)";
              if(isSel){bg="var(--P)";col="#fff";bc="var(--P)";} else if(hasBk){bg="#EEF2FF";bc="#C7D2FE";}
              return <button key={ds} onClick={()=>setViewDate(ds)}
                style={{width:"100%",aspectRatio:"1",border:`1.5px solid ${bc}`,background:bg,color:col,borderRadius:6,cursor:"pointer",fontSize:12,fontFamily:"var(--font-th)",fontWeight:isSel?700:400,position:"relative",transition:"all .15s"}}>
                {day}{hasBk&&!isSel&&<div style={{position:"absolute",bottom:2,left:"50%",transform:"translateX(-50%)",width:4,height:4,borderRadius:"50%",background:"var(--P)"}}/>}
              </button>;
            }}/>
        </div>
        <div>
          <div className="card" style={{marginBottom:12,borderLeft:"4px solid var(--P)"}}>
            <div style={{fontWeight:700,fontSize:15,marginBottom:4}}>{fmtDate(viewDate)}</div>
            <div style={{fontSize:13,color:"var(--TS)"}}>มีการจอง <b style={{color:"var(--P)"}}>{dayBks.length}</b> รายการ</div>
          </div>
          {dayBks.length===0
            ?<div className="card" style={{textAlign:"center",color:"#D1D5DB",padding:24,fontSize:14}}>ไม่มีการจองในวันนี้</div>
            :<div style={{display:"flex",flexDirection:"column",gap:8}}>
              {[...dayBks].sort((a,b)=>a.time.localeCompare(b.time)).map(b=>(
                <div key={b.id} className="card" style={{padding:"12px 16px",borderLeft:"3px solid var(--A)"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8}}>
                    <div>
                      <div style={{fontWeight:700,fontSize:14}}>{b.time} — {b.teacherName}</div>
                      <div style={{fontSize:12,color:"var(--TS)",marginTop:2}}>{b.subject} · {b.classRoom}</div>
                      <div style={{fontSize:11,color:"#9CA3AF",marginTop:4,lineHeight:1.7}}>{b.seats?`👥 ${committeeNames(b)}`:<>👔 {b.adminName}<br/>👩‍🏫 {b.teacher1Name}, {b.teacher2Name}</>}</div>
                    </div>
                    <span className={isFullyEval(b)?"badge-d":"badge-part"}>{isFullyEval(b)?"✅ ครบ":`⏳ ${submittedCount(b)}/${seatCount(b)}`}</span>
                  </div>
                </div>
              ))}
            </div>
          }
        </div>
      </div>
      <div className="card" style={{padding:0,overflow:"hidden",marginBottom:14}}>
        <div style={{background:"var(--P)",color:"#fff",padding:"12px 16px",fontWeight:700,fontSize:14}}>📊 ตารางผู้บริหาร — {fmtDate(viewDate)}</div>
        <div className="scroll-fade" style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:400}}>
            <thead><tr style={{background:"#F8FAFF"}}>
              <th style={{padding:"9px 12px",textAlign:"left",fontWeight:700,color:"var(--TS)",borderBottom:"1px solid var(--BD)",width:65,fontSize:12}}>เวลา</th>
              {admins.map(a=><th key={a.id} style={{padding:"9px 8px",textAlign:"center",fontWeight:700,color:"var(--P)",borderBottom:"1px solid var(--BD)",fontSize:12,minWidth:100}}>{short(a.displayName)}</th>)}
            </tr></thead>
            <tbody>
              {TIME_SLOTS.map((t,ti)=>(
                <tr key={t} style={{background:ti%2?"#FAFAFA":"var(--W)"}}>
                  <td style={{padding:"7px 12px",fontWeight:600,color:"var(--TS)",borderBottom:"1px solid var(--BD)",fontSize:12,whiteSpace:"nowrap"}}>{t}</td>
                  {admins.map(a=>{
                    const bk=dayBks.find(b=>samePeriod(b.time,t)&&evalIds(b).includes(a.id));
                    return <td key={a.id} style={{padding:"5px 8px",textAlign:"center",borderBottom:"1px solid var(--BD)"}}>
                      {bk?<div style={{background:"#FEF3C7",border:"1px solid #FDE68A",borderRadius:6,padding:"4px 6px",fontSize:11,color:"#92400E",lineHeight:1.4}}>
                        <div style={{fontWeight:700}}>{short(bk.teacherName)}</div>
                        <div style={{fontSize:10,opacity:.8}}>{bk.subject}</div>
                      </div>:<span style={{color:"#D1D5DB"}}>—</span>}
                    </td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  PERSON PICKER (unified search+select for admin/teacher committee)
// ═══════════════════════════════════════════════
function PersonPicker({icon,title,people,selectedIds,max,onChange,showGroupFilter,noteOf}){
  const [search,setSearch]=useState("");
  const [groupFilter,setGroupFilter]=useState("");
  const selected = selectedIds.map(id=>people.find(p=>p.id===id)).filter(Boolean);
  const full = selected.length>=max;
  const groups = showGroupFilter
    ? [...new Set(people.map(p=>p.subjectGroup).filter(Boolean))].sort((a,b)=>SUBJECT_GROUPS.indexOf(a)-SUBJECT_GROUPS.indexOf(b))
    : [];
  const pool = people.filter(p=>
    !selectedIds.includes(p.id)&&
    p.displayName.toLowerCase().includes(search.toLowerCase())&&
    (!groupFilter||p.subjectGroup===groupFilter)
  );
  const select = id => { onChange([...selectedIds,id]); setSearch(""); };
  const remove = id => onChange(selectedIds.filter(x=>x!==id));

  return (
    <div style={{background:"#F8FAFF",border:"1px solid var(--BD)",borderRadius:"var(--radius-md)",padding:"14px 16px",marginBottom:14}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:10,flexWrap:"wrap"}}>
        <span style={{fontWeight:700,fontSize:14,color:"var(--T)"}}>{icon} {title}</span>
        <span style={{fontSize:11.5,fontWeight:700,color:selected.length===max?"var(--G)":"var(--TS)"}}>เลือกแล้ว {selected.length}/{max}</span>
      </div>
      {selected.length>0&&(
        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:full?0:12}}>
          {selected.map(p=>(
            <span key={p.id} style={{display:"inline-flex",alignItems:"center",gap:6,background:"var(--P)",color:"#fff",padding:"6px 8px 6px 14px",borderRadius:20,fontSize:13,fontWeight:700}}>
              {p.displayName}
              <button onClick={()=>remove(p.id)} style={{background:"rgba(255,255,255,.22)",border:"none",color:"#fff",width:18,height:18,borderRadius:"50%",cursor:"pointer",fontSize:12,lineHeight:1,display:"flex",alignItems:"center",justifyContent:"center"}}>×</button>
            </span>
          ))}
        </div>
      )}
      {!full&&(
        <div>
          {showGroupFilter&&groups.length>0&&(
            <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
              <button onClick={()=>setGroupFilter("")} style={{padding:"4px 10px",borderRadius:20,border:`1.5px solid ${!groupFilter?"var(--P)":"var(--BD)"}`,background:!groupFilter?"var(--P)":"#fff",color:!groupFilter?"#fff":"#374151",fontSize:11,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)"}}>ทั้งหมด</button>
              {groups.map(g=>(
                <button key={g} onClick={()=>setGroupFilter(g===groupFilter?"":g)} style={{padding:"4px 10px",borderRadius:20,border:`1.5px solid ${groupFilter===g?"var(--P)":"var(--BD)"}`,background:groupFilter===g?"var(--P)":"#fff",color:groupFilter===g?"#fff":"#374151",fontSize:11,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)"}}>{g}</button>
              ))}
            </div>
          )}
          <input type="text" className="inp" placeholder={`🔍 พิมพ์ค้นหาชื่อ...`} value={search} onChange={e=>setSearch(e.target.value)} style={{background:"#fff"}}/>
          <div style={{display:"flex",flexDirection:"column",gap:3,marginTop:8,maxHeight:200,overflowY:"auto"}}>
            {pool.length>0?pool.map(p=>(
              <div key={p.id} onClick={()=>select(p.id)}
                style={{display:"flex",alignItems:"center",gap:8,padding:"9px 11px",borderRadius:8,cursor:"pointer",fontSize:13.5}}
                onMouseEnter={e=>e.currentTarget.style.background="var(--PL)"}
                onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                <span style={{flex:1,fontWeight:600,color:"var(--T)"}}>{p.displayName}</span>
                {noteOf?.(p)&&(()=>{const n=noteOf(p);return <span style={{fontSize:11,background:n.bg,color:n.color,borderRadius:10,padding:"2px 8px",fontWeight:700,whiteSpace:"nowrap"}}>{n.text}</span>;})()}
                {p.subjectGroup&&<span style={{fontSize:11,background:"#e0f2fe",color:"#0369a1",borderRadius:10,padding:"2px 8px",fontWeight:600,whiteSpace:"nowrap"}}>{p.subjectGroup}</span>}
              </div>
            )):(
              <div style={{padding:"10px",color:"var(--TS)",fontSize:13,textAlign:"center"}}>❌ ไม่พบรายชื่อ</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── กล่องจุ่มสุ่มกรรมการท่านที่ 3 (ครูต่างกลุ่มสาระ) ───
const CONFETTI_COLORS = ["#F59E0B","#A855F7","#16A34A","#EF4444","#3B82F6","#EC4899","#FCD34D"];
function MysteryDraw({candidates,drawn,onDrawn,disabled,emptyText="ไม่มีครูต่างกลุ่มสาระให้จุ่ม",seatNo=3}){
  const [phaseRaw,setPhase]=useState("idle");
  const phase = drawn&&phaseRaw==="idle" ? "revealed" : (!drawn&&phaseRaw==="revealed" ? "idle" : phaseRaw);
  const [flicker,setFlicker]=useState("");
  const [burst,setBurst]=useState([]);
  const timers=useRef([]);

  useEffect(()=>()=>timers.current.forEach(clearTimeout),[]);

  const start=()=>{
    if(disabled||phase!=="idle"||candidates.length===0) return;
    const pick=candidates[Math.floor(Math.random()*candidates.length)];
    setPhase("shaking");
    let n=0;
    const tick=()=>{
      setFlicker(candidates[Math.floor(Math.random()*candidates.length)].displayName);
      n++;
      if(n<22) timers.current.push(setTimeout(tick,60+n*6));
    };
    tick();
    timers.current.push(setTimeout(()=>{ setPhase("opening"); setFlicker(""); },2300));
    timers.current.push(setTimeout(()=>{
      setBurst(Array.from({length:34},(_,i)=>{
        const ang=Math.random()*Math.PI*2, dist=110+Math.random()*130;
        return {i,color:CONFETTI_COLORS[i%CONFETTI_COLORS.length],dx:`${Math.cos(ang)*dist}px`,dy:`${Math.sin(ang)*dist+60}px`,rot:`${Math.random()*720-360}deg`,delay:Math.random()*.15};
      }));
      setPhase("revealed");
      onDrawn(pick);
    },3000));
  };

  return (
    <div className="draw-stage">
      {(phase==="revealed"||phase==="opening")&&<div className="draw-rays"/>}
      {phase!=="revealed"&&(
        <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:14,position:"relative",zIndex:2}}>
          <div className={`mbox ${phase==="idle"?"idle":phase}`} onClick={start} role="button" aria-label="กดเพื่อจุ่มชื่อกรรมการ"
            style={{cursor:phase==="idle"&&!disabled&&candidates.length?"pointer":"default"}}>
            <div className="mbox-lid"><div className="mbox-ribbon-v"/><div className="mbox-bow"/></div>
            <div className="mbox-body"><div className="mbox-ribbon-v"/><span style={{position:"relative"}}>?</span></div>
          </div>
          <div style={{minHeight:36,display:"flex",alignItems:"center"}}>
            {phase==="idle"&&(candidates.length
              ? <button className="btn" onClick={start} disabled={disabled} aria-label={`สุ่มกรรมการท่านที่ ${seatNo}`}
                  style={{padding:"8px 26px",fontSize:15,borderRadius:20,background:"linear-gradient(135deg,#A855F7,#6D28D9)",color:"#fff",boxShadow:"0 3px 12px rgba(109,40,217,.35)"}}>🎲 Random</button>
              : <span style={{fontSize:13,color:"#B91C1C",fontWeight:600,textAlign:"center",padding:"0 12px"}}>{emptyText}</span>)}
            {phase==="shaking"&&<span style={{fontSize:15,fontWeight:700,color:"#6D28D9",letterSpacing:".02em"}}>🎲 {flicker}</span>}
            {phase==="opening"&&<span style={{fontSize:15,fontWeight:800,color:"#D97706"}}>✨ ลุ้น... ✨</span>}
          </div>
        </div>
      )}
      {phase==="revealed"&&drawn&&(<>
        {burst.map(c=><span key={c.i} className="confetti" style={{background:c.color,"--dx":c.dx,"--dy":c.dy,"--rot":c.rot,animationDelay:`${c.delay}s`}}/>)}
        <span className="sparkle" style={{left:"18%",top:"22%"}}>✨</span>
        <span className="sparkle" style={{right:"18%",top:"30%",animationDelay:".5s"}}>⭐</span>
        <span className="sparkle" style={{left:"24%",bottom:"18%",animationDelay:".9s"}}>⭐</span>
        <span className="sparkle" style={{right:"22%",bottom:"20%",animationDelay:".3s"}}>✨</span>
        <div className="draw-card">
          <div style={{fontSize:12,fontWeight:700,color:"#B45309",letterSpacing:".08em"}}>🎉 ได้กรรมการท่านที่ {seatNo} แล้ว 🎉</div>
          <div style={{fontSize:22,fontWeight:900,color:"#1E3A8A",margin:"8px 0 6px"}}>{drawn.displayName}</div>
          {drawn.subjectGroup&&<span style={{fontSize:12,background:"#EDE9FE",color:"#6D28D9",borderRadius:12,padding:"3px 12px",fontWeight:700}}>📚 {groupLabel(drawn)}</span>}
        </div>
      </>)}
    </div>
  );
}

function BookingPage({currentUser,users,bookings,blockedDates,settings,tt,onSave,onDelete}){
  const todayStr=today();
  const drawKey=`sv_draw_${currentUser.id}`;
  // ผลจุ่มกรรมการท่านที่ 3 ผูกกับวัน+คาบที่เลือก (เก็บไว้ในเครื่อง กันการรีเฟรชเพื่อจุ่มใหม่)
  const [draw,setDrawRaw]=useState(()=>{ try{ const v=JSON.parse(localStorage.getItem(drawKey)||"null"); return v&&(v.id||v.picks)&&v.date&&v.time&&v.date>=todayStr?v:null; }catch{ return null; } });
  const setDraw=v=>{ setDrawRaw(v); try{ v?localStorage.setItem(drawKey,JSON.stringify(v)):localStorage.removeItem(drawKey); }catch{ /* ignore */ } };
  const [step,setStep]=useState(1);
  const [subject,setSubject]=useState("");
  const [grade, setGrade] = useState("");
  const [roomNum, setRoomNum] = useState("");
  const [physRoom, setPhysRoom] = useState("");
  const [selDate,setSelDate]=useState(()=>draw?.date||"");
  const [selTime,setSelTime]=useState(()=>draw?.time||"");
  const [picks,setPicks]=useState({});   // ชื่อที่ครูเลือกเอง แยกตามตำแหน่งกรรมการ
  const [calY,setCalY]=useState(()=>draw?.date?+draw.date.slice(0,4):new Date().getFullYear());
  const [calM,setCalM]=useState(()=>draw?.date?+draw.date.slice(5,7)-1:new Date().getMonth());
  const [msg,setMsg]=useState(null);
  const [saving,setSaving]=useState(false);

  const admins=users.filter(u=>isAdminUser(u)&&u.approved);
  const teachers=users.filter(u=>u.role==="teacher"&&u.id!==currentUser.id&&u.approved);
  const myGroup=currentUser.subjectGroup||"";
  const seats=seatsOf(settings), standard=isDefaultSeats(seats);
  // ตำแหน่งแบบ "ระบบล็อก": ผู้บริหารตามกลุ่มสาระ / หัวหน้ากลุ่มสาระ (ถ้ายังไม่ได้กำหนด ให้เลือกเอง)
  const lockedFor=seat=>seat.pick!=="locked" ? null
    : seat.who==="exec" ? lockedSupervisorFor(currentUser,admins,settings)
    : users.find(u=>u.id===settings.groupHeads?.[supervisorKeyOf(currentUser)]&&u.approved&&u.id!==currentUser.id)||null;
  const lockedPeople=seats.map(lockedFor);
  const isManual=i=>seats[i].pick==="teacher"||(seats[i].pick==="locked"&&!lockedPeople[i]);
  const otherGroupTeachers=teachers.filter(t=>!myGroup||t.subjectGroup!==myGroup);

  // ── วัน/คาบ ──
  const blk=blockedMap(blockedDates);
  const [blkInfo,setBlkInfo]=useState("");
  const monthKey=`${calY}-${String(calM+1).padStart(2,"0")}`;
  const monthBlocked=normBlocked(blockedDates).filter(b=>b.date.startsWith(monthKey));
  const slotBlockReason=(date,t)=>{
    if(bookings.some(b=>b.teacherId===currentUser.id&&b.date===date&&samePeriod(b.time,t))) return "คุณจองไว้แล้ว";
    if(userBusy(currentUser.id,date,t,bookings)) return "คุณเป็นกรรมการ";
    for(let i=0;i<seats.length;i++){
      const who=seats[i].who, id=lockedPeople[i]?.id||(isManual(i)?picks[i]:"");
      if((who==="exec"||who==="head")&&id&&userBusy(id,date,t,bookings)) return who==="exec"?"ผู้บริหารไม่ว่าง":"หัวหน้ากลุ่มไม่ว่าง";
    }
    return "";
  };
  const slotChosen=!!(selDate&&selTime);
  const slotValid=slotChosen&&!slotBlockReason(selDate,selTime);

  // ── รายชื่อที่เลือกได้ในแต่ละตำแหน่ง ──
  const sameGroup=myGroup?teachers.filter(t=>t.subjectGroup===myGroup):teachers;
  const groupOf=who=>who==="exec"?admins.filter(a=>a.id!==currentUser.id):who==="other"?otherGroupTeachers:who==="any"?teachers:sameGroup;
  const notBusy=t=>!slotChosen||!userBusy(t.id,selDate,selTime,bookings);
  const chosen=seats.map((_,i)=>lockedPeople[i]?.id||"");
  const manualPool=i=>groupOf(seats[i].who).filter(t=>notBusy(t)&&!chosen.some((id,j)=>j!==i&&id===t.id));
  seats.forEach((_,i)=>{ if(isManual(i)) chosen[i]=manualPool(i).some(t=>t.id===picks[i])?picks[i]:""; });
  const t1Note=t=>{ if(!slotChosen) return null; const v=teachingAt(t,selDate,selTime,tt);
    return v===false?{text:"ว่าง",color:"#065F46",bg:"#D1FAE5"}:v===true?{text:"มีคาบสอน",color:"#92400E",bg:"#FEF3C7"}:null; };

  // ── ตำแหน่งสุ่ม: จุ่มจากคนที่ "ว่าง" ในคาบที่เลือก ──
  // ห้ามซ้ำ: ใครถูกจุ่มไปแล้วในภาคเรียนเดียวกัน จะไม่อยู่ในกล่องอีก (ตำแหน่งที่เลือกเองซ้ำได้ตามปกติ)
  const drawTerm=selDate?termOfDate(selDate,settings.terms):null;
  const drawnIds=new Set(bookings.filter(b=>inTerm(b,drawTerm)).flatMap(drawnOf));
  const freeAt=(date,t,who)=>groupOf(who).filter(x=>(who==="exec"||teachingAt(x,date,t,tt)===false)&&!userBusy(x.id,date,t,bookings));
  const drawableAt=(date,t,who)=>freeAt(date,t,who).filter(x=>!drawnIds.has(x.id));
  const randomSeats=seats.map((x,i)=>x.pick==="random"?i:-1).filter(i=>i>=0);
  const firstRandom=randomSeats.length?seats[randomSeats[0]].who:null;
  const drawForSlot=draw&&draw.date===selDate&&draw.time===selTime?draw:null;
  const drawnPicks=drawForSlot?(drawForSlot.picks||{[randomSeats[0]]:drawForSlot.id}):{};
  const drawnPeople=seats.map((x,i)=>x.pick==="random"?users.find(u=>u.id===drawnPicks[i])||null:null);
  drawnPeople.forEach((u,i)=>{ if(u) chosen[i]=u.id; });
  const candidatesFor=i=>slotChosen?drawableAt(selDate,selTime,seats[i].who).filter(t=>!chosen.some((id,j)=>j!==i&&id===t.id)):[];
  const drawReady=seats.every((x,i)=>!(isManual(i)&&x.who!=="exec")||chosen[i]);
  const drawStillFree=randomSeats.every(i=>candidatesFor(i).some(t=>t.id===chosen[i]));
  const noTimetableCount=firstRandom&&firstRandom!=="exec"?groupOf(firstRandom).filter(t=>!timetableOf(t,tt)).length:0;

  const classInfoValid = !!(subject.trim()&&grade&&roomNum&&physRoom.trim());
  const committeeValid = seats.every((x,i)=>x.pick==="staff"||!!chosen[i]);
  const maxReachableStep = !classInfoValid?1 : !selDate?2 : !slotValid?3 : 4;
  const missingCommittee = seats.flatMap((x,i)=>x.pick==="staff"||chosen[i] ? []
    : [standard ? ["ผู้บริหาร 1 ท่าน","ครูในกลุ่มสาระ 1 ท่าน","จุ่มครูต่างกลุ่มสาระ 1 ท่าน"][i]
      : `${x.pick==="random"?"จุ่ม":""}${WHO[x.who]} (ท่านที่ ${i+1})`]);
  const timeText = t => (t||"").replace("\n"," ");

  // เปลี่ยนวัน/คาบหลังจุ่มแล้ว = ยกเลิกผลจุ่ม (กันการเลือกคาบใหม่เพื่อจุ่มซ้ำ)
  const confirmDropDraw=()=>{
    if(!draw) return true;
    if(!window.confirm("การเปลี่ยนวันหรือคาบจะยกเลิกผลจุ่มกรรมการ และต้องจุ่มใหม่ ต้องการเปลี่ยนหรือไม่?")) return false;
    setDraw(null); return true;
  };
  const pickDate=ds=>{ if(ds!==selDate){ if(!confirmDropDraw()) return; setSelDate(ds); setSelTime(""); } setStep(3); };
  const pickTime=t=>{ if(t!==selTime){ if(!confirmDropDraw()) return; setSelTime(t); } setStep(4); };

  const submit=async()=>{
    if(!slotValid){setStep(3);setMsg({t:"e",s:"คาบที่เลือกไม่ว่างแล้ว กรุณาเลือกคาบใหม่"});return;}
    if(!committeeValid){setMsg({t:"e",s:`ยังต้องเลือก: ${missingCommittee.join(" และ ")}`});return;}
    if(!drawStillFree){setDraw(null);setMsg({t:"e",s:"ครูที่จุ่มได้ไม่ว่างในคาบนี้แล้ว (ถูกเลือกโดยผู้อื่น) กรุณาจุ่มกรรมการ ใหม่"});return;}
    setSaving(true);
    try {
      const fullClassRoom = `${grade}/${roomNum} (ห้อง ${physRoom.trim()})`;
      const nb={
        id:uid(),teacherId:currentUser.id,teacherName:currentUser.displayName,teacherEmail:currentUser.email,
        subjectGroup:myGroup,
        subject:subject.trim(),classRoom:fullClassRoom,
        ...seatData(seats,chosen,id=>users.find(u=>u.id===id)?.displayName||"",randomSeats.map(i=>chosen[i])),
        teacher2Drawn:standard,
        date:selDate,time:selTime,evals:{},createdAt:new Date().toISOString()
      };
      await onSave(nb);
      setMsg({t:"s",s:`✅ จองสำเร็จ! ${fmtDate(selDate)} ${timeText(selTime)}`});
      setSubject("");setGrade("");setRoomNum("");setPhysRoom("");
      setPicks({});setDraw(null);setSelDate("");setSelTime("");setStep(1);
      setTimeout(()=>setMsg(null),7000);
    } catch(e){setMsg({t:"e",s:"เกิดข้อผิดพลาด กรุณาลองใหม่"});}
    setSaving(false);
  };

  const prevMon=()=>{if(calM===0){setCalY(y=>y-1);setCalM(11);}else setCalM(m=>m-1);};
  const nextMon=()=>{if(calM===11){setCalY(y=>y+1);setCalM(0);}else setCalM(m=>m+1);};
  const myBookings = bookings.filter(b => b.teacherId === currentUser.id && !isFullyEval(b));
  const chip={display:"inline-flex",alignItems:"center",gap:6,fontSize:12.5,fontWeight:600,background:"rgba(255,255,255,.14)",border:"1px solid rgba(255,255,255,.24)",padding:"5px 12px",borderRadius:20};

  return(
    <div>
      <PageHeader icon="📅" title="จองเวลารับการนิเทศ" subtitle={`สวัสดี ${currentUser.displayName} — กรอกรายวิชา เลือกวัน เลือกคาบ แล้วเลือกกรรมการ ${seatsOf(settings).length} ท่าน`}/>
      {msg&&<div style={{padding:"12px 16px",borderRadius:9,marginBottom:18,fontWeight:600,fontSize:14,background:msg.t==="s"?"#D1FAE5":"#FEE2E2",color:msg.t==="s"?"#065F46":"#991B1B",border:`1.5px solid ${msg.t==="s"?"#A7F3D0":"#FECACA"}`}}>{msg.s}</div>}

      <div style={{display:"flex",gap:0,background:"var(--W)",border:"1px solid var(--BD)",borderRadius:99,padding:5,marginBottom:18,boxShadow:"var(--shadow-card)"}}>
        {[[1,"รายวิชา"],[2,"เลือกวัน"],[3,"เลือกคาบ"],[4,"เลือกกรรมการ"]].map(([n,label])=>{
          const active=step===n, done=step>n, reachable=n<=maxReachableStep;
          return (
            <button key={n} onClick={()=>{if(reachable)setStep(n);}} disabled={!reachable}
              style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,padding:"9px 6px",borderRadius:99,border:"none",cursor:reachable?"pointer":"not-allowed",fontFamily:"var(--font-th)",fontSize:12.5,fontWeight:700,background:active?"var(--PL)":"transparent",color:active?"var(--P)":done?"#16A34A":"var(--TS)",opacity:reachable?1:.5}}>
              <span style={{width:20,height:20,borderRadius:"50%",flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:800,background:done?"#16A34A":active?"var(--P)":"#F3F4F6",color:done||active?"#fff":"var(--TS)"}}>{done?"✓":n}</span>
              <span className="step-lbl">{label}</span>
            </button>
          );
        })}
      </div>

      {step>=2&&(
        <div style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center",background:"linear-gradient(135deg,var(--P),var(--PD))",color:"#fff",borderRadius:"var(--radius-md)",padding:"12px 16px",marginBottom:18}}>
          <span style={chip}>📖 {subject}</span>
          <span style={chip}>🏫 {grade}/{roomNum} · ห้อง {physRoom}</span>
          {step>=3&&selDate&&<span style={chip}>📅 {fmtDate(selDate)}</span>}
          {step>=4&&selTime&&<span style={chip}>⏰ {timeText(selTime)}</span>}
          <button onClick={()=>setStep(1)} style={{marginLeft:"auto",background:"rgba(255,255,255,.14)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",fontSize:12,fontWeight:700,padding:"6px 13px",borderRadius:20,cursor:"pointer",fontFamily:"var(--font-th)"}}>✏️ แก้ไข</button>
        </div>
      )}

      {step===1&&<div className="card">
        <div className="frow" style={{marginBottom:10}}>
          <label className="flbl">รายวิชา *</label>
          <input className="inp" value={subject} onChange={e=>setSubject(e.target.value)} placeholder="เช่น คณิตศาสตร์พื้นฐาน"/>
        </div>
        <div className="g3" style={{marginBottom:16}}>
          <div className="frow">
            <label className="flbl">ระดับชั้น *</label>
            <select className="inp" value={grade} onChange={e=>{setGrade(e.target.value);setRoomNum("");}}>
              <option value="">- เลือกระดับชั้น -</option>
              {CLASS_LEVELS.map(l=><option key={l.name} value={l.name}>{l.name}</option>)}
            </select>
          </div>
          <div className="frow">
            <label className="flbl">ห้องเรียน *</label>
            <select className="inp" value={roomNum} onChange={e=>setRoomNum(e.target.value)} disabled={!grade}>
              <option value="">- เลือกห้อง -</option>
              {roomsOf(grade).map(r=><option key={r} value={r}>/{r}</option>)}
            </select>
          </div>
          <div className="frow">
            <label className="flbl">ห้องที่สอน (สถานที่) *</label>
            <input className="inp" value={physRoom} onChange={e=>setPhysRoom(e.target.value)} placeholder="เช่น 324, อาคาร 4"/>
          </div>
        </div>
        <button onClick={()=>setStep(2)} disabled={!classInfoValid} className="btn bp" style={{width:"100%",padding:"12px",fontSize:15}}>ถัดไป: เลือกวัน →</button>
      </div>}

      {step===2&&<div className="card" style={{maxWidth:460}}>
        <h3 style={{fontWeight:700,fontSize:15,marginBottom:4}}>เลือกวันที่รับการนิเทศ</h3>
        <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:10}}>เลือกได้เฉพาะวันจันทร์–ศุกร์ที่ไม่ใช่วันหยุด</p>
        <MiniCal year={calY} month={calM} onPrev={prevMon} onNext={nextMon}
          renderCell={(day,ds)=>{
            const isPast=ds<todayStr,isBlk=ds in blk,isOff=!isSchoolDay(ds),isSel=ds===selDate;
            const off=isPast||isBlk||isOff;
            let bg="var(--W)",col="var(--T)",bc="var(--BD)";
            if(isSel){bg="var(--P)";col="#fff";bc="var(--P)";} else if(isBlk){bg="#FEE2E2";col="#B91C1C";bc="#FCA5A5";} else if(off){bg="#F9FAFB";col="#D1D5DB";bc="#F3F4F6";}
            const why=isBlk?`ปิดทำการ${blk[ds]?`: ${blk[ds]}`:""}`:"";
            // วันปิดทำการกดได้เพื่อดูสาเหตุ แต่เลือกจองไม่ได้
            return <button key={ds} title={why||undefined} aria-label={why?`${day} — ${why}`:undefined}
              onClick={()=>{ if(isBlk&&!isPast){ setBlkInfo(`${fmtDate(ds)} — ${why}`); return; } if(!off){ setBlkInfo(""); pickDate(ds);} }}
              disabled={off&&!(isBlk&&!isPast)}
              style={{position:"relative",width:"100%",aspectRatio:"1",border:`1.5px solid ${bc}`,background:bg,color:col,borderRadius:6,cursor:off?(isBlk&&!isPast?"help":"not-allowed"):"pointer",fontSize:12,fontFamily:"var(--font-th)",fontWeight:isSel||isBlk?700:400,padding:0}}>
              {day}{isBlk&&<span style={{position:"absolute",left:0,right:0,bottom:1,fontSize:8.5,lineHeight:1,fontWeight:700}}>ปิด</span>}
            </button>;
          }}/>
        {blkInfo&&<div role="status" style={{marginTop:10,background:"#FEF2F2",border:"1px solid #FECACA",color:"#991B1B",borderRadius:10,padding:"8px 12px",fontSize:13,fontWeight:600}}>🚫 {blkInfo} — จองวันนี้ไม่ได้</div>}
        {monthBlocked.length>0&&(
          <div style={{marginTop:12,borderTop:"1px dashed var(--BD)",paddingTop:10}}>
            <div style={{fontSize:12.5,fontWeight:700,color:"#991B1B",marginBottom:6}}>🚫 วันปิดทำการเดือนนี้</div>
            <div style={{display:"flex",flexDirection:"column",gap:4}}>
              {monthBlocked.map(b=>(
                <div key={b.date} style={{display:"flex",gap:8,fontSize:12.5,alignItems:"baseline"}}>
                  <span style={{fontWeight:700,color:"#B91C1C",minWidth:84,flexShrink:0}}>{fmtDate(b.date)}</span>
                  <span style={{color:"var(--T)"}}>{b.reason||"ปิดทำการ"}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div style={{display:"flex",justifyContent:"space-between",gap:10,marginTop:16}}>
          <button onClick={()=>setStep(1)} className="btn bx">← ย้อนกลับ</button>
          <button onClick={()=>setStep(3)} disabled={!selDate} className="btn bp">ถัดไป: เลือกคาบ →</button>
        </div>
      </div>}

      {step===3&&<div className="card">
        <h3 style={{fontWeight:700,fontSize:15,marginBottom:4}}>เลือกคาบ — {fmtDate(selDate)}</h3>
        <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:12}}>📘 = คาบที่คุณมีสอนตามตารางสอน{firstRandom&&` · 🎁 = จำนวน${firstRandom==="other"?"ครูต่างกลุ่มสาระ":WHO[firstRandom]}ที่ว่างและยังไม่เคยถูกจุ่มในภาคเรียนนี้`}</p>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(118px,1fr))",gap:8}}>
          {TIME_SLOTS.map(t=>{
            const reason=slotBlockReason(selDate,t), blocked=!!reason, isSel=selTime===t;
            const mine=teachingAt(currentUser,selDate,t,tt)===true;
            const nFree=blocked||!firstRandom?0:drawableAt(selDate,t,firstRandom).length;
            const [range,label]=t.split("\n");
            return <button key={t} disabled={blocked} onClick={()=>pickTime(t)}
              style={{padding:"10px 6px",borderRadius:10,border:"1.5px solid",fontFamily:"var(--font-th)",cursor:blocked?"not-allowed":"pointer",
                borderColor:isSel?"var(--P)":blocked?"#FECACA":mine?"#93C5FD":"var(--BD)",background:isSel?"var(--P)":blocked?"#FEF2F2":mine?"#EFF6FF":"var(--W)",color:isSel?"#fff":blocked?"#F87171":"var(--T)",
                display:"flex",flexDirection:"column",alignItems:"center",gap:3,lineHeight:1.25}}>
              <span style={{fontSize:13.5,fontWeight:700}}>{label.replace(/[()]/g,"")}</span>
              <span style={{fontSize:11,opacity:.85}}>{range}</span>
              {blocked
                ? <span style={{fontSize:10.5,fontWeight:700}}>{reason}</span>
                : <span style={{fontSize:10.5,fontWeight:700,color:isSel?"#fff":nFree||!firstRandom?"#6D28D9":"#B91C1C"}}>{mine?"📘 ":""}{firstRandom?`🎁 จุ่มได้ ${nFree} คน`:"ว่าง"}</span>}
            </button>;
          })}
        </div>
        {noTimetableCount>0&&<div style={{fontSize:12,color:"#B45309",marginTop:12}}>⚠️ มี{firstRandom==="other"?"ครูต่างกลุ่มสาระ":"ครู"} {noTimetableCount} คนที่ยังไม่พบข้อมูลตารางสอน จึงไม่อยู่ในกล่องจุ่ม (แจ้งผู้ดูแลระบบ)</div>}
        <div style={{display:"flex",justifyContent:"space-between",gap:10,marginTop:18}}>
          <button onClick={()=>setStep(2)} className="btn bx">← เปลี่ยนวัน</button>
          <button onClick={()=>setStep(4)} disabled={!slotValid} className="btn bp">ถัดไป: เลือกกรรมการ →</button>
        </div>
      </div>}

      {step===4&&<div className="card">
        <h3 style={{fontWeight:700,fontSize:15,marginBottom:4}}>เลือกคณะกรรมการ</h3>
        <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:16}}>{standard
          ? `① ผู้บริหาร (ระบบกำหนด) ② ครูในกลุ่มสาระเดียวกัน (เลือกเอง) ③ จุ่มครูต่างกลุ่มสาระที่ว่างใน${timeText(selTime).replace(/^.*\(|\)$/g,"")} (${fmtDate(selDate)})`
          : `กรรมการ ${seats.length} ท่าน · ${timeText(selTime)} (${fmtDate(selDate)})`}</p>
        {!myGroup&&<div style={{fontSize:12,color:"#B45309",marginBottom:8}}>⚠️ บัญชีของคุณยังไม่ได้ระบุกลุ่มสาระ — แสดงครูทั้งหมด (แจ้งผู้ดูแลระบบเพื่อระบุกลุ่มสาระ)</div>}
        {seats.map((seat,i)=>{
          const no=SEAT_MARK[i];
          const title=seat.who==="exec"?"ผู้บริหารที่นิเทศ":seat.who==="same"?`ครูในกลุ่มสาระ${myGroup?` ${myGroup}`:""}`:WHO[seat.who];
          const icon=seat.who==="exec"?"👔":"👩‍🏫";
          if(seat.pick==="locked"&&lockedPeople[i]) return (
            <div key={i} style={{background:"#F8FAFF",border:"1px solid var(--BD)",borderRadius:"var(--radius-md)",padding:"14px 16px",marginBottom:14}}>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:10,flexWrap:"wrap"}}>
                <span style={{fontWeight:700,fontSize:14,color:"var(--T)"}}>{icon} {title}</span>
                <span style={{fontSize:11.5,fontWeight:700,color:"var(--G)"}}>เลือกแล้ว 1/1</span>
              </div>
              <span style={{display:"inline-flex",alignItems:"center",gap:6,background:"var(--P)",color:"#fff",padding:"6px 14px",borderRadius:20,fontSize:13,fontWeight:700}}>🔒 {lockedPeople[i].displayName}</span>
              <div style={{fontSize:12,color:"var(--TS)",marginTop:8}}>กำหนดโดยระบบตามกลุ่มสาระ{myGroup?` ${myGroup}`:""}</div>
            </div>
          );
          if(seat.pick==="staff") return (
            <div key={i} style={{background:"#F9FAFB",border:"1px dashed var(--BD)",borderRadius:"var(--radius-md)",padding:"12px 16px",marginBottom:14,fontSize:13}}>
              <b>{no} {title}</b> — ฝ่ายวิชาการจะแต่งตั้งภายหลัง
            </div>
          );
          if(seat.pick==="random"){
            const cands=candidatesFor(i), got=drawnPeople[i];
            const exhausted=slotChosen&&!cands.length&&freeAt(selDate,selTime,seat.who).some(t=>!chosen.some((id,j)=>j!==i&&id===t.id));
            const pool=seat.who==="other"?"ครูต่างกลุ่มสาระ":WHO[seat.who];
            return (
              <div key={i} style={{background:"#FAF5FF",border:"1px solid #E9D5FF",borderRadius:"var(--radius-md)",padding:"14px 16px",marginBottom:14}}>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:4,flexWrap:"wrap"}}>
                  <span style={{fontWeight:700,fontSize:14,color:"#6D28D9"}}>🎁 {pool}ที่ว่างในคาบนี้ (จุ่มสุ่ม)</span>
                  <span style={{fontSize:11.5,fontWeight:700,color:got?"var(--G)":"var(--TS)"}}>เลือกแล้ว {got?1:0}/1</span>
                </div>
                <div style={{fontSize:12,color:"#7C3AED",marginBottom:10}}>
                  {got?`ระบบกรอกชื่อเป็นกรรมการท่านที่ ${i+1} ให้อัตโนมัติแล้ว (จุ่มได้ครั้งเดียว)`
                    :!drawReady?"เลือกครูในตำแหน่งอื่นให้ครบก่อน แล้วจึงกดจุ่มกล่องสุ่ม"
                    :`กดที่กล่องเพื่อลุ้นรายชื่อ — มีคนว่างให้จุ่ม ${cands.length} ท่าน (คนที่ถูกจุ่มไปแล้วในภาคเรียนนี้จะไม่อยู่ในกล่อง)`}
                </div>
                <MysteryDraw candidates={cands} drawn={got} seatNo={i+1} disabled={!drawReady}
                  onDrawn={t=>setDraw({date:selDate,time:selTime,picks:{...drawnPicks,[i]:t.id}})}
                  emptyText={exhausted?`${pool}ที่ว่างในคาบนี้ถูกจุ่มไปครบแล้วในภาคเรียนนี้ — กรุณาเลือกคาบอื่น`:`ไม่มี${pool}ที่ว่างในคาบนี้ — กรุณาเลือกคาบอื่น`}/>
              </div>
            );
          }
          return (
            <div key={i}>
              {seat.pick==="locked"&&<div style={{fontSize:12,color:"#B45309",marginBottom:8}}>⚠️ ยังไม่ได้กำหนด{seat.who==="exec"?"ผู้บริหารประจำกลุ่มสาระ":"หัวหน้ากลุ่มสาระ"}ของคุณ — กรุณาเลือกเอง หรือแจ้งผู้ดูแลระบบ</div>}
              <PersonPicker icon={icon} title={standard?title:`${no} ${title}`} max={1} showGroupFilter={seat.who==="other"||seat.who==="any"} noteOf={seat.who==="exec"?undefined:t1Note}
                people={manualPool(i)} selectedIds={chosen[i]?[chosen[i]]:[]} onChange={ids=>setPicks(p=>({...p,[i]:ids[0]||""}))}/>
            </div>
          );
        })}
        {committeeValid
          ? <div style={{display:"flex",alignItems:"center",gap:7,fontSize:12.5,color:"#065F46",background:"#D1FAE5",border:"1px solid #A7F3D0",padding:"9px 13px",borderRadius:8,marginTop:2}}>✅ เลือกกรรมการครบแล้ว กดยืนยันการจองได้เลย</div>
          : <div style={{display:"flex",alignItems:"center",gap:7,fontSize:12.5,color:"#92400E",background:"#FEF3C7",border:"1px solid #FDE68A",padding:"9px 13px",borderRadius:8,marginTop:2}}>⏳ ยังต้องเลือก: {missingCommittee.join(" และ ")}</div>
        }
        <div style={{display:"flex",justifyContent:"space-between",gap:10,marginTop:20,flexWrap:"wrap"}}>
          <button onClick={()=>setStep(3)} className="btn bx">← เปลี่ยนคาบ</button>
          <button onClick={submit} disabled={saving||!committeeValid} className="btn bg" style={{padding:"12px 22px",fontSize:15}}>📌 {saving?"กำลังบันทึก...":"ยืนยันการจอง"}</button>
        </div>
      </div>}

      <div className="card" style={{marginTop:24}}>
        <h3 style={{fontWeight:700,fontSize:16,color:"var(--P)",marginBottom:12}}>📌 รายการจองของคุณ (ที่ยังรอการนิเทศ)</h3>
        {myBookings.length === 0 ? (
          <p style={{color:"var(--TS)",fontSize:13}}>คุณยังไม่มีรายการจองที่รอการนิเทศ</p>
        ) : (
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {myBookings.map(b=>(
              <div key={b.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"12px 16px",background:"#F9FAFB",borderRadius:8,borderLeft:"4px solid var(--A)",flexWrap:"wrap"}}>
                <div>
                  <div style={{fontWeight:700,fontSize:14,color:"var(--P)"}}>{fmtDate(b.date)} — เวลา {b.time}</div>
                  <div style={{fontSize:13,color:"var(--T)",marginTop:4}}>{b.subject} ({b.classRoom})</div>
                  <div style={{fontSize:12,color:"#6B7280",marginTop:4}}>กรรมการ: {committeeNames(b)}</div>
                </div>
                {onDelete && (
                  <button onClick={()=>{if(window.confirm("คุณต้องการยกเลิกและลบรายการจองนี้ใช่หรือไม่?")) onDelete(b.id);}}
                    className="btn br" style={{padding:"8px 12px",fontSize:12,marginTop:8}}>🗑️ ลบและจองใหม่</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── ผู้ดูแลระบบ: เปลี่ยนกรรมการของรายการจอง ───
function CommitteeEditModal({booking,users,bookings,experts=[],onClose,onSave}){
  const seats=bookingSeats(booking), custom=!!booking.seats;
  const [ids,setIds]=useState(()=>seats.map((_,i)=>booking[SEAT_FIELDS[i][0]]||""));
  const [saving,setSaving]=useState(false);
  const [err,setErr]=useState("");
  const admins=users.filter(u=>isAdminUser(u)&&u.approved);
  const teachers=users.filter(u=>isTeacherUser(u)&&u.approved&&u.id!==booking.teacherId);
  const busy=id=>!!id&&userBusy(id,booking.date,booking.time,bookings,booking.id);
  const legacyLabels=["① ผู้บริหาร","② ครูกรรมการ (ในกลุ่มสาระ)","③ ครูกรรมการ (ต่างกลุ่มสาระ)"];
  const slots=seats.map((seat,i)=>({
    key:i, pick:seat.pick, val:ids[i], set:v=>setIds(p=>p.map((x,j)=>j===i?v:x)),
    label:custom?`${SEAT_MARK[i]} ${WHO[seat.who]}`:legacyLabels[i],
    list:seat.who==="exec"?admins:seat.who==="head"?[...teachers,...admins.filter(a=>!teachers.some(t=>t.id===a.id))]:teachers,
    old:booking[SEAT_FIELDS[i][0]]||"", oldName:booking[SEAT_FIELDS[i][1]],
  }));
  const name=id=>{ const u=users.find(x=>x.id===id); if(u) return u.displayName||""; const e=experts.find(x=>x.id===id); if(e) return extName(e); return slots.find(x=>x.old===id)?.oldName||""; };
  const changedSubmitted=slots.filter(x=>x.old&&x.old!==x.val&&booking.evals?.[x.old]?.submitted)
    .map(x=>name(x.old)||booking.evals?.[x.old]?.evaluatorName||x.old);
  const changed=slots.some(x=>(x.old||"")!==x.val);

  const save=async()=>{
    if(slots.some(x=>!x.val&&x.pick!=="staff")){setErr(`กรุณาเลือกกรรมการให้ครบ ${seats.length} ท่าน`);return;}
    const filled=ids.filter(Boolean);
    if(new Set(filled).size<filled.length){setErr("กรรมการแต่ละท่านต้องไม่ซ้ำกัน");return;}
    const b=slots.find(x=>x.val!==x.old&&busy(x.val));
    if(b){setErr(`${name(b.val)} มีภารกิจนิเทศในวัน-เวลาเดียวกันแล้ว`);return;}
    if(changedSubmitted.length&&!window.confirm(`ผลการประเมินของ ${changedSubmitted.join(", ")} จะถูกลบ เพราะไม่ได้เป็นกรรมการแล้ว\nยืนยันการเปลี่ยนกรรมการหรือไม่?`)) return;
    setSaving(true);
    try{
      const evals=Object.fromEntries(Object.entries(booking.evals||{}).filter(([id])=>filled.includes(id)));
      const data={};
      seats.forEach((_,i)=>{ const [idKey,nameKey]=SEAT_FIELDS[i]; data[idKey]=ids[i]; data[nameKey]=ids[i]?name(ids[i]):""; });
      await onSave({...booking,...data,
        ...(custom?{}:{
          teacher2Drawn:ids[2]===booking.teacher2Id?booking.teacher2Drawn!==false:false,
          // จำคนที่จุ่มได้เดิมไว้ แม้แอดมินเปลี่ยนกรรมการ → ยังนับว่าถูกจุ่มแล้วในภาคเรียนนี้
          drawnId:booking.drawnId||(booking.teacher2Drawn!==false?booking.teacher2Id:"")||""}),
        evals,committeeEditedAt:new Date().toISOString()});
      onClose();
    }catch{ setErr("บันทึกไม่สำเร็จ กรุณาลองใหม่"); setSaving(false); }
  };

  return (
    <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(30,58,138,.28)",backdropFilter:"blur(4px)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center",padding:16,animation:"fadeUp .2s ease-out"}}>
      <div onClick={e=>e.stopPropagation()} style={{background:"var(--W)",borderRadius:18,maxWidth:520,width:"100%",maxHeight:"88vh",overflow:"auto",boxShadow:"0 24px 64px rgba(30,58,138,.22)"}}>
        <div style={{background:"linear-gradient(135deg,#1E3A8A 0%,#1E2F6B 100%)",color:"#fff",padding:"18px 22px",borderRadius:"18px 18px 0 0",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
          <div>
            <div style={{fontWeight:700,fontSize:16}}>✏️ เปลี่ยนกรรมการ</div>
            <div style={{fontSize:12,opacity:.85}}>{booking.teacherName} · {booking.subject} · {fmtDate(booking.date)} {booking.time}</div>
          </div>
          <button onClick={onClose} aria-label="ปิด" style={{background:"rgba(255,255,255,.15)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",fontSize:18,cursor:"pointer",lineHeight:1,borderRadius:8,padding:"4px 11px"}}>✕</button>
        </div>
        <div style={{padding:20}}>
          {slots.map(x=>{
            const others=slots.filter(o=>o.key!==x.key).map(o=>o.val).filter(Boolean);
            const submitted=x.old&&booking.evals?.[x.old]?.submitted;
            return (
              <div key={x.key} className="frow">
                <label className="flbl">{x.label} {submitted&&x.val===x.old&&<span style={{color:"var(--G)"}}>· ประเมินแล้ว</span>}</label>
                <select className="inp" value={x.val} onChange={e=>{x.set(e.target.value);setErr("");}}>
                  <option value="">- เลือก -</option>
                  {x.list.filter(u=>!others.includes(u.id)).map(u=>{
                    const isBusy=u.id!==x.old&&busy(u.id);
                    return <option key={u.id} value={u.id} disabled={isBusy}>
                      {u.displayName}{u.subjectGroup?` (${u.subjectGroup})`:""}{isBusy?" — ติดนิเทศเวลานี้":""}
                    </option>;
                  })}
                  {(experts.length>0||isExtId(x.old))&&(
                    <optgroup label="🎓 ผู้ทรงคุณวุฒิ (บุคคลภายนอก)">
                      {experts.filter(e=>!others.includes(e.id)).map(e=>{
                        const isBusy=e.id!==x.old&&busy(e.id);
                        return <option key={e.id} value={e.id} disabled={isBusy}>{e.name}{e.position?` — ${e.position}`:""}{isBusy?" — ติดนิเทศเวลานี้":""}</option>;
                      })}
                      {isExtId(x.old)&&!experts.some(e=>e.id===x.old)&&!others.includes(x.old)&&<option value={x.old}>{x.oldName}</option>}
                    </optgroup>
                  )}
                </select>
              </div>
            );
          })}
          {experts.length>0
            ? <div style={{fontSize:12,color:"#6D28D9",background:"#F5F3FF",border:"1px solid #DDD6FE",padding:"8px 12px",borderRadius:8,marginBottom:12}}>🎓 เลือกผู้ทรงคุณวุฒิแทนกรรมการท่านใดก็ได้ (อยู่ท้ายรายชื่อ) — ผู้ดูแลระบบกรอกคะแนนแทนได้ที่เมนู "ประเมิน"</div>
            : <div style={{fontSize:12,color:"var(--TS)",marginBottom:12}}>🎓 ต้องการใส่ผู้ทรงคุณวุฒิ (บุคคลภายนอก)? เพิ่มรายชื่อได้ที่ ตั้งค่า &gt; ผู้ทรงคุณวุฒิ</div>}
          {changedSubmitted.length>0&&<div style={{fontSize:12.5,color:"#92400E",background:"#FEF3C7",border:"1px solid #FDE68A",padding:"9px 12px",borderRadius:8,marginBottom:12}}>⚠️ ผลการประเมินของ {changedSubmitted.join(", ")} จะถูกลบเมื่อบันทึก</div>}
          {err&&<div style={{color:"var(--R)",fontWeight:700,fontSize:13,marginBottom:12}}>{err}</div>}
          <div style={{display:"flex",gap:10,justifyContent:"flex-end"}}>
            <button onClick={onClose} className="btn bx">ยกเลิก</button>
            <button onClick={save} disabled={saving||!changed} className="btn bp">💾 {saving?"กำลังบันทึก...":"บันทึกการเปลี่ยนแปลง"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  ผู้ดูแลระบบลงตารางนิเทศให้ครู (กำหนดกรรมการเองครบ 3 ท่าน)
// ═══════════════════════════════════════════════
function AdminBookingModal({users,bookings,settings,blockedDates=[],tt,onClose,onSave}){
  const [teacherId,setTeacherId]=useState("");
  const [subject,setSubject]=useState("");
  const [grade,setGrade]=useState("");
  const [roomNum,setRoomNum]=useState("");
  const [physRoom,setPhysRoom]=useState("");
  const [date,setDate]=useState("");
  const [time,setTime]=useState("");
  const [c,setC]=useState({});
  const [err,setErr]=useState("");
  const [saving,setSaving]=useState(false);

  const experts=settings.externalExperts||[];
  const approved=users.filter(u=>u.approved);
  const teachers=approved.filter(isTeacherUser).sort((a,b)=>(a.displayName||"").localeCompare(b.displayName||"","th"));
  const admins=approved.filter(isAdminUser);
  const teacher=users.find(u=>u.id===teacherId)||null;
  const seats=seatsOf(settings), standard=isDefaultSeats(seats);
  const lockedFor=seat=>!teacher||seat.pick!=="locked" ? null
    : seat.who==="exec" ? lockedSupervisorFor(teacher,admins,settings)
    : approved.find(u=>u.id===settings.groupHeads?.[supervisorKeyOf(teacher)]&&u.id!==teacher.id)||null;
  const lockedPeople=seats.map(lockedFor);
  // ตำแหน่งที่ระบบล็อก: ถ้ายังไม่ได้เลือกเอง ใส่คนที่โรงเรียนกำหนดไว้ให้อัตโนมัติ
  const ids=seats.map((_,i)=>c[i]??(lockedPeople[i]?.id||""));
  const blk=blockedMap(blockedDates);
  const slotChosen=!!(date&&time);
  const busy=id=>slotChosen&&!!id&&userBusy(id,date,time,bookings);
  const nameOf=id=>{ const u=users.find(x=>x.id===id); if(u) return u.displayName||""; const e=experts.find(x=>x.id===id); return e?extName(e):""; };
  const teachNote=id=>{ if(!slotChosen) return ""; const u=users.find(x=>x.id===id); if(!u) return ""; const v=teachingAt(u,date,time,tt); return v===true?" · มีคาบสอน":v===false?" · ว่าง":""; };
  const teacherBusy=teacherId&&slotChosen&&userBusy(teacherId,date,time,bookings);

  const stdLabels=["① กรรมการท่านที่ 1 (ผู้บริหาร)","② กรรมการท่านที่ 2 (ครูในกลุ่มสาระ)","③ กรรมการท่านที่ 3 (ครูต่างกลุ่มสาระ)"];
  const adminsFirst=[...admins,...teachers.filter(t=>!isAdminUser(t))];
  const slots=seats.map((seat,i)=>({
    key:i, who:seat.who, pick:seat.pick,
    label:standard?stdLabels[i]:`${SEAT_MARK[i]} กรรมการท่านที่ ${i+1} (${WHO[seat.who]})`,
    people:seat.who==="exec"||seat.who==="head"?adminsFirst:teachers,
  }));
  const sortFor=(who,list)=>{
    if(!teacher||who==="exec"||who==="any") return list;
    const same=who!=="other";   // ครูกลุ่มเดียวกันขึ้นก่อน ยกเว้นตำแหน่งครูต่างกลุ่มสาระ
    return [...list].sort((a,b)=>((a.subjectGroup===teacher.subjectGroup)===same?0:1)-((b.subjectGroup===teacher.subjectGroup)===same?0:1));
  };

  const save=async()=>{
    setErr("");
    if(!teacher){setErr("กรุณาเลือกครูผู้รับการนิเทศ");return;}
    if(!subject.trim()||!grade||!roomNum||!physRoom.trim()){setErr("กรุณากรอกรายวิชา ระดับชั้น ห้องเรียน และห้องที่สอนให้ครบ");return;}
    if(!date||!time){setErr("กรุณาเลือกวันและคาบ");return;}
    if(teacherBusy){setErr(`${teacher.displayName} มีรายการนิเทศ (หรือเป็นกรรมการ) ในวัน-คาบนี้แล้ว`);return;}
    if(slots.some((x,i)=>!ids[i]&&x.pick!=="staff")){setErr(`กรุณาเลือกกรรมการให้ครบ ${seats.length} ท่าน`);return;}
    const filled=ids.filter(Boolean);
    if(new Set(filled).size<filled.length){setErr("กรรมการแต่ละท่านต้องไม่ซ้ำกัน");return;}
    if(filled.includes(teacherId)){setErr("ครูผู้รับการนิเทศเป็นกรรมการของตนเองไม่ได้");return;}
    const b=filled.find(busy);
    if(b){setErr(`${nameOf(b)} มีภารกิจนิเทศในวัน-คาบนี้แล้ว`);return;}
    const warn=[];
    if(!isSchoolDay(date)) warn.push("วันที่เลือกเป็นวันเสาร์-อาทิตย์");
    if(date in blk) warn.push(`วันที่เลือกเป็นวันปิดทำการ${blk[date]?` (${blk[date]})`:""}`);
    if(teachingAt(teacher,date,time,tt)===false) warn.push(`${teacher.displayName} ไม่มีคาบสอนในคาบนี้ตามตารางสอน`);
    if(warn.length&&!window.confirm(`⚠️ ${warn.join("\n⚠️ ")}\n\nยืนยันลงตารางหรือไม่?`)) return;
    setSaving(true);
    try{
      await onSave({
        id:uid(),teacherId,teacherName:teacher.displayName,teacherEmail:teacher.email||"",
        subjectGroup:teacher.subjectGroup||"",
        subject:subject.trim(),classRoom:`${grade}/${roomNum} (ห้อง ${physRoom.trim()})`,
        ...seatData(seats,ids,nameOf),teacher2Drawn:false,
        date,time,evals:{},createdAt:new Date().toISOString(),createdByAdmin:true,
      });
      onClose(`✅ ลงตารางนิเทศให้ ${teacher.displayName} — ${fmtDate(date)} ${time.replace("\n"," ")} เรียบร้อยแล้ว`);
    }catch{ setErr("บันทึกไม่สำเร็จ กรุณาลองใหม่"); setSaving(false); }
  };

  const sec={fontWeight:700,fontSize:13.5,color:"var(--P)",margin:"6px 0 10px",paddingBottom:6,borderBottom:"1px solid var(--BD)"};
  return (
    <div onClick={()=>onClose()} style={{position:"fixed",inset:0,background:"rgba(30,58,138,.28)",backdropFilter:"blur(4px)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center",padding:12,animation:"fadeUp .2s ease-out"}}>
      <div onClick={e=>e.stopPropagation()} role="dialog" aria-label="ลงตารางนิเทศให้ครู" style={{background:"var(--W)",borderRadius:18,maxWidth:620,width:"100%",maxHeight:"92vh",overflow:"auto",boxShadow:"0 24px 64px rgba(30,58,138,.22)"}}>
        <div style={{position:"sticky",top:0,zIndex:1,background:"linear-gradient(135deg,#1E3A8A 0%,#1E2F6B 100%)",color:"#fff",padding:"16px 20px",borderRadius:"18px 18px 0 0",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
          <div>
            <div style={{fontWeight:700,fontSize:16}}>➕ ลงตารางนิเทศให้ครู</div>
            <div style={{fontSize:12,opacity:.85}}>ผู้ดูแลระบบกำหนดวัน คาบ และกรรมการเองครบ {seats.length} ท่าน (ไม่ใช้กล่องจุ่ม)</div>
          </div>
          <button onClick={()=>onClose()} aria-label="ปิด" style={{background:"rgba(255,255,255,.15)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",fontSize:18,cursor:"pointer",lineHeight:1,borderRadius:8,padding:"4px 11px"}}>✕</button>
        </div>
        <div style={{padding:20}}>
          <div style={sec}>👩‍🏫 ครูผู้รับการนิเทศ และรายวิชา</div>
          <div className="frow">
            <label className="flbl">ครูผู้รับการนิเทศ *</label>
            <select className="inp" value={teacherId} onChange={e=>{setTeacherId(e.target.value);setC(p=>Object.fromEntries(Object.entries(p).filter(([i])=>seats[i]?.pick!=="locked")));setErr("");}}>
              <option value="">- เลือกครู -</option>
              {teachers.map(t=><option key={t.id} value={t.id}>{t.displayName}{t.subjectGroup?` (${groupLabel(t)})`:""}</option>)}
            </select>
          </div>
          <div className="frow">
            <label className="flbl">รายวิชา *</label>
            <input className="inp" value={subject} onChange={e=>setSubject(e.target.value)} placeholder="เช่น คณิตศาสตร์พื้นฐาน ค23101"/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(150px,100%),1fr))",gap:"0 12px"}}>
            <div className="frow">
              <label className="flbl">ระดับชั้น *</label>
              <select className="inp" value={grade} onChange={e=>{setGrade(e.target.value);setRoomNum("");}}>
                <option value="">- เลือก -</option>
                {CLASS_LEVELS.map(l=><option key={l.name} value={l.name}>{l.name}</option>)}
              </select>
            </div>
            <div className="frow">
              <label className="flbl">ห้องเรียน *</label>
              <select className="inp" value={roomNum} onChange={e=>setRoomNum(e.target.value)} disabled={!grade}>
                <option value="">- เลือก -</option>
                {roomsOf(grade).map(r=><option key={r} value={r}>/{r}</option>)}
              </select>
            </div>
            <div className="frow">
              <label className="flbl">ห้องที่สอน *</label>
              <input className="inp" value={physRoom} onChange={e=>setPhysRoom(e.target.value)} placeholder="เช่น 324"/>
            </div>
          </div>

          <div style={sec}>📅 วันและคาบ</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(200px,100%),1fr))",gap:"0 12px"}}>
            <div className="frow">
              <label className="flbl">วันที่ *</label>
              <input type="date" className="inp" value={date} onChange={e=>{setDate(e.target.value);setErr("");}}/>
            </div>
            <div className="frow">
              <label className="flbl">คาบ *</label>
              <select className="inp" value={time} onChange={e=>{setTime(e.target.value);setErr("");}}>
                <option value="">- เลือกคาบ -</option>
                {TIME_SLOTS.map(t=>{
                  const tb=teacherId&&date&&userBusy(teacherId,date,t,bookings);
                  const teach=teacher&&date?teachingAt(teacher,date,t,tt):null;
                  return <option key={t} value={t} disabled={!!tb}>{t.replace("\n"," ")}{tb?" — ครูติดนิเทศ":teach===true?" — 📘 มีคาบสอน":""}</option>;
                })}
              </select>
            </div>
          </div>
          {date&&(date in blk)&&<div style={{fontSize:12.5,color:"#991B1B",background:"#FEF2F2",border:"1px solid #FECACA",borderRadius:8,padding:"7px 11px",marginBottom:12}}>🚫 วันปิดทำการ{blk[date]?`: ${blk[date]}`:""} — ลงตารางได้ แต่ระบบจะถามยืนยัน</div>}
          {date&&!isSchoolDay(date)&&<div style={{fontSize:12.5,color:"#92400E",background:"#FFFBEB",border:"1px solid #FDE68A",borderRadius:8,padding:"7px 11px",marginBottom:12}}>⚠️ วันเสาร์-อาทิตย์</div>}

          <div style={sec}>👥 คณะกรรมการ {seats.length} ท่าน</div>
          {slots.map(x=>{
            const others=ids.filter((id,j)=>j!==x.key&&id);
            const val=ids[x.key];
            const people=sortFor(x.who,x.people).filter(u=>u.id!==teacherId&&!others.includes(u.id));
            return (
              <div key={x.key} className="frow">
                <label className="flbl">{x.label}{x.pick==="staff"?"":" *"}{lockedPeople[x.key]&&c[x.key]===undefined&&<span style={{color:"var(--TS)",fontWeight:500}}> · ใส่{x.who==="exec"?"ผู้บริหารประจำกลุ่มสาระ":"หัวหน้ากลุ่มสาระ"}ให้อัตโนมัติ (เปลี่ยนได้)</span>}</label>
                <select className="inp" value={val} onChange={e=>{const v=e.target.value; setC(p=>({...p,[x.key]:v})); setErr("");}}>
                  <option value="">- เลือก -</option>
                  {people.map(u=>{
                    const b=busy(u.id);
                    return <option key={u.id} value={u.id} disabled={b}>{u.displayName}{u.subjectGroup?` (${u.subjectGroup})`:isAdminUser(u)?" (ผู้บริหาร)":""}{b?" — ติดนิเทศเวลานี้":teachNote(u.id)}</option>;
                  })}
                  {experts.length>0&&(
                    <optgroup label="🎓 ผู้ทรงคุณวุฒิ (บุคคลภายนอก)">
                      {experts.filter(e=>!others.includes(e.id)).map(e=>{
                        const b=busy(e.id);
                        return <option key={e.id} value={e.id} disabled={b}>{e.name}{e.position?` — ${e.position}`:""}{b?" — ติดนิเทศเวลานี้":""}</option>;
                      })}
                    </optgroup>
                  )}
                </select>
              </div>
            );
          })}
          {experts.length===0&&<div style={{fontSize:12,color:"#6D28D9",background:"#F5F3FF",border:"1px solid #DDD6FE",borderRadius:8,padding:"7px 11px",marginBottom:12}}>🎓 ยังไม่มีรายชื่อผู้ทรงคุณวุฒิ — เพิ่มได้ที่ ตั้งค่า &gt; 🎓 ผู้ทรงคุณวุฒิ แล้วจะขึ้นท้ายรายชื่อกรรมการทุกช่อง</div>}
          {!slotChosen&&<div style={{fontSize:12,color:"var(--TS)",marginTop:-6,marginBottom:12}}>💡 เลือกวันและคาบก่อน ระบบจะบอกว่าใครติดนิเทศ / มีคาบสอน</div>}
          {err&&<div role="alert" style={{color:"var(--R)",fontWeight:700,fontSize:13,marginBottom:12}}>⚠️ {err}</div>}
          <div style={{display:"flex",gap:10,justifyContent:"flex-end",flexWrap:"wrap"}}>
            <button onClick={()=>onClose()} className="btn bx">ยกเลิก</button>
            <button onClick={save} disabled={saving} className="btn bp">💾 {saving?"กำลังบันทึก...":"บันทึกลงตาราง"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SummaryPage({currentUser,bookings,allBookings,structure,users,settings,term,termPicker,onUpdate,onDelete,blockedDates=[],tt}){
  const canManage = hasRole(currentUser,"sysadmin")&&!!onUpdate&&!!onDelete;
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [addMsg, setAddMsg] = useState("");
  const removeBooking = async b => {
    const n=submittedCount(b);
    const warn = n>0 ? `\n⚠️ รายการนี้มีผลการประเมินแล้ว ${n} ท่าน ผลการประเมินจะถูกลบไปด้วย` : "";
    if(!window.confirm(`ลบรายการนิเทศของ ${b.teacherName}\n${b.subject} · ${fmtDate(b.date)} ${b.time}${warn}\n\nการลบไม่สามารถกู้คืนได้ ยืนยันหรือไม่?`)) return;
    try{ await onDelete(b.id); }catch{ window.alert("ลบไม่สำเร็จ กรุณาลองใหม่"); }
  };
  const isTeacherView = currentUser.role==="teacher";
  const mineOrAll = isTeacherView ? bookings.filter(b=>b.teacherId===currentUser.id) : bookings;
  // ตัวกรอง (ผู้บริหาร/ผู้ดูแลระบบ): กลุ่มสาระ · สถานะ · ค้นหา
  const [groupF, setGroupF] = useState("");
  const [statusF, setStatusF] = useState("");
  const [q, setQ] = useState("");
  const groupOfB = b => b.subjectGroup || users.find(u=>u.id===b.teacherId)?.subjectGroup || "ไม่ระบุกลุ่มสาระ";
  const groupCounts = {};
  mineOrAll.forEach(b=>{ const g=groupOfB(b); groupCounts[g]=(groupCounts[g]||0)+1; });
  const groupList = [...SUBJECT_GROUPS.filter(g=>groupCounts[g]), ...Object.keys(groupCounts).filter(g=>!SUBJECT_GROUPS.includes(g))];
  const qq = q.trim().toLowerCase();
  const visible = isTeacherView ? mineOrAll : mineOrAll.filter(b=>
    (!groupF||groupOfB(b)===groupF) &&
    (!statusF||(statusF==="done"?isFullyEval(b):!isFullyEval(b))) &&
    (!qq||[b.teacherName,b.subject,b.classRoom,b.adminName,b.teacher1Name,b.teacher2Name,b.member4Name,b.member5Name].some(x=>(x||"").toLowerCase().includes(qq)))
  );
  const [sortConfig,setSortConfig]=useState({key:"date",direction:"asc"});
  const handleSort=(key)=>{
    setSortConfig(prev=>prev.key===key?{key,direction:prev.direction==="asc"?"desc":"asc"}:{key,direction:"asc"});
  };
  const sortValue=(b,key)=>{
    switch(key){
      case "teacherName": return b.teacherName||"";
      case "subject": return b.subject||"";
      case "classRoom": return b.classRoom||"";
      case "date": return b.date||"";
      case "time": return b.time||"";
      case "status": { const total=seatCount(b)||1; return isFullyEval(b)?1:submittedCount(b)/total; }
      case "score": { const sc=calcAvgScore(b,structure); return sc?sc.avgPct:-1; }
      default: return "";
    }
  };
  const sorted=[...visible].sort((a,b)=>{
    const {key,direction}=sortConfig;
    const va=sortValue(a,key), vb=sortValue(b,key);
    let cmp=typeof va==="string"?va.localeCompare(vb,"th"):va-vb;
    if(cmp===0&&key==="date") cmp=a.time.localeCompare(b.time);
    return direction==="asc"?cmp:-cmp;
  });
  const [detail, setDetail] = useState(null);
    const exportExcel = () => {
    const isTeacher = currentUser.role === "teacher";
    const BOM = "﻿";

    const dimNames = structure.flatMap(d => d.items.map(i => i.name));
    const custom = sorted.some(b=>b.seats);

    const headers = isTeacher
      ? ["ลำดับ","วิชา","ระดับชั้น/ห้อง","วันที่","คาบ","สถานะ","คะแนนเฉลี่ย","ร้อยละ","ระดับ","จุดเด่น","จุดที่ควรพัฒนา"]
      : ["ลำดับ","ชื่อ-สกุลครู","กลุ่มสาระ","วิชา","ระดับชั้น/ห้อง","วันที่","คาบ",...(custom?["กรรมการท่านที่ 1","กรรมการท่านที่ 2","กรรมการท่านที่ 3","กรรมการท่านที่ 4","กรรมการท่านที่ 5"]:["ผู้บริหาร","กรรมการ 1","กรรมการ 2"]),"สถานะ",...dimNames,"คะแนนรวม","คะแนนเต็ม","ร้อยละ","ระดับ","จุดเด่นรวม","จุดที่ควรพัฒนารวม"];

    const rows = sorted.map((b, idx) => {
      const sc = calcAvgScore(b, structure);
      const statusLabel = isFullyEval(b) ? "ประเมินครบแล้ว" : `รอประเมิน (${submittedCount(b)}/${seatCount(b)})`;
      const grade = sc ? gradeOf(sc.avgPct).label : "";
      const allStrengths = evalIds(b).map(eid => b.evals?.[eid]?.strengthComments).filter(Boolean).join(" | ");
      const allImprove = evalIds(b).map(eid => b.evals?.[eid]?.improveComments).filter(Boolean).join(" | ");

      if (isTeacher) {
        return [
          idx + 1, b.subject, b.classRoom, b.date, b.time,
          statusLabel, sc ? sc.avgTotal : "", sc ? sc.avgPct : "", grade, allStrengths, allImprove
        ];
      }

      const dimScores = structure.flatMap(d =>
        d.items.map(i => {
          if (!sc) return "";
          let total = 0, count = 0;
          evalIds(b).forEach(eid => {
            const ev = b.evals?.[eid];
            if (ev?.submitted) { total += ev.scores?.[i.id] || 0; count++; }
          });
          return count > 0 ? (total / count).toFixed(1) : "";
        })
      );

      return [
        idx + 1, b.teacherName, b.subjectGroup || "", b.subject, b.classRoom, b.date, b.time,
        b.adminName, b.teacher1Name, b.teacher2Name, ...(custom?[b.member4Name||"", b.member5Name||""]:[]),
        statusLabel, ...dimScores,
        sc ? sc.avgTotal : "", sc ? sc.maxTotal : "", sc ? sc.avgPct : "", grade, allStrengths, allImprove
      ];
    });

    const csvContent = BOM + [headers, ...rows]
      .map(row => row.map(cell => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\r\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `สรุปผลนิเทศ_${settings.schoolName}_${term?`ภาค${term.term}-${term.year}_`:""}${new Date().toLocaleDateString("th-TH").replace(/\//g,"-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printReport = (b) => {
    const sc = calcAvgScore(b, structure);
    const win = window.open("", "_blank");
    const isTeacher = currentUser.role === "teacher";

     const evalRows = evalIds(b).map((eid) => {
      const ev = b.evals?.[eid];
      const u  = users.find(u => u.id === eid);
      const res = calcOneEval(ev, structure);
      if (isTeacher) {
  return `<tr>
    <td style="font-size:9pt;color:#065F46;padding:6px 8px">${ev?.strengthComments || "<em style='color:#9CA3AF'>—</em>"}</td>
    <td style="font-size:9pt;color:#92400E;padding:6px 8px">${ev?.improveComments || "<em style='color:#9CA3AF'>—</em>"}</td>
  </tr>`;
}
      return `<tr>
        <td>${u?.displayName || eid}</td>
        <td style="text-align:center">${ROLES[u?.role] || ""}</td>
        <td style="text-align:center">${res ? res.total + "/" + res.maxTotal : "—"}</td>
        <td style="text-align:center;font-weight:700;color:${res ? gradeOf(res.pct).color : "#999"}">${res ? res.pct + "%" : "—"}</td>
        <td style="font-size:9pt;color:#065F46">${ev?.strengthComments || "<em style='color:#9CA3AF'>—</em>"}</td>
        <td style="font-size:9pt;color:#92400E">${ev?.improveComments || "<em style='color:#9CA3AF'>—</em>"}</td>
      </tr>`;
    }).join("");

    const dimRows = sc ? itemRowsOf(b, structure).map(d => {
      const pct = d.pct;
      const g = gradeOf(pct);
      return `<tr>
        <td style="text-align:center">${d.no}</td>
        <td style="text-align:left">${d.name}</td>
        <td style="text-align:center">${d.score}/${d.max}</td>
        <td style="text-align:center;font-weight:700;color:${g.color}">${pct}%</td>
        <td style="padding:4px 8px">
          <div style="background:#E5E7EB;border-radius:4px;height:7px;overflow:hidden">
            <div style="width:${pct}%;height:100%;background:${g.color};border-radius:4px"></div>
          </div>
        </td>
      </tr>`;
    }).join("") : "";

    const logoHtml = settings.logo
      ? `<img src="${settings.logo}" style="width:52px;height:52px;border-radius:8px;object-fit:cover" />`
      : `<div style="width:52px;height:52px;border-radius:8px;background:#EEF2FF;display:flex;align-items:center;justify-content:center;font-size:28px">🏫</div>`;
    const grade = sc ? gradeOf(sc.avgPct) : null;

    win.document.write(`<!DOCTYPE html><html><head>
    <meta charset="utf-8"><title>รายงานนิเทศ — ${b.teacherName}</title>
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Noto+Serif+Thai:wght@300;400;500;600;700;800;900&display=swap');
      @page{ size:A4 portrait; margin:12mm 14mm; }
      *{ box-sizing:border-box; margin:0; padding:0; }
      body{ font-family:'Noto Serif Thai', serif; color:#1F2937; font-size:10pt; line-height:1.45; }
      .hdr{ display:flex; align-items:center; gap:12px; padding-bottom:8px; border-bottom:2.5px solid #1E3A8A; margin-bottom:10px; }
      .hdr-text h1{ font-size:14pt; font-weight:800; color:#1E3A8A; }
      .hdr-text p{ font-size:9pt; color:#6B7280; margin-top:1px; }
      .info-grid{ display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; margin-bottom:10px; }
      .info-item{ background:#F8FAFF; border:1px solid #E0E7FF; border-radius:7px; padding:5px 10px; }
      .info-lbl{ font-size:8pt; color:#6B7280; }
      .info-val{ font-size:9.5pt; font-weight:700; color:#1F2937; }
      .sec{ font-size:10pt; font-weight:700; color:#1E3A8A; margin:9px 0 5px; padding-bottom:3px; border-bottom:1.5px solid #BFDBFE; }
      table{ width:100%; border-collapse:collapse; font-size:9pt; }
      th{ background:#1E3A8A; color:#fff; padding:5px 8px; font-weight:700; }
      td{ padding:4px 8px; border-bottom:1px solid #E5E7EB; vertical-align:middle; }
      tr:nth-child(even) td{ background:#F8FAFF; }
      .footer{ margin-top:10px; font-size:8pt; color:#9CA3AF; border-top:1px solid #E5E7EB; padding-top:6px; display:flex; justify-content:space-between; }
    </style>
    </head><body>
    <div class="hdr">
      ${logoHtml}
      <div class="hdr-text">
        <h1>รายงานผลการนิเทศการสอน</h1>
        <p>${settings.schoolName} · พิมพ์วันที่ ${new Date().toLocaleDateString("th-TH",{year:"numeric",month:"long",day:"numeric"})}</p>
      </div>
      ${(grade) ? `<div style="margin-left:auto;text-align:center">
        <div style="font-size:34pt;font-weight:800;color:#1E3A8A">${sc.avgPct}%</div>
        <div style="font-size:9pt;color:#6B7280">${sc.avgTotal}/${sc.maxTotal} คะแนน</div>
        <span style="display:inline-block;padding:3px 12px;border-radius:20px;font-weight:700;background:${grade.bg};color:${grade.color}">${grade.label}</span>
      </div>` : ""}
    </div>
    <div class="info-grid">
      <div class="info-item"><div class="info-lbl">ชื่อ-สกุลครู</div><div class="info-val">${b.teacherName}</div></div>
      <div class="info-item"><div class="info-lbl">รายวิชา</div><div class="info-val">${b.subject}</div></div>
      <div class="info-item"><div class="info-lbl">ระดับชั้น / ห้อง</div><div class="info-val">${b.classRoom}</div></div>
      <div class="info-item"><div class="info-lbl">วันที่นิเทศ</div><div class="info-val">${fmtDate(b.date)}</div></div>
      <div class="info-item"><div class="info-lbl">คาบเรียน</div><div class="info-val">${b.time}</div></div>
${!isTeacher ? (b.seats ? `<div class="info-item" style="grid-column:span 3"><div class="info-lbl">คณะกรรมการ</div><div class="info-val">${committeeNames(b)}</div></div>` : `
<div class="info-item"><div class="info-lbl">ผู้บริหาร</div><div class="info-val">${b.adminName}</div></div>
<div class="info-item" style="grid-column:span 2"><div class="info-lbl">ครูกรรมการ</div><div class="info-val">${b.teacher1Name} | ${b.teacher2Name}</div></div>
`) : ""}      <div class="info-item"><div class="info-lbl">สถานะ</div><div class="info-val" style="color:#065F46">✅ ประเมินครบแล้ว (${sc?.count || 0} คน)</div></div>
    </div>
    <!-- คะแนนรายด้าน (ครูเห็นได้ แต่ไม่เห็นชื่อกรรมการ) -->
    <div class="sec">ผลการประเมินรายข้อ</div>
    <table>
      <thead><tr>
        <th style="width:36px">ข้อ</th>
        <th style="text-align:left">รายการประเมิน</th>
        <th style="width:70px">คะแนน</th>
        <th style="width:55px">ร้อยละ</th>
        <th style="width:120px">กราฟ</th>
      </tr></thead>
      <tbody>${dimRows}</tbody>
    </table>

    <!-- ข้อเสนอแนะ: ครูไม่เห็นชื่อ, admin เห็นทุกอย่าง -->
    ${!isTeacher ? `
    <div class="sec">ผลการประเมินรายกรรมการ</div>
    <table>
      <thead><tr>
        <th style="text-align:left">ชื่อ-สกุล</th>
        <th style="width:80px;text-align:center">ตำแหน่ง</th>
        <th style="width:70px;text-align:center">คะแนน</th>
        <th style="width:55px;text-align:center">ร้อยละ</th>
        <th style="width:140px">จุดเด่น</th>
        <th style="width:140px">จุดที่ควรพัฒนา</th>
            </tr></thead>
      <tbody>${evalRows}</tbody>
    </table>
    ` : `
    <div class="sec">💬 ข้อเสนอแนะจากคณะกรรมการ</div>
    <table>
      <thead><tr>
  <th style="text-align:left">⭐ จุดเด่น</th>
  <th style="text-align:left">🔧 จุดที่ควรพัฒนา</th>
</tr></thead>
      <tbody>${evalRows}</tbody>
    </table>
    `}
    <div class="footer">
      <span>${settings.schoolName} · ระบบนิเทศการสอน</span>
      <span>พิมพ์อัตโนมัติ · เอกสารนี้ไม่ต้องลงนาม</span>
    </div>
    <script>window.onload=()=>{ setTimeout(()=>window.print(), 600); }</script>
    </body></html>`);
    win.document.close();
  };

  return(
    <div>
      <PageHeader icon="📊" title={isTeacherView?"ผลการนิเทศของฉัน":"สรุปผลการนิเทศทั้งหมด"} subtitle={`${term?termLabel(term)+" · ":""}ทั้งหมด ${mineOrAll.length} รายการ | ประเมินครบ ${mineOrAll.filter(isFullyEval).length} รายการ`}
        right={<div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          {termPicker}
          {canManage&&<button onClick={()=>{setAdding(true);setAddMsg("");}} className="btn"
            style={{padding:"8px 14px",fontSize:13,background:"#FCD34D",color:"#422006",boxShadow:"0 4px 12px -4px rgba(2,6,23,.35)"}}>➕ ลงตารางให้ครู</button>}
          {sorted.length>0&&<button onClick={exportExcel} className="btn" title={(groupF||statusF||q)?"ส่งออกเฉพาะรายการที่กรองอยู่":"ส่งออกทั้งหมด"}
            style={{padding:"8px 14px",fontSize:13,background:"#fff",color:"#1E3A8A",boxShadow:"0 4px 12px -4px rgba(2,6,23,.35)"}}>📥 ส่งออก Excel{(groupF||statusF||q)?` (${sorted.length})`:""}</button>}
        </div>}/>
      {addMsg&&<div role="status" style={{padding:"12px 16px",borderRadius:9,marginBottom:16,fontWeight:600,fontSize:14,background:"#D1FAE5",color:"#065F46",border:"1.5px solid #A7F3D0"}}>{addMsg}</div>}
      {!isTeacherView&&(
        <div className="card" style={{padding:"14px 16px",marginBottom:14}}>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10}}>
            {[["",`ทุกกลุ่มสาระ (${mineOrAll.length})`],...groupList.map(g=>[g,`${g} (${groupCounts[g]})`])].map(([g,lb])=>{
              const on=groupF===g;
              return <button key={g||"all"} onClick={()=>setGroupF(g)} style={{padding:"5px 12px",borderRadius:99,border:`1.5px solid ${on?"#2563EB":"var(--BD)"}`,background:on?"var(--grad)":"#fff",color:on?"#fff":"#334155",fontSize:12.5,fontWeight:on?700:500,cursor:"pointer",whiteSpace:"nowrap"}}>{lb}</button>;
            })}
          </div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
            <input className="inp" value={q} onChange={e=>setQ(e.target.value)} placeholder="🔍 ค้นหาชื่อครู วิชา ห้อง หรือกรรมการ" style={{flex:"1 1 240px",width:"auto"}}/>
            <select className="inp" value={statusF} onChange={e=>setStatusF(e.target.value)} style={{flex:"0 1 190px",width:"auto"}}>
              <option value="">ทุกสถานะ</option>
              <option value="done">✅ ประเมินครบแล้ว</option>
              <option value="pending">⏳ ยังประเมินไม่ครบ</option>
            </select>
            {(groupF||statusF||q)&&<button className="btn bx" onClick={()=>{setGroupF("");setStatusF("");setQ("");}} style={{padding:"8px 14px",fontSize:12.5}}>ล้างตัวกรอง</button>}
            <span style={{fontSize:12.5,color:"var(--TS)",marginLeft:"auto"}}>แสดง {sorted.length} จาก {mineOrAll.length} รายการ</span>
          </div>
        </div>
      )}
      <div className="card" style={{padding:0,overflow:"hidden"}}>
        <div className="scroll-fade" style={{overflowX:"auto"}}>
          <table className="rtable" style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead><tr style={{background:"var(--grad)",color:"#fff"}}>
              {(currentUser.role==="teacher"
                ? [["#",null],["วิชา","subject"],["ชั้น","classRoom"],["วันที่","date"],["เวลา","time"],["สถานะ","status"],["",null]]
                : [["#",null],["ชื่อ-สกุล","teacherName"],["วิชา","subject"],["ชั้น / ห้อง","classRoom"],["วันที่","date"],["คาบ","time"],["กรรมการ / สถานะ","status"],["คะแนน","score"],["",null]]
              ).map(([h,key],i)=>(
                <th key={i} onClick={()=>key&&handleSort(key)} style={{padding:"10px",textAlign:"left",whiteSpace:"nowrap",fontWeight:700,cursor:key?"pointer":"default",userSelect:"none"}}>
                  {h}{key&&(sortConfig.key===key?(sortConfig.direction==="asc"?" ▲":" ▼"):<span style={{opacity:.35}}> ⇕</span>)}
                </th>
              ))}
            </tr></thead>
            <tbody>
              {sorted.map((b,idx)=>{const sc=calcAvgScore(b,structure);return(
                <tr key={b.id} className="tbl-row" style={{background:idx%2?"#F8FAFC":"var(--W)",borderBottom:"1px solid var(--BD)",verticalAlign:"top"}}>
                  <td className="rt-no" style={{padding:"12px 10px",color:"var(--TS)"}}>{idx+1}</td>
                  {!isTeacherView&&<td className="rt-main" style={{padding:"12px 10px"}}>
                    <div style={{fontWeight:700,whiteSpace:"nowrap"}}>{b.teacherName}</div>
                    <div style={{fontSize:11,color:"var(--TS)",whiteSpace:"nowrap",marginTop:2}}>📚 {groupOfB(b)}</div>
                  </td>}
                  <td data-label="วิชา" style={{padding:"12px 10px",minWidth:120}}>{b.subject}</td>
                  <td className="rt-inline" data-label="ชั้น / ห้อง" style={{padding:"12px 10px",whiteSpace:"nowrap"}}>{(()=>{const c=splitClassRoom(b.classRoom);return(<>
                    <div style={{fontWeight:700}}>{c.cls}</div>
                    {c.room&&<div style={{fontSize:11.5,color:"var(--TS)",marginTop:2}}>📍 ห้อง {c.room}</div>}
                  </>);})()}</td>
                  <td className="rt-inline" data-label="วันที่" style={{padding:"12px 10px",whiteSpace:"nowrap"}}>{fmtDate(b.date)}</td>
                  <td className="rt-inline" data-label="คาบ" style={{padding:"12px 10px",whiteSpace:"nowrap"}}>{(()=>{const t=splitTime(b.time);return(<>
                    <div style={{fontWeight:700}}>{t.period||t.range}</div>
                    {t.period&&<div style={{fontSize:11.5,color:"var(--TS)",marginTop:2}}>{t.range}</div>}
                  </>);})()}</td>
                  <td data-label={isTeacherView?"สถานะ":"กรรมการ / สถานะ"} style={{padding:"12px 10px"}}>
                    {isFullyEval(b)?<span className="badge-d">✅ ครบ</span>:<span className="badge-part">⏳ {submittedCount(b)}/{seatCount(b)}</span>}
                    {!isTeacherView&&(
                      <div style={{display:"flex",flexDirection:"column",gap:4,marginTop:7}}>
                        {committeeOf(b).map(e=>(
                          <div key={e.id} style={{display:"flex",alignItems:"center",gap:6,whiteSpace:"nowrap",fontSize:12.5}}>
                            <span style={{width:16,textAlign:"center"}}>{e.submitted?"✅":"⏳"}</span>
                            <span style={{fontWeight:600,color:e.submitted?"#065F46":"#92400E"}}>{e.name}</span>
                            <span style={{fontSize:10.5,fontWeight:700,color:"#475569",background:"#F1F5F9",borderRadius:99,padding:"0 7px"}}>{e.tag}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  {!isTeacherView&&<td data-label="คะแนน" style={{padding:"12px 10px",whiteSpace:"nowrap"}}>{sc?<>
                    <div style={{fontWeight:800,fontSize:15,color:gradeOf(sc.avgPct).color}}>{sc.avgPct}%</div>
                    <div style={{fontSize:11.5,color:"var(--TS)"}}>{sc.avgTotal}/{sc.maxTotal} · {gradeOf(sc.avgPct).label}</div>
                  </>:<span style={{color:"#CBD5E1"}}>—</span>}</td>}
                  <td className="rt-act" style={{padding:"12px 10px"}}><div style={{display:"flex",flexDirection:"column",gap:6,alignItems:"stretch",minWidth:104}}>
                    {isFullyEval(b)&&<button onClick={()=>printReport(b)} className="btn bo" style={{padding:"5px 10px",fontSize:11}}>🖨️ พิมพ์</button>}
                    {isFullyEval(b)&&<button onClick={()=>setDetail(b)} className="btn bx" style={{padding:"5px 10px",fontSize:11}}>ดู</button>}
                    {canManage&&<button onClick={()=>setEditing(b)} className="btn bo" style={{padding:"5px 10px",fontSize:11}} title="เปลี่ยนกรรมการ">✏️ กรรมการ</button>}
                    {canManage&&<button onClick={()=>removeBooking(b)} className="btn br" style={{padding:"5px 10px",fontSize:11}} title="ลบรายการ">🗑️ ลบ</button>}
                  </div></td>
                </tr>
              );})}
              {sorted.length===0&&<tr><td colSpan={9} style={{padding:"28px 10px",textAlign:"center",color:"var(--TS)"}}>ไม่พบรายการตามตัวกรอง</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {adding&&canManage&&<AdminBookingModal users={users} bookings={allBookings||bookings} settings={settings} blockedDates={blockedDates} tt={tt}
        onClose={m=>{setAdding(false); if(typeof m==="string"){ setAddMsg(m); setTimeout(()=>setAddMsg(""),8000); }}} onSave={onUpdate}/>}
      {editing&&canManage&&<CommitteeEditModal key={editing.id} booking={bookings.find(x=>x.id===editing.id)||editing} users={users} bookings={allBookings||bookings} experts={settings.externalExperts||[]} onClose={()=>setEditing(null)} onSave={onUpdate}/>}
      {/* Detail Modal — ครูเห็นแค่ข้อเสนอแนะ ไม่เห็นชื่อ/คะแนน */}
      {detail&&(()=>{const sc=calcAvgScore(detail,structure);return(
        <div onClick={()=>setDetail(null)} style={{position:"fixed",inset:0,background:"rgba(30,58,138,.28)",backdropFilter:"blur(4px)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center",padding:16,animation:"fadeUp .2s ease-out"}}>
          <div onClick={e=>e.stopPropagation()} style={{background:"var(--W)",borderRadius:18,maxWidth:520,width:"100%",maxHeight:"88vh",overflow:"auto",boxShadow:"0 24px 64px rgba(30,58,138,.22)"}}>
            <div style={{background:"linear-gradient(135deg,#1E3A8A 0%,#1E2F6B 100%)",color:"#fff",padding:"18px 22px",borderRadius:"18px 18px 0 0",display:"flex",justifyContent:"space-between",alignItems:"center",position:"relative",overflow:"hidden"}}>
              <div style={{position:"absolute",top:"-30px",right:"-20px",width:100,height:100,borderRadius:"50%",background:"rgba(255,255,255,.07)",pointerEvents:"none"}}/>
              <div>
                <div style={{fontWeight:700,fontSize:16}}>{detail.teacherName}</div>
                <div style={{fontSize:12,opacity:.8}}>{detail.subject} · {fmtDate(detail.date)} {detail.time}</div>
              </div>
              <button onClick={()=>setDetail(null)} style={{background:"rgba(255,255,255,.15)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",fontSize:18,cursor:"pointer",lineHeight:1,borderRadius:8,padding:"4px 11px",position:"relative"}}>✕</button>
            </div>
            <div style={{padding:18}}>
              {evalIds(detail).map((eid,idx)=>{
                const ev=detail.evals?.[eid];
                const nm=members(detail).find(m=>m.id===eid)?.name;
                const r=calcOneEval(ev,structure);

                // ── ครูเห็นแค่ข้อเสนอแนะ ไม่เห็นชื่อ/คะแนน ──
                if(currentUser.role==="teacher"){
                  return(
                    <div key={eid} style={{marginBottom:10,padding:"12px 14px",background:"#F9FAFB",borderRadius:9,border:"1px solid var(--BD)"}}>
                      <div style={{fontSize:12,color:"var(--TS)",marginBottom:4}}>💬 ข้อเสนอแนะ</div>
                      <div style={{fontSize:14,color:"#374151",lineHeight:1.7}}>
                        {ev?.comments || <span style={{color:"#D1D5DB",fontStyle:"italic"}}>ไม่มีข้อเสนอแนะ</span>}
                      </div>
                    </div>
                  );
                }

                // ── admin/sysadmin เห็นทุกอย่าง ──
                return(
                  <div key={eid} style={{marginBottom:12,padding:"12px 14px",background:r?"#F0FDF4":"#F9FAFB",borderRadius:9,border:`1px solid ${r?"#BBF7D0":"var(--BD)"}`}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:r?8:0}}>
                      <span style={{fontWeight:700,fontSize:13}}>{nm}</span>
                      {r?<span style={{fontWeight:800,color:gradeOf(r.pct).color,fontSize:14}}>{r.total}/{r.maxTotal} ({r.pct}%)</span>
                        :<span style={{color:"#D1D5DB",fontSize:12}}>ยังไม่ได้ประเมิน</span>}
                    </div>
                    {r&&itemRowsOf({evals:{[eid]:ev}},structure).map((d,i)=>(
                      <div key={i} style={{display:"flex",alignItems:"center",gap:6,marginBottom:3}}>
                        <span style={{fontSize:11,color:"var(--TS)",flex:1}}>{d.no}. {d.name}</span>
                        <div style={{width:80,height:6,background:"#E5E7EB",borderRadius:3,overflow:"hidden"}}>
                          <div style={{height:"100%",background:"var(--G)",width:`${d.max>0?d.score/d.max*100:0}%`}}/>
                        </div>
                        <span style={{fontSize:11,fontWeight:700,minWidth:32,textAlign:"right",color:"var(--G)"}}>{d.score}/{d.max}</span>
                      </div>
                    ))}
                    {ev?.comments&&<div style={{marginTop:6,fontSize:12,color:"#555",background:"#fff",padding:"6px 10px",borderRadius:6}}><b>ข้อเสนอแนะ:</b> {ev.comments}</div>}
                  </div>
                );
              })}
              {sc&&currentUser.role!=="teacher"&&(
                <div style={{background:"#EEF2FF",borderRadius:9,padding:"12px 16px",display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:4}}>
                  <span style={{fontWeight:700}}>คะแนนเฉลี่ยรวม ({sc.count} ท่าน)</span>
                  <span style={{fontWeight:800,fontSize:18,color:gradeOf(sc.avgPct).color}}>{sc.avgTotal}/{sc.maxTotal} ({sc.avgPct}%) — {gradeOf(sc.avgPct).label}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      );})()} 
    </div>
  );
}

// แอดมินดูว่าใครถูกจุ่มเป็นกรรมการท่านที่ 3 ไปแล้วในภาคเรียนที่เลือก และใครยังเหลือ
function DrawStatusPanel({settings,users,bookings,onUpdateBooking}){
  const [pick,setPick]=useState({});
  const [busyId,setBusyId]=useState("");
  const terms=sortTerms(settings.terms);
  const [termId,setTermId]=useState(()=>(termOfDate(today(),terms)||terms[0]||{}).id||"");
  const term=terms.find(t=>t.id===termId)||null;
  const uname=id=>users.find(u=>u.id===id)?.displayName||"(ไม่พบผู้ใช้)";
  const rows=[];
  bookings.filter(b=>inTerm(b,term)).forEach(b=>{
    if(b.seats){ drawnOf(b).forEach(id=>rows.push({id,b,changed:false})); return; }
    const id=b.drawnId||(b.teacher2Drawn!==false?b.teacher2Id:"");
    if(id) rows.push({id,b,changed:!!b.drawnId&&b.drawnId!==b.teacher2Id});
  });
  rows.sort((a,b)=>a.b.date.localeCompare(b.b.date));
  const drawnSet=new Set(rows.map(r=>r.id));
  const teachers=users.filter(u=>u.role==="teacher"&&u.approved);
  const remaining=teachers.filter(u=>!drawnSet.has(u.id)).sort((a,b)=>(a.subjectGroup||"").localeCompare(b.subjectGroup||"")||(a.displayName||"").localeCompare(b.displayName||"","th"));
  // การจองที่แอดมินแก้กรรมการไปแล้วโดยไม่รู้ว่าเดิมจุ่มได้ใคร → ให้แอดมินระบุเอง
  const unknown=bookings.filter(b=>inTerm(b,term)&&b.committeeEditedAt&&!b.seats&&b.teacher2Drawn===false&&!b.drawnId).sort((a,b)=>a.date.localeCompare(b.date));
  const saveDrawn=async b=>{ const id=pick[b.id]; if(!id) return; setBusyId(b.id); await onUpdateBooking({...b,drawnId:id}); setBusyId(""); };
  const dupIds=new Set(rows.filter((r,i)=>rows.findIndex(x=>x.id===r.id)!==i).map(r=>r.id));
  return(
    <div style={{maxWidth:900}}>
      <div className="card" style={{marginBottom:14}}>
        <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>🎲 สถานะการจุ่มกรรมการท่านที่ 3</h3>
        <p style={{fontSize:13,color:"var(--TS)",marginBottom:12}}>คนที่ถูกจุ่มแล้วจะไม่อยู่ในกล่องจุ่มอีกตลอดภาคเรียน</p>
        <select className="inp" style={{maxWidth:320}} value={termId} onChange={e=>setTermId(e.target.value)}>
          {terms.map(t=><option key={t.id} value={t.id}>{termLabel(t)}</option>)}
          {!terms.length&&<option value="">ทุกภาคเรียน</option>}
        </select>
        <div style={{marginTop:10,fontSize:13,fontWeight:700}}>ถูกจุ่มแล้ว {drawnSet.size} คน · เหลือ {remaining.length} จากครูทั้งหมด {teachers.length} คน</div>
        {dupIds.size>0&&<div style={{marginTop:6,color:"var(--R,#B91C1C)",fontSize:13,fontWeight:700}}>⚠️ มี {dupIds.size} คนถูกจุ่มซ้ำ (แถวที่ไฮไลต์สีแดง)</div>}
      </div>
      {unknown.length>0&&(
        <div className="card" style={{marginBottom:14,border:"2px solid #FCD34D"}}>
          <h4 style={{fontWeight:700,marginBottom:6}}>❓ แอดมินแก้กรรมการแล้ว ไม่ทราบว่าเดิมจุ่มได้ใคร ({unknown.length} รายการ)</h4>
          <p style={{fontSize:12,color:"var(--TS)",marginBottom:10}}>เลือกคนที่ครูจุ่มได้เดิมแล้วกดบันทึก คนนั้นจะถูกตัดออกจากกล่องจุ่มในภาคเรียนนี้ (ถ้าไม่ได้จุ่ม ปล่อยไว้ได้)</p>
          {unknown.map(b=>(
            <div key={b.id} style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center",padding:"6px 0",borderBottom:"1px solid var(--BD)",fontSize:13}}>
              <div style={{flex:"1 1 220px"}}>{b.date} คาบ {b.time} · ผู้จอง: <b>{uname(b.teacherId)}</b><div style={{fontSize:12,color:"var(--TS)"}}>ปัจจุบันกรรมการท่านที่ 3: {uname(b.teacher2Id)}</div></div>
              <select className="inp" style={{maxWidth:220}} value={pick[b.id]||""} onChange={e=>setPick(p=>({...p,[b.id]:e.target.value}))}>
                <option value="">— เลือกคนที่จุ่มได้เดิม —</option>
                {teachers.slice().sort((x,y)=>(x.displayName||"").localeCompare(y.displayName||"","th")).map(u=><option key={u.id} value={u.id}>{u.displayName}</option>)}
              </select>
              <button className="btn bp" disabled={!pick[b.id]||busyId===b.id} onClick={()=>saveDrawn(b)}>{busyId===b.id?"กำลังบันทึก...":"บันทึก"}</button>
            </div>
          ))}
        </div>
      )}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(320px,1fr))",gap:14}}>
        <div className="card">
          <h4 style={{fontWeight:700,marginBottom:10}}>✅ ถูกจุ่มแล้ว ({rows.length} รายการ)</h4>
          {!rows.length&&<div style={{color:"var(--TS)",fontSize:13}}>ยังไม่มี</div>}
          {rows.map(({id,b,changed})=>(
            <div key={b.id} style={{padding:"7px 8px",borderRadius:8,marginBottom:4,fontSize:13,background:dupIds.has(id)?"#FEE2E2":"var(--BG,#F8FAFC)"}}>
              <b>{uname(id)}</b>{changed&&<span style={{color:"#92400E"}}> (แอดมินเปลี่ยนเป็น {uname(b.teacher2Id)} แล้ว)</span>}
              <div style={{color:"var(--TS)",fontSize:12}}>{b.date} คาบ {b.time} · ผู้จอง: {uname(b.teacherId)}</div>
            </div>
          ))}
        </div>
        <div className="card">
          <h4 style={{fontWeight:700,marginBottom:10}}>🎯 ยังเหลือในกล่อง ({remaining.length} คน)</h4>
          {!remaining.length&&<div style={{color:"var(--TS)",fontSize:13}}>ถูกจุ่มครบทุกคนแล้ว</div>}
          {remaining.map(u=>(
            <div key={u.id} style={{padding:"5px 8px",fontSize:13}}>{u.displayName}<span style={{color:"var(--TS)",fontSize:12}}> · {u.subjectGroup||"-"}</span></div>
          ))}
        </div>
      </div>
    </div>
  );
}

// เมนูย่อยของหน้าตั้งค่า (แสดงในแถบด้านข้าง และเป็นรายการเลือกบนมือถือ)
const SETTINGS_MENU = [
  {group:"ข้อมูลโรงเรียน", items:[
    ["general","🏫","ข้อมูลทั่วไป"],["groups","📚","กลุ่มสาระ / แผนก"],["classes","🚪","ระดับชั้นและห้อง"]]},
  {group:"ปฏิทินและเวลาเรียน", items:[
    ["terms","📆","ภาคเรียน"],["periods","⏰","คาบเรียน"],["timetable","🕘","ตารางสอนครู"],["blocked","🗓️","วันหยุด / ปิดทำการ"]]},
  {group:"การนิเทศและประเมิน", items:[
    ["structure","📋","แบบประเมิน"],["committee","👥","คณะกรรมการประเมิน"],["supervisors","👔","ผู้บริหารประจำกลุ่มสาระ"],
    ["experts","🎓","ผู้ทรงคุณวุฒิ"],["draw","🎲","ผลการสุ่มกรรมการ"]]},
];
const settingsSection = key => {
  for(const {group,items} of SETTINGS_MENU){ const f=items.find(i=>i[0]===key); if(f) return {group,key:f[0],icon:f[1],label:f[2]}; }
  return settingsSection("general");
};

function SettingsPage({settings,structure,blockedDates,users=[],bookings=[],onUpdateBooking,onSaveSettings,onSaveStructure,onSaveBlocked,tt,onSaveTimetable,onSaveTtExc,section,onSection}){
  const tab = settingsSection(section).key;
  const [sName, setSName] = useState(settings.schoolName||"");
  const [sDomain, setSDomain] = useState(settings.domain||DEFAULT_DOMAIN);
  const [sTtUrl, setSTtUrl] = useState(settings.timetableUrl||"");
  const [sLogo, setSLogo] = useState(settings.logo||"");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [str, setStr] = useState(JSON.parse(JSON.stringify(structure)));
  const [strSaving, setStrSaving] = useState(false);
  const [strMsg, setStrMsg] = useState("");
  const [bdCalY, setBDCalY] = useState(new Date().getFullYear());
  const [bdCalM, setBDCalM] = useState(new Date().getMonth());
  const [blocked, setBlocked] = useState(()=>normBlocked(blockedDates));
  const [bdReason, setBdReason] = useState(BLOCK_REASONS[0]);
  const [bdFrom, setBdFrom] = useState("");
  const [bdTo, setBdTo] = useState("");
  const [bdMsg, setBdMsg] = useState("");
  const [experts, setExperts] = useState(()=>settings.externalExperts||[]);
  const [exName, setExName] = useState("");
  const [exPos, setExPos] = useState("");
  const [exMsg, setExMsg] = useState("");
  const [exSaving, setExSaving] = useState(false);
  const cleanExperts = list => list.map(e=>({id:e.id,name:e.name.trim(),position:(e.position||"").trim()})).filter(e=>e.name);
  const exDirty = JSON.stringify(cleanExperts(experts))!==JSON.stringify(settings.externalExperts||[]);
  // เพิ่ม/ลบ บันทึกทันที (กันลืมกดบันทึกแล้วรายชื่อหาย) — แก้ชื่อ/ตำแหน่งในช่องต้องกด "บันทึกการแก้ไข"
  const persistExperts = async (list,okMsg="✅ บันทึกแล้ว") => {
    setExSaving(true);
    try { await onSaveSettings({...settings,externalExperts:cleanExperts(list)}); setExMsg(okMsg); }
    catch { setExMsg("⚠️ บันทึกไม่สำเร็จ กรุณาลองใหม่"); }
    setExSaving(false);
  };
  const addExpert = () => {
    const n=exName.trim(); if(!n){ setExMsg("⚠️ กรุณากรอกชื่อ-สกุล"); return; }
    if(experts.some(e=>e.name.trim()===n)){ setExMsg("⚠️ มีชื่อนี้แล้ว"); return; }
    const next=[...experts,{id:EXT_PREFIX+uid(),name:n.slice(0,120),position:exPos.trim().slice(0,160)}];
    setExperts(next); setExName(""); setExPos("");
    persistExperts(next,`✅ เพิ่ม ${n} แล้ว — เลือกได้ในหน้าสรุปผล (ลงตารางให้ครู / ✏️ กรรมการ)`);
  };
  const removeExpert = e => {
    if(!window.confirm(`ลบ ${e.name} ออกจากรายชื่อ?\n(รายการนิเทศที่มีผู้ทรงคุณวุฒิท่านนี้อยู่แล้วจะยังคงชื่อและคะแนนไว้)`)) return;
    const next=experts.filter(x=>x.id!==e.id); setExperts(next); persistExperts(next,`✅ ลบ ${e.name} แล้ว`);
  };
  const saveExperts = () => persistExperts(experts);
  const [bdSaving, setBdSaving] = useState(false);

  const supAdmins = users.filter(u=>isAdminUser(u)&&u.approved);
  const supTeachers = users.filter(u=>isTeacherUser(u)&&u.approved).sort((a,b)=>(a.displayName||"").localeCompare(b.displayName||"","th"));
  const [groupSup, setGroupSup] = useState(()=>Object.fromEntries(SUPERVISOR_ROWS.map(({key})=>[key,settings.groupSupervisors?.[key]||""])));
  const [teacherSup, setTeacherSup] = useState(()=>({...(settings.teacherSupervisors||{})}));
  const [supPickTeacher, setSupPickTeacher] = useState("");
  const [supSaving, setSupSaving] = useState(false);
  const [supMsg, setSupMsg] = useState("");
  const saveSupervisors = async () => {
    setSupSaving(true);
    const gs = Object.fromEntries(SUPERVISOR_ROWS.map(({key:g})=>{ const id=groupSup[g]||defaultGroupSupervisor(g,supAdmins)?.id||""; return [g,id]; }).filter(([,id])=>id));
    const ts = Object.fromEntries(Object.entries(teacherSup).filter(([,id])=>id));
    await onSaveSettings({...settings,groupSupervisors:gs,teacherSupervisors:ts});
    setSupMsg("✅ บันทึกผู้บริหารประจำกลุ่มสาระเรียบร้อยแล้ว"); setTimeout(()=>setSupMsg(""),3000);
    setSupSaving(false);
  };
  const saveOrThrow = async next => { if(!await onSaveSettings(next)) throw new Error("save failed"); };
  // เปลี่ยนชื่อกลุ่ม: ย้ายครูและผู้บริหารประจำกลุ่มตามชื่อใหม่
  const saveGroups = async (subjectGroups, renames) => {
    const moved = users.filter(u=>Object.hasOwn(renames,u.subjectGroup));
    await Promise.all(moved.map(u=>updateDoc(userRef(u.id),{ subjectGroup:renames[u.subjectGroup], ...(u.subjectGroup===SCI_GROUP?{subjectTrack:""}:{}) })));
    const keyFor = k => Object.hasOwn(renames,k) ? renames[k] : k;
    const groupSupervisors = Object.fromEntries(Object.entries(settings.groupSupervisors||{}).map(([k,id])=>[keyFor(k),id]));
    const groupHeads = Object.fromEntries(Object.entries(settings.groupHeads||{}).map(([k,id])=>[keyFor(k),id]));
    setGroupSup(p=>Object.fromEntries(Object.entries(p).map(([k,id])=>[keyFor(k),id])));
    if(!await onSaveSettings({...settings,subjectGroups,groupSupervisors,groupHeads})) throw new Error("save failed");
  };
  const [ttMap, setTtMap] = useState(()=>({...(settings.timetableMap||{})}));
  const [ttFilter, setTtFilter] = useState("unmatched");
  const [ttSaving, setTtSaving] = useState(false);
  const [ttMsg, setTtMsg] = useState("");
  const ttView = {...tt, map:ttMap};
  const ttRows = supTeachers.map(t=>({t,auto:autoTimetableOf(t,tt),tt:timetableOf(t,ttView)}));
  const ttUnmatched = ttRows.filter(r=>!r.tt).length;
  // อัปโหลดไฟล์ CSV ตารางสอน
  const [ttPreview, setTtPreview] = useState(null);
  const [ttUpErr, setTtUpErr] = useState("");
  const [ttUpSaving, setTtUpSaving] = useState(false);
  const onTtFile = async e => {
    const f=e.target.files?.[0]; e.target.value=""; if(!f) return;
    setTtUpErr(""); setTtPreview(null);
    try {
      const parsed=parseTimetableCSV(await f.text());
      const old=new Map(tt.list.map(x=>[x.code,x]));
      const added=parsed.teachers.filter(x=>!old.has(x.code));
      const removed=tt.list.filter(x=>!parsed.teachers.some(y=>y.code===x.code));
      const changed=parsed.teachers.filter(x=>old.has(x.code)&&old.get(x.code).busy.join("|")!==x.busy.join("|"));
      setTtPreview({...parsed,fileName:f.name,added,removed,changed});
    } catch(err){ setTtUpErr(err.message||"อ่านไฟล์ไม่สำเร็จ"); }
  };
  const confirmTtUpload = async () => {
    setTtUpSaving(true);
    try {
      await onSaveTimetable({term:ttPreview.term,teachers:ttPreview.teachers,fileName:ttPreview.fileName,uploadedAt:new Date().toISOString()});
      setTtPreview(null); setTtMsg("✅ อัปเดตตารางสอนเรียบร้อยแล้ว"); setTimeout(()=>setTtMsg(""),4000);
    } catch { setTtUpErr("บันทึกไม่สำเร็จ กรุณาลองใหม่"); }
    setTtUpSaving(false);
  };
  // โยก/ยกเว้นรายวัน
  const [exUser, setExUser] = useState("");
  const [exDate, setExDate] = useState(today());
  const [exNote, setExNote] = useState("");
  const [exBusy, setExBusy] = useState(false);
  const exTeacher = supTeachers.find(t=>t.id===exUser);
  const toggleException = async period => {
    if(!exTeacher||!exDate||exBusy) return;
    const cur=exceptionAt(exTeacher,exDate,period,tt);
    let next;
    if(cur) next=tt.exceptions.filter(e=>e.id!==cur.id);
    else {
      const base=baseTeachingAt(exTeacher,exDate,period,tt);
      next=[...tt.exceptions,{id:uid(),userId:exTeacher.id,userName:exTeacher.displayName,date:exDate,period,status:base===false?"busy":"free",note:exNote.trim(),createdAt:new Date().toISOString()}];
    }
    setExBusy(true); await onSaveTtExc(next); setExBusy(false);
  };
  const removeException = async id => { await onSaveTtExc(tt.exceptions.filter(e=>e.id!==id)); };
  const upcomingExc = tt.exceptions.filter(e=>e.date>=today()).sort((a,b)=>a.date.localeCompare(b.date)||a.period-b.period);
  const pastExcCount = tt.exceptions.length-upcomingExc.length;
  const clearPastExc = async () => { if(!confirm(`ลบรายการโยกที่ผ่านมาแล้ว ${pastExcCount} รายการ?`)) return; await onSaveTtExc(upcomingExc); };
  const saveTimetableMap = async () => {
    setTtSaving(true);
    const m = Object.fromEntries(Object.entries(ttMap).filter(([,v])=>v));
    await onSaveSettings({...settings,timetableMap:m});
    setTtSaving(false); setTtMsg("✅ บันทึกการจับคู่ตารางสอนเรียบร้อยแล้ว"); setTimeout(()=>setTtMsg(""),3000);
  };
  const [termList, setTermList] = useState(()=>sortTerms(settings.terms).map(t=>({...t})));
  const [termSaving, setTermSaving] = useState(false);
  const [termMsg, setTermMsg] = useState(null);
  const thisBE = new Date().getFullYear()+543;
  const addTerm = () => {
    const latest = sortTerms(termList)[0];
    const next = latest ? (latest.term===1?{year:latest.year,term:2}:{year:String(Number(latest.year)+1),term:1}) : {year:String(thisBE),term:1};
    setTermList(prev=>[{id:"tm_"+uid(),...next,start:"",end:""},...prev]);
  };
  const updateTerm = (id,field,val) => setTermList(prev=>prev.map(t=>t.id===id?{...t,[field]:val}:t));
  const removeTerm = (id) => { if(!confirm("ลบภาคเรียนนี้? (ข้อมูลการนิเทศไม่ถูกลบ)")) return; setTermList(prev=>prev.filter(t=>t.id!==id)); };
  const saveTerms = async () => {
    for(const t of termList){
      if(!/^\d{4}$/.test(String(t.year))||!t.start||!t.end) { setTermMsg({t:"e",s:"กรุณากรอกปีการศึกษา (พ.ศ. 4 หลัก) วันเริ่มต้น และวันสิ้นสุดให้ครบทุกภาคเรียน"}); return; }
      if(t.start>t.end) { setTermMsg({t:"e",s:`${termLabel(t)}: วันเริ่มต้นต้องไม่หลังวันสิ้นสุด`}); return; }
    }
    const sorted = sortTerms(termList);
    for(let i=0;i<sorted.length-1;i++){
      if(sorted[i+1].end>=sorted[i].start){ setTermMsg({t:"e",s:`ช่วงวันของ ${termLabel(sorted[i+1])} และ ${termLabel(sorted[i])} ทับซ้อนกัน`}); return; }
    }
    const dup = sorted.find((t,i)=>sorted.some((u,j)=>j!==i&&String(u.year)===String(t.year)&&Number(u.term)===Number(t.term)));
    if(dup){ setTermMsg({t:"e",s:`${termLabel(dup)} ซ้ำกัน`}); return; }
    setTermSaving(true);
    await onSaveSettings({...settings,terms:sorted.map(t=>({id:t.id,year:String(t.year),term:Number(t.term),start:t.start,end:t.end}))});
    setTermList(sorted);
    setTermMsg({t:"s",s:"✅ บันทึกภาคเรียนเรียบร้อยแล้ว"});
    setTimeout(()=>setTermMsg(null),3000);
    setTermSaving(false);
  };

  const saveGeneral = async () => {
    setSaving(true);
    await onSaveSettings({...settings,schoolName:sName.trim(),domain:sDomain.trim(),logo:sLogo.trim()||null,timetableUrl:/^https:\/\//.test(sTtUrl.trim())?sTtUrl.trim():""});
    setMsg("✅ บันทึกการตั้งค่าเรียบร้อยแล้ว");
    setTimeout(()=>setMsg(""),3000);
    setSaving(false);
  };
  const addDomain  = (did) => setStr(prev=>prev.map(d=>d.id===did?{...d,items:[...d.items,{id:"di_"+uid(),name:"รายการประเมินใหม่",maxScore:5}]}:d));
  const addDomain2 = () => setStr(prev=>[...prev,{id:"ds_"+uid(),name:"หมวดใหม่",items:[{id:"di_"+uid(),name:"รายการประเมินเริ่มต้น",maxScore:5}]}]);
  const updateItem = (did,iid,field,val) => setStr(prev=>prev.map(d=>d.id===did?{...d,items:d.items.map(i=>i.id===iid?{...i,[field]:val}:i)}:d));
  const removeItem = (did,iid) => setStr(prev=>prev.map(d=>d.id===did?{...d,items:d.items.filter(i=>i.id!==iid)}:d));
  const updateDomain = (did,val) => setStr(prev=>prev.map(d=>d.id===did?{...d,name:val}:d));
  const removeDomain = (did) => { if(!confirm("ลบหมวดหมู่นี้?")) return; setStr(prev=>prev.filter(d=>d.id!==did)); };
  const saveStructure = async () => { setStrSaving(true); await onSaveStructure(str); setStrMsg("✅ บันทึกโครงสร้างเรียบร้อยแล้ว"); setTimeout(()=>setStrMsg(""),3000); setStrSaving(false); };
  const blockedSet = Object.fromEntries(blocked.map(b=>[b.date,b.reason]));
  const toggleBlocked = (ds) => { setBdMsg(""); setBlocked(prev=>prev.some(b=>b.date===ds)?prev.filter(b=>b.date!==ds):normBlocked([...prev,{date:ds,reason:bdReason.trim()}])); };
  const setBlockedReason = (ds,reason) => setBlocked(prev=>prev.map(b=>b.date===ds?{...b,reason}:b));
  // เพิ่มเป็นช่วง: เฉพาะวันจันทร์–ศุกร์ (เสาร์–อาทิตย์ปิดอยู่แล้ว) วันที่มีอยู่แล้วจะเปลี่ยนสาเหตุเป็นอันใหม่
  const addBlockedRange = () => {
    if(!bdFrom){ setBdMsg("⚠️ กรุณาเลือกวันเริ่มต้น"); return; }
    const to = bdTo||bdFrom;
    if(to<bdFrom){ setBdMsg("⚠️ วันสิ้นสุดต้องไม่ก่อนวันเริ่มต้น"); return; }
    const days=[]; const d=new Date(`${bdFrom}T00:00:00`);
    while(days.length<200){ const ds=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; if(ds>to) break; if(isSchoolDay(ds)) days.push(ds); d.setDate(d.getDate()+1); }
    if(!days.length){ setBdMsg("⚠️ ช่วงที่เลือกไม่มีวันจันทร์–ศุกร์"); return; }
    setBlocked(prev=>normBlocked([...prev.filter(b=>!days.includes(b.date)),...days.map(ds=>({date:ds,reason:bdReason.trim()}))]));
    setBdMsg(`✅ เพิ่ม ${days.length} วัน — กด "บันทึกวันปิดทำการ" เพื่อยืนยัน`);
    setBdFrom(""); setBdTo("");
  };
  const saveBlocked = async () => { setBdSaving(true); await onSaveBlocked(blocked); setBdSaving(false); setBdMsg("✅ บันทึกแล้ว ครูจะเห็นในปฏิทินจองทันที"); };

  return(
    <div>
      <PageHeader icon={settingsSection(tab).icon} title={settingsSection(tab).label} subtitle={`ตั้งค่าระบบ · ${settingsSection(tab).group}`}/>
      <select className="inp settings-picker" aria-label="เลือกหัวข้อการตั้งค่า" value={tab} onChange={e=>onSection(e.target.value)}>
        {SETTINGS_MENU.map(({group,items})=>(
          <optgroup key={group} label={group}>{items.map(([k,icon,lb])=><option key={k} value={k}>{icon} {lb}</option>)}</optgroup>
        ))}
      </select>
      {tab==="general"&&(
        <div className="card" style={{maxWidth:540}}>
          <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:18}}>ข้อมูลโรงเรียน</h3>
          <div className="frow"><label className="flbl">ชื่อโรงเรียน</label><input className="inp" value={sName} onChange={e=>setSName(e.target.value)}/></div>
          <div className="frow"><label className="flbl">Domain อีเมล (@...)</label><input className="inp" value={sDomain} onChange={e=>setSDomain(e.target.value)} placeholder="school.ac.th"/></div>
          <div className="frow"><label className="flbl">ลิงก์ระบบตารางสอน (ไม่บังคับ)</label><input className="inp" type="url" value={sTtUrl} onChange={e=>setSTtUrl(e.target.value)} placeholder="https://..."/></div>
          <div className="frow"><label className="flbl">URL โลโก้ (ไม่บังคับ)</label><input className="inp" value={sLogo} onChange={e=>setSLogo(e.target.value)} placeholder="https://..."/></div>
          {sLogo&&<div style={{marginBottom:14}}><img src={sLogo} style={{width:80,height:80,borderRadius:12,objectFit:"cover",border:"2px solid var(--BD)"}} onError={e=>{e.target.style.display="none";}}/></div>}
          {msg&&<div style={{color:"var(--G)",fontWeight:700,fontSize:13,marginBottom:10}}>{msg}</div>}
          <button onClick={saveGeneral} disabled={saving} className="btn bp">💾 {saving?"กำลังบันทึก...":"บันทึกการตั้งค่า"}</button>
        </div>
      )}
      {tab==="periods"&&<PeriodsEditor settings={settings} onSave={saveOrThrow}/>}
      {tab==="classes"&&<ClassLevelsEditor settings={settings} onSave={saveOrThrow}/>}
      {tab==="committee"&&<CommitteeEditor settings={settings} groupRows={SUPERVISOR_ROWS} people={users.filter(u=>u.approved&&(isTeacherUser(u)||isAdminUser(u)))} onSave={saveOrThrow}/>}
      {tab==="groups"&&<GroupsEditor settings={settings} countOf={g=>users.filter(u=>u.subjectGroup===g).length} onSave={saveGroups}/>}
      {tab==="supervisors"&&(
        <div className="card" style={{maxWidth:760}}>
          <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>ผู้บริหารประจำกลุ่มสาระ</h3>
          <p style={{fontSize:13,color:"var(--TS)",marginBottom:16}}>กรรมการท่านที่ 1 (ผู้บริหาร) จะถูกล็อกอัตโนมัติตามกลุ่มสาระของครูผู้จอง ครูจะเปลี่ยนเองไม่ได้</p>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:22}}>
            {SUPERVISOR_ROWS.map(({key:g,label})=>{
              const def=defaultGroupSupervisor(g,supAdmins);
              return (
                <div key={g} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#F9FAFB",borderRadius:8,padding:"8px 12px"}}>
                  <span style={{flex:"1 1 200px",fontWeight:600,fontSize:13.5}}>📚 {label}</span>
                  <select className="inp" style={{flex:"1 1 220px",width:"auto"}} value={groupSup[g]||def?.id||""} onChange={e=>setGroupSup(p=>({...p,[g]:e.target.value}))}>
                    <option value="">- ไม่กำหนด (ครูเลือกเอง) -</option>
                    {supAdmins.map(a=><option key={a.id} value={a.id}>{a.displayName}</option>)}
                  </select>
                </div>
              );
            })}
          </div>
          <h4 style={{fontWeight:700,color:"var(--P)",fontSize:14,marginBottom:4}}>กำหนดรายบุคคล (มีผลก่อนกลุ่มสาระ)</h4>
          <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:10}}>ใช้กรณีพิเศษที่ครูบางคนต้องให้ผู้บริหารต่างจากกลุ่มสาระ (สาขาครูวิทย์/ครูเทคโนโลยี ให้ตั้งที่หน้า ผู้ใช้ → แก้ไขครู)</p>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:10}}>
            {Object.keys(teacherSup).length===0&&<div style={{fontSize:13,color:"var(--TS)",background:"#F9FAFB",borderRadius:8,padding:"10px 12px"}}>ยังไม่มีครูที่กำหนดรายบุคคล</div>}
            {Object.entries(teacherSup).map(([tid,aid])=>{
              const t=supTeachers.find(x=>x.id===tid);
              return (
                <div key={tid} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#FFFBEB",border:"1px solid #FDE68A",borderRadius:8,padding:"8px 12px"}}>
                  <span style={{flex:"1 1 200px",fontWeight:600,fontSize:13.5}}>👩‍🏫 {t?.displayName||"(ไม่พบผู้ใช้)"}{t?.subjectGroup&&<span style={{fontSize:11,color:"var(--TS)",fontWeight:500}}> · {groupLabel(t)}</span>}</span>
                  <select className="inp" style={{flex:"1 1 200px",width:"auto"}} value={aid} onChange={e=>setTeacherSup(p=>({...p,[tid]:e.target.value}))}>
                    {supAdmins.map(a=><option key={a.id} value={a.id}>{a.displayName}</option>)}
                  </select>
                  <button onClick={()=>setTeacherSup(p=>{const n={...p};delete n[tid];return n;})} className="btn br" style={{padding:"7px 10px",fontSize:12}} aria-label="ลบ">✕</button>
                </div>
              );
            })}
          </div>
          <div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>
            <select className="inp" style={{flex:"1 1 260px",width:"auto"}} value={supPickTeacher} onChange={e=>setSupPickTeacher(e.target.value)}>
              <option value="">- เลือกครูเพื่อกำหนดรายบุคคล -</option>
              {supTeachers.filter(t=>!teacherSup[t.id]).map(t=><option key={t.id} value={t.id}>{t.displayName}{t.subjectGroup?` (${groupLabel(t)})`:""}</option>)}
            </select>
            <button className="btn bx" disabled={!supPickTeacher||!supAdmins.length} onClick={()=>{
              const t=supTeachers.find(x=>x.id===supPickTeacher);
              const init=(t&&groupSupervisor(supervisorKeyOf(t),supAdmins,{groupSupervisors:groupSup}))||supAdmins[0];
              setTeacherSup(p=>({...p,[supPickTeacher]:init?.id||""})); setSupPickTeacher("");
            }}>➕ เพิ่ม</button>
          </div>
          {supMsg&&<div style={{color:"var(--G)",fontWeight:700,fontSize:13,marginBottom:10}}>{supMsg}</div>}
          <button onClick={saveSupervisors} disabled={supSaving} className="btn bp">💾 {supSaving?"กำลังบันทึก...":"บันทึกผู้บริหารประจำกลุ่ม"}</button>
        </div>
      )}
      {tab==="timetable"&&(
        <div style={{display:"flex",flexDirection:"column",gap:16,maxWidth:860}}>
          <div className="card">
            <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>① ข้อมูลตารางสอน</h3>
            <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:12}}>
              <span style={{fontSize:12.5,fontWeight:700,background:"var(--PL)",color:"var(--P)",borderRadius:20,padding:"4px 12px"}}>ภาคเรียนที่ {tt.term||"-"}</span>
              <span style={{fontSize:12.5,fontWeight:700,background:"#F3F4F6",color:"#374151",borderRadius:20,padding:"4px 12px"}}>ครู {tt.list.length} คน</span>
              <span style={{fontSize:12.5,fontWeight:600,background:"#F3F4F6",color:"#374151",borderRadius:20,padding:"4px 12px"}}>
                {tt.builtin?"ยังไม่เคยอัปโหลดตารางสอน":`อัปโหลดล่าสุด ${fmtDate(tt.uploadedAt.slice(0,10))} ${new Date(tt.uploadedAt).toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"})} น.`}
              </span>
            </div>
            <p style={{fontSize:12.5,color:"var(--TS)",marginBottom:10,lineHeight:1.7}}>
              เมื่อตารางสอนเปลี่ยน: เปิด Google Sheet ตารางสอน → ไปที่ชีทตารางสอนครู (ชีทที่ 1) → <b>ไฟล์ → ดาวน์โหลด → ค่าที่คั่นด้วยจุลภาค (.csv)</b> แล้วอัปโหลดไฟล์ที่นี่
              (Google ดาวน์โหลดเฉพาะชีทที่เปิดอยู่ จึงต้องเปิดชีทที่ 1 ก่อน) · ช่องที่มีข้อความ = ไม่ว่าง, ช่องว่าง = คาบว่าง
            </p>
            <label className="btn bp" style={{display:"inline-flex",alignItems:"center",gap:6,cursor:"pointer"}}>
              📤 เลือกไฟล์ CSV ตารางสอน
              <input type="file" accept=".csv,text/csv" onChange={onTtFile} style={{display:"none"}}/>
            </label>
            {ttUpErr&&<div style={{background:"#FEE2E2",color:"#991B1B",borderRadius:8,padding:"9px 13px",marginTop:12,fontSize:13,fontWeight:600}}>⚠️ {ttUpErr}</div>}
            {ttPreview&&(
              <div style={{marginTop:14,border:"1.5px solid #A7F3D0",background:"#F0FDF4",borderRadius:10,padding:"14px 16px"}}>
                <div style={{fontWeight:700,fontSize:14,color:"#065F46",marginBottom:8}}>ตรวจสอบก่อนบันทึก — {ttPreview.fileName}</div>
                <div style={{fontSize:13,lineHeight:1.8}}>
                  <div>📆 ภาคเรียนที่ <b>{ttPreview.term||"-"}</b> · ครู <b>{ttPreview.teachers.length}</b> คน</div>
                  <div>✏️ ตารางเปลี่ยน <b>{ttPreview.changed.length}</b> คน{ttPreview.changed.length>0&&<span style={{color:"var(--TS)"}}>: {ttPreview.changed.slice(0,8).map(x=>x.name).join(", ")}{ttPreview.changed.length>8?` และอีก ${ttPreview.changed.length-8} คน`:""}</span>}</div>
                  {ttPreview.added.length>0&&<div>➕ ครูใหม่ <b>{ttPreview.added.length}</b> คน: <span style={{color:"var(--TS)"}}>{ttPreview.added.map(x=>x.name).join(", ")}</span></div>}
                  {ttPreview.removed.length>0&&<div style={{color:"#B45309"}}>➖ ไม่มีในไฟล์ใหม่ <b>{ttPreview.removed.length}</b> คน: {ttPreview.removed.map(x=>x.name).join(", ")}</div>}
                </div>
                <div style={{display:"flex",gap:8,marginTop:12}}>
                  <button className="btn bx" onClick={()=>setTtPreview(null)}>ยกเลิก</button>
                  <button className="btn bg" disabled={ttUpSaving} onClick={confirmTtUpload}>💾 {ttUpSaving?"กำลังบันทึก...":"ยืนยันใช้ตารางสอนนี้"}</button>
                </div>
              </div>
            )}
            {ttMsg&&<div style={{color:"var(--G)",fontWeight:700,fontSize:13,marginTop:10}}>{ttMsg}</div>}
          </div>

          <div className="card">
            <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>② จับคู่ผู้ใช้กับตารางสอน</h3>
            <p style={{fontSize:13,color:"var(--TS)",marginBottom:12}}>
              ระบบจับคู่จากชื่อ-นามสกุลอัตโนมัติ ถ้าจับคู่ไม่ได้หรือผิด ให้เลือกเองแล้วกดบันทึก ครูที่ไม่มีตารางสอนจะไม่อยู่ในกล่องจุ่ม
            </p>
            <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:12}}>
              <span style={{fontSize:13,fontWeight:700,color:ttUnmatched?"#B45309":"var(--G)"}}>{ttUnmatched?`⚠️ ยังจับคู่ไม่ได้ ${ttUnmatched} คน`:"✅ จับคู่ครบทุกคน"} จากครู {ttRows.length} คน</span>
              <div style={{marginLeft:"auto",display:"flex",gap:6}}>
                {[["unmatched","ยังไม่จับคู่"],["all","ทั้งหมด"]].map(([k,lb])=>(
                  <button key={k} onClick={()=>setTtFilter(k)} style={{padding:"4px 12px",borderRadius:20,border:`1.5px solid ${ttFilter===k?"var(--P)":"var(--BD)"}`,background:ttFilter===k?"var(--P)":"#fff",color:ttFilter===k?"#fff":"#374151",fontSize:12,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)"}}>{lb}</button>
                ))}
              </div>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:6,marginBottom:16}}>
              {ttRows.filter(r=>ttFilter==="all"||!r.tt).map(({t,auto,tt:row})=>(
                <div key={t.id} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:row?"#F9FAFB":"#FFFBEB",border:`1px solid ${row?"transparent":"#FDE68A"}`,borderRadius:8,padding:"8px 12px"}}>
                  <span style={{flex:"1 1 220px",fontWeight:600,fontSize:13.5}}>👩‍🏫 {t.displayName}{t.subjectGroup&&<span style={{fontSize:11,color:"var(--TS)",fontWeight:500}}> · {groupLabel(t)}</span>}</span>
                  <select className="inp" style={{flex:"1 1 260px",width:"auto"}} value={ttMap[t.id]||""} onChange={e=>setTtMap(p=>({...p,[t.id]:e.target.value}))}>
                    <option value="">{auto?`อัตโนมัติ: ${auto.code} ${auto.name}`:"- จับคู่อัตโนมัติไม่ได้ -"}</option>
                    <option value="none">ไม่มีตารางสอน (ไม่ร่วมจุ่ม)</option>
                    {ttMap[t.id]&&ttMap[t.id]!=="none"&&!tt.list.some(x=>x.code===ttMap[t.id])&&<option value={ttMap[t.id]}>{ttMap[t.id]} (ไม่มีในตารางสอนปัจจุบัน)</option>}
                    {tt.list.map(x=><option key={x.code} value={x.code}>{x.code} {x.name}</option>)}
                  </select>
                </div>
              ))}
              {ttFilter==="unmatched"&&!ttUnmatched&&<div style={{fontSize:13,color:"var(--TS)",background:"#F9FAFB",borderRadius:8,padding:"10px 12px"}}>ไม่มีครูที่ต้องจับคู่เพิ่ม</div>}
            </div>
            <button onClick={saveTimetableMap} disabled={ttSaving} className="btn bp">💾 {ttSaving?"กำลังบันทึก...":"บันทึกการจับคู่ตารางสอน"}</button>
          </div>

          <div className="card">
            <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>③ โยกคาบ / ยกเว้นรายวัน</h3>
            <p style={{fontSize:13,color:"var(--TS)",marginBottom:12}}>ใช้เมื่อมีการโยกหรือสลับคาบเฉพาะวัน — มีผลเฉพาะวันที่เลือก วันอื่นยังใช้ตารางสอนปกติ · กดที่คาบเพื่อสลับ ว่าง ⇄ ไม่ว่าง (บันทึกทันที) กดซ้ำเพื่อยกเลิก</p>
            <div className="g3" style={{marginBottom:12}}>
              <div className="frow">
                <label className="flbl">ครู</label>
                <select className="inp" value={exUser} onChange={e=>setExUser(e.target.value)}>
                  <option value="">- เลือกครู -</option>
                  {supTeachers.map(t=><option key={t.id} value={t.id}>{t.displayName}</option>)}
                </select>
              </div>
              <div className="frow">
                <label className="flbl">วันที่</label>
                <input className="inp" type="date" value={exDate} min={today()} onChange={e=>setExDate(e.target.value)}/>
              </div>
              <div className="frow">
                <label className="flbl">หมายเหตุ (ไม่บังคับ)</label>
                <input className="inp" value={exNote} onChange={e=>setExNote(e.target.value)} placeholder="เช่น สลับคาบกับครู..."/>
              </div>
            </div>
            {exTeacher&&exDate&&(!isSchoolDay(exDate)
              ? <div style={{fontSize:13,color:"#B45309",marginBottom:12}}>วันที่เลือกเป็นวันเสาร์–อาทิตย์</div>
              : <>
                {!timetableOf(exTeacher,tt)&&<div style={{fontSize:12,color:"#B45309",marginBottom:8}}>⚠️ ครูท่านนี้ไม่มีข้อมูลตารางสอน — คาบที่ไม่ได้ตั้งว่า "ว่าง" จะไม่อยู่ในกล่องจุ่ม</div>}
                <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(92px,1fr))",gap:8,marginBottom:14}}>
                  {TIME_SLOTS.map((t,i)=>{
                    const p=i+1, ex=exceptionAt(exTeacher,exDate,p,tt), busy=teachingAt(exTeacher,exDate,t,tt)!==false;
                    return <button key={t} disabled={exBusy} onClick={()=>toggleException(p)}
                      style={{padding:"9px 4px",borderRadius:9,border:`1.5px ${ex?"dashed":"solid"} ${ex?"#7C3AED":busy?"#FECACA":"#A7F3D0"}`,background:busy?"#FEF2F2":"#F0FDF4",cursor:exBusy?"wait":"pointer",fontFamily:"var(--font-th)",display:"flex",flexDirection:"column",alignItems:"center",gap:2}}>
                      <span style={{fontSize:13,fontWeight:700,color:"var(--T)"}}>คาบ {p}</span>
                      <span style={{fontSize:11,fontWeight:700,color:busy?"#B91C1C":"#065F46"}}>{busy?"ไม่ว่าง":"ว่าง"}</span>
                      {ex&&<span style={{fontSize:10,fontWeight:700,color:"#7C3AED"}}>🔁 โยก</span>}
                    </button>;
                  })}
                </div>
              </>)}
            <h4 style={{fontWeight:700,fontSize:14,color:"var(--P)",marginBottom:8}}>รายการโยกที่จะมีผล ({upcomingExc.length})</h4>
            {upcomingExc.length===0
              ? <div style={{fontSize:13,color:"var(--TS)",background:"#F9FAFB",borderRadius:8,padding:"10px 12px"}}>ยังไม่มีรายการโยก</div>
              : <div style={{display:"flex",flexDirection:"column",gap:6}}>
                  {upcomingExc.map(e=>{
                    const u=users.find(x=>x.id===e.userId);
                    return (
                      <div key={e.id} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#FAF5FF",border:"1px solid #E9D5FF",borderRadius:8,padding:"8px 12px",fontSize:13}}>
                        <span style={{fontWeight:700,minWidth:96}}>{fmtDate(e.date)}</span>
                        <span style={{fontWeight:700,color:"#6D28D9"}}>คาบ {e.period}</span>
                        <span style={{flex:"1 1 160px",fontWeight:600}}>{u?.displayName||e.userName||"(ไม่พบผู้ใช้)"}</span>
                        <span style={{fontSize:12,fontWeight:700,borderRadius:10,padding:"2px 10px",background:e.status==="busy"?"#FEE2E2":"#D1FAE5",color:e.status==="busy"?"#991B1B":"#065F46"}}>{e.status==="busy"?"ไม่ว่าง":"ว่าง"}</span>
                        {e.note&&<span style={{fontSize:12,color:"var(--TS)"}}>{e.note}</span>}
                        <button onClick={()=>removeException(e.id)} className="btn br" style={{padding:"5px 9px",fontSize:12,marginLeft:"auto"}} aria-label="ลบ">✕</button>
                      </div>
                    );
                  })}
                </div>}
            {pastExcCount>0&&<button onClick={clearPastExc} className="btn bx" style={{marginTop:10,fontSize:12}}>🧹 ลบรายการที่ผ่านมาแล้ว ({pastExcCount})</button>}
          </div>
        </div>
      )}
      {tab==="terms"&&(
        <div className="card" style={{maxWidth:760}}>
          <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>ภาคเรียน / ปีการศึกษา</h3>
          <p style={{fontSize:13,color:"var(--TS)",marginBottom:16}}>กำหนดช่วงวันของแต่ละภาคเรียน ระบบจะแยกข้อมูลการนิเทศ (Dashboard, สรุปผล, ตาราง) ตามวันที่นิเทศที่อยู่ในช่วงนั้น</p>
          {termList.length===0&&<div style={{padding:"18px",textAlign:"center",color:"var(--TS)",fontSize:13,background:"#F9FAFB",borderRadius:10,marginBottom:12}}>ยังไม่ได้กำหนดภาคเรียน — กด "เพิ่มภาคเรียน" เพื่อเริ่ม</div>}
          <div style={{display:"flex",flexDirection:"column",gap:10,marginBottom:14}}>
            {termList.map(t=>(
              <div key={t.id} style={{display:"flex",gap:10,alignItems:"flex-end",flexWrap:"wrap",background:t.id===defaultTermId(termList)?"#EEF2FF":"#F9FAFB",borderRadius:10,padding:"12px 14px",border:"1px solid var(--BD)"}}>
                <div className="frow" style={{marginBottom:0,width:110}}>
                  <label className="flbl">ภาคเรียนที่</label>
                  <select className="inp" value={t.term} onChange={e=>updateTerm(t.id,"term",Number(e.target.value))}>
                    <option value={1}>1</option><option value={2}>2</option>
                  </select>
                </div>
                <div className="frow" style={{marginBottom:0,width:120}}>
                  <label className="flbl">ปีการศึกษา (พ.ศ.)</label>
                  <input className="inp" inputMode="numeric" maxLength={4} value={t.year} onChange={e=>updateTerm(t.id,"year",e.target.value.replace(/\D/g,""))} placeholder={String(thisBE)}/>
                </div>
                <div className="frow" style={{marginBottom:0,flex:"1 1 150px"}}>
                  <label className="flbl">วันเริ่มต้น</label>
                  <input className="inp" type="date" value={t.start} onChange={e=>updateTerm(t.id,"start",e.target.value)}/>
                </div>
                <div className="frow" style={{marginBottom:0,flex:"1 1 150px"}}>
                  <label className="flbl">วันสิ้นสุด</label>
                  <input className="inp" type="date" value={t.end} onChange={e=>updateTerm(t.id,"end",e.target.value)}/>
                </div>
                <button onClick={()=>removeTerm(t.id)} className="btn br" style={{padding:"9px 11px",fontSize:12}} aria-label="ลบภาคเรียน">🗑️</button>
                {t.start&&t.end&&<div style={{width:"100%",fontSize:12,color:"var(--TS)"}}>{termLabel(t)}: {fmtDate(t.start)} – {fmtDate(t.end)}{t.id===defaultTermId(termList)&&<b style={{color:"var(--P)"}}> · ภาคเรียนปัจจุบัน</b>}</div>}
              </div>
            ))}
          </div>
          <button onClick={addTerm} className="btn bx" style={{width:"100%",padding:"11px",border:"2px dashed #C7D2FE",marginBottom:14}}>➕ เพิ่มภาคเรียน</button>
          {termMsg&&<div style={{color:termMsg.t==="s"?"var(--G)":"var(--R)",fontWeight:700,fontSize:13,marginBottom:10}}>{termMsg.s}</div>}
          <button onClick={saveTerms} disabled={termSaving} className="btn bp">💾 {termSaving?"กำลังบันทึก...":"บันทึกภาคเรียน"}</button>
        </div>
      )}
      {tab==="structure"&&(
        <div>
          {str.map((d,di)=>(
            <div key={d.id} className="card" style={{marginBottom:14,borderLeft:"4px solid var(--P)"}}>
              <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12}}>
                <input className="inp" value={d.name} onChange={e=>updateDomain(d.id,e.target.value)} style={{fontWeight:700,fontSize:15,flex:1}}/>
                <button onClick={()=>removeDomain(d.id)} className="btn br" style={{padding:"7px 10px",fontSize:12}}>🗑️ ลบหมวด</button>
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                {d.items.map((item,ii)=>(
                  <div key={item.id} style={{display:"flex",gap:8,alignItems:"center",background:"#F9FAFB",borderRadius:8,padding:"8px 12px"}}>
                    <span style={{color:"var(--TS)",fontSize:12,minWidth:20}}>{ii+1}.</span>
                    <input className="inp" value={item.name} onChange={e=>updateItem(d.id,item.id,"name",e.target.value)} style={{flex:1}}/>
                    <div style={{display:"flex",alignItems:"center",gap:6,whiteSpace:"nowrap"}}>
                      <span style={{fontSize:12,color:"var(--TS)"}}>คะแนนเต็ม</span>
                      <input className="inp" type="number" min="1" max="100" value={item.maxScore} onChange={e=>updateItem(d.id,item.id,"maxScore",parseInt(e.target.value)||1)} style={{width:60,textAlign:"center"}}/>
                    </div>
                    <button onClick={()=>removeItem(d.id,item.id)} className="btn br" style={{padding:"6px 8px",fontSize:11}}>✕</button>
                  </div>
                ))}
              </div>
              <button onClick={()=>addDomain(d.id)} className="btn bx" style={{marginTop:10,fontSize:12}}>➕ เพิ่มรายการย่อย</button>
            </div>
          ))}
          <button onClick={addDomain2} className="btn bx" style={{marginBottom:16,width:"100%",padding:"12px",border:"2px dashed #C7D2FE"}}>➕ เพิ่มหมวดหมู่ใหม่</button>
          {strMsg&&<div style={{color:"var(--G)",fontWeight:700,fontSize:13,marginBottom:10}}>{strMsg}</div>}
          <button onClick={saveStructure} disabled={strSaving} className="btn bg" style={{display:"block",width:"100%",padding:"12px",fontSize:15}}>💾 {strSaving?"กำลังบันทึก...":"บันทึกโครงสร้างเกณฑ์ประเมิน"}</button>
        </div>
      )}
      {tab==="experts"&&(
        <div className="card" style={{maxWidth:720}}>
          <h3 style={{fontWeight:700,fontSize:15,marginBottom:4}}>🎓 ผู้ทรงคุณวุฒิ (บุคคลภายนอก)</h3>
          <p style={{fontSize:13,color:"var(--TS)",marginBottom:14,lineHeight:1.6}}>
            ไม่มีบัญชีเข้าระบบ และไม่อยู่ในกล่องจุ่ม · ใส่แทนกรรมการท่านใดก็ได้ที่หน้า <b>สรุปผล</b> (ปุ่ม ✏️ กรรมการ)
            · ผู้ดูแลระบบกรอกคะแนนแทนที่เมนู <b>ประเมิน</b> · คะแนนเฉลี่ยรวมเท่ากับกรรมการท่านอื่น
          </p>
          <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"flex-end",marginBottom:14}}>
            <div className="frow" style={{marginBottom:0,flex:"1 1 200px"}}><label className="flbl">ชื่อ-สกุล *</label>
              <input className="inp" value={exName} maxLength={120} onChange={e=>setExName(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")addExpert();}} placeholder="เช่น ดร.สมศรี ใจงาม"/></div>
            <div className="frow" style={{marginBottom:0,flex:"1 1 200px"}}><label className="flbl">ตำแหน่ง / หน่วยงาน</label>
              <input className="inp" value={exPos} maxLength={160} onChange={e=>setExPos(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")addExpert();}} placeholder="เช่น ศึกษานิเทศก์ สพม.ลพบุรี"/></div>
            <button type="button" onClick={addExpert} disabled={exSaving} className="btn bx">➕ เพิ่มและบันทึก</button>
          </div>
          {experts.length===0
            ? <p style={{color:"#9CA3AF",fontSize:13,marginBottom:10}}>ยังไม่มีรายชื่อ</p>
            : <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:4}}>
                {experts.map(e=>(
                  <div key={e.id} style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",background:"#F5F3FF",border:"1px solid #DDD6FE",borderRadius:10,padding:"8px 10px"}}>
                    <span style={{fontSize:18}}>🎓</span>
                    <input className="inp" value={e.name} maxLength={120} aria-label="ชื่อ-สกุล" onChange={ev=>setExperts(p=>p.map(x=>x.id===e.id?{...x,name:ev.target.value}:x))} style={{flex:"1 1 180px",padding:"6px 10px",fontSize:13.5,fontWeight:700}}/>
                    <input className="inp" value={e.position||""} maxLength={160} aria-label="ตำแหน่ง / หน่วยงาน" placeholder="ตำแหน่ง / หน่วยงาน" onChange={ev=>setExperts(p=>p.map(x=>x.id===e.id?{...x,position:ev.target.value}:x))} style={{flex:"1 1 180px",padding:"6px 10px",fontSize:13}}/>
                    <button onClick={()=>removeExpert(e)} disabled={exSaving}
                      aria-label={`ลบ ${e.name}`} style={{background:"none",border:"none",cursor:"pointer",color:"#EF4444",fontSize:16}}>✕</button>
                  </div>
                ))}
              </div>}
          <p style={{fontSize:12,color:"var(--TS)",margin:"8px 0 0"}}>กด "เพิ่มและบันทึก" / ✕ แล้วบันทึกทันที · แก้ชื่อที่นี่จะมีผลกับการเลือกครั้งต่อไป — รายการนิเทศที่บันทึกไว้แล้วยังใช้ชื่อเดิม (เลือกใหม่ในหน้าสรุปผลเพื่ออัปเดต)</p>
          {exMsg&&<div style={{fontSize:13,fontWeight:600,marginTop:10,color:exMsg.startsWith("⚠️")?"#B45309":"var(--G)"}}>{exMsg}</div>}
          {exDirty&&<div style={{fontSize:13,fontWeight:700,marginTop:10,color:"#B45309"}}>⚠️ มีการแก้ชื่อ/ตำแหน่งที่ยังไม่ได้บันทึก</div>}
          <button onClick={saveExperts} disabled={exSaving||!exDirty} className="btn bp" style={{marginTop:14}}>💾 {exSaving?"กำลังบันทึก...":"บันทึกการแก้ไข"}</button>
        </div>
      )}
      {tab==="draw"&&<DrawStatusPanel settings={settings} users={users} bookings={bookings} onUpdateBooking={onUpdateBooking}/>}
      {tab==="blocked"&&(
        <div className="g2" style={{alignItems:"start"}}>
          <div className="card">
            <h4 style={{fontWeight:700,fontSize:14,marginBottom:4}}>1) เลือกสาเหตุ</h4>
            <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:8}}>
              {BLOCK_REASONS.map(r=>(
                <button key={r} type="button" onClick={()=>setBdReason(r)}
                  style={{padding:"4px 11px",borderRadius:99,fontSize:12,fontWeight:600,cursor:"pointer",fontFamily:"var(--font-th)",border:`1.5px solid ${bdReason===r?"#DC2626":"var(--BD)"}`,background:bdReason===r?"#FEE2E2":"var(--W)",color:bdReason===r?"#991B1B":"var(--T)"}}>{r}</button>
              ))}
            </div>
            <input className="inp" value={bdReason} maxLength={120} onChange={e=>setBdReason(e.target.value)} placeholder="หรือพิมพ์สาเหตุเอง เช่น วันพ่อแห่งชาติ, กีฬาสี" aria-label="สาเหตุที่ปิดทำการ"/>
            <h4 style={{fontWeight:700,fontSize:14,margin:"16px 0 4px"}}>2) คลิกวันในปฏิทิน</h4>
            <p style={{fontSize:12,color:"var(--TS)",marginBottom:10}}>คลิกวันที่ยังไม่ปิด = ปิดด้วยสาเหตุข้างบน · คลิกวันที่ปิดอยู่ = ยกเลิก</p>
            <MiniCal year={bdCalY} month={bdCalM}
              onPrev={()=>{if(bdCalM===0){setBDCalY(y=>y-1);setBDCalM(11);}else setBDCalM(m=>m-1);}}
              onNext={()=>{if(bdCalM===11){setBDCalY(y=>y+1);setBDCalM(0);}else setBDCalM(m=>m+1);}}
              renderCell={(day,ds)=>{
                const isBlk=ds in blockedSet;
                return <button key={ds} onClick={()=>toggleBlocked(ds)} title={isBlk?(blockedSet[ds]||"ปิดทำการ"):undefined}
                  style={{position:"relative",width:"100%",aspectRatio:"1",border:`1.5px solid ${isBlk?"#EF4444":"var(--BD)"}`,background:isBlk?"#FEE2E2":isSchoolDay(ds)?"var(--W)":"#F9FAFB",color:isBlk?"#991B1B":isSchoolDay(ds)?"var(--T)":"#CBD5E1",borderRadius:6,cursor:"pointer",fontSize:12,fontFamily:"var(--font-th)",fontWeight:isBlk?700:400,padding:0}}>
                  {day}{isBlk&&<span style={{position:"absolute",left:0,right:0,bottom:1,fontSize:8.5,lineHeight:1}}>ปิด</span>}
                </button>;
              }}/>
            <h4 style={{fontWeight:700,fontSize:14,margin:"16px 0 6px"}}>หรือเพิ่มเป็นช่วงวันที่</h4>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"flex-end"}}>
              <div className="frow" style={{marginBottom:0,flex:"1 1 130px"}}><label className="flbl">ตั้งแต่</label><input type="date" className="inp" value={bdFrom} onChange={e=>setBdFrom(e.target.value)}/></div>
              <div className="frow" style={{marginBottom:0,flex:"1 1 130px"}}><label className="flbl">ถึง (ไม่ใส่ = วันเดียว)</label><input type="date" className="inp" value={bdTo} min={bdFrom||undefined} onChange={e=>setBdTo(e.target.value)}/></div>
              <button type="button" onClick={addBlockedRange} className="btn bx" style={{flex:"1 1 100%"}}>➕ เพิ่มช่วงนี้ ({bdReason||"ไม่ระบุสาเหตุ"})</button>
            </div>
          </div>
          <div className="card">
            <h4 style={{fontWeight:700,fontSize:14,marginBottom:4,color:"var(--R)"}}>🚫 วันที่ปิดทำการ ({blocked.length})</h4>
            <p style={{fontSize:12,color:"var(--TS)",marginBottom:10}}>แก้สาเหตุได้ในช่องของแต่ละวัน · ครูจะเห็นวันและสาเหตุในปฏิทินจองเวลา</p>
            {blocked.length===0?<p style={{color:"#9CA3AF",fontSize:13}}>ยังไม่มีวันที่กำหนด</p>:(
              <div style={{display:"flex",flexDirection:"column",gap:6,maxHeight:460,overflowY:"auto"}}>
                {blocked.map(b=>(
                  <div key={b.date} style={{display:"flex",alignItems:"center",gap:8,background:b.date<today()?"#F8FAFC":"#FEF2F2",borderRadius:8,padding:"6px 8px 6px 12px",opacity:b.date<today()?.7:1}}>
                    <span style={{fontWeight:700,color:"#991B1B",fontSize:13,minWidth:88,flexShrink:0}}>{fmtDate(b.date)}</span>
                    <input className="inp" value={b.reason} maxLength={120} onChange={e=>setBlockedReason(b.date,e.target.value)} placeholder="สาเหตุ" aria-label={`สาเหตุวันที่ ${fmtDate(b.date)}`} style={{padding:"6px 10px",fontSize:13,flex:1,minWidth:0}}/>
                    <button onClick={()=>toggleBlocked(b.date)} aria-label={`ยกเลิกวันปิด ${fmtDate(b.date)}`} style={{background:"none",border:"none",cursor:"pointer",color:"#EF4444",fontSize:16,flexShrink:0}}>✕</button>
                  </div>
                ))}
              </div>
            )}
            {bdMsg&&<div style={{fontSize:13,fontWeight:600,marginTop:10,color:bdMsg.startsWith("⚠️")?"#B45309":"var(--G)"}}>{bdMsg}</div>}
            <button onClick={saveBlocked} disabled={bdSaving} className="btn br" style={{marginTop:14,width:"100%"}}>
              {bdSaving?"กำลังบันทึก...":"💾 บันทึกวันปิดทำการ"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileTab({ currentUser }) {
  const [displayName, setDisplayName] = useState(currentUser.displayName || "");
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [cfmPw, setCfmPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [pwMsg, setPwMsg] = useState("");
  const [pwErr, setPwErr] = useState("");
  const [savingPw, setSavingPw] = useState(false);

  const saveProfile = async () => {
    if (!displayName.trim()) return;
    setSaving(true);
    try {
      await updateDoc(userRef(currentUser.id), { displayName: displayName.trim() });
      setMsg("✅ อัปเดตข้อมูลเรียบร้อยแล้ว");
      setTimeout(() => setMsg(""), 3000);
    } catch (e) { console.error(e); }
    setSaving(false);
  };

  const changePassword = async () => {
    setPwErr(""); setPwMsg("");
    if (!curPw) { setPwErr("กรุณากรอกรหัสผ่านปัจจุบัน"); return; }
    if (newPw.length < MIN_PASSWORD) { setPwErr(`รหัสผ่านใหม่ต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`); return; }
    if (newPw !== cfmPw) { setPwErr("รหัสผ่านใหม่ไม่ตรงกัน"); return; }
    setSavingPw(true);
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, curPw));
      await updatePassword(auth.currentUser, newPw);
      if (currentUser.mustChangePassword) await updateDoc(userRef(currentUser.id), { mustChangePassword:false });
      setPwMsg("✅ เปลี่ยนรหัสผ่านสำเร็จแล้ว");
      setCurPw(""); setNewPw(""); setCfmPw("");
      setTimeout(() => setPwMsg(""), 3000);
    } catch (e) { setPwErr(e.code==="auth/invalid-credential"||e.code==="auth/wrong-password" ? "รหัสผ่านปัจจุบันไม่ถูกต้อง" : authErrorText(e)); }
    setSavingPw(false);
  };

  return (
    <div style={{ maxWidth: 540 }}>
  <PageHeader icon="👤" title="โปรไฟล์ของฉัน" subtitle={currentUser.email}/>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ fontWeight: 700, color: "var(--P)", marginBottom: 18, fontSize: 16 }}>👤 ข้อมูลส่วนตัว</h3>
        <div style={{ display:"flex", alignItems:"center", gap:16, marginBottom:20, padding:"14px 16px", background:"var(--PL)", borderRadius:8 }}>
          <div style={{ width:52, height:52, borderRadius:"50%", background:ROLE_COLOR[getPrimaryRole(currentUser)], display:"flex", alignItems:"center", justifyContent:"center", color:"#fff", fontSize:20, fontWeight:700 }}>
            {currentUser.displayName?.slice(0,1) || "?"}
          </div>
          <div>
            <div style={{ fontWeight:700, fontSize:16 }}>{currentUser.displayName}</div>
            <div style={{ fontSize:13, color:"var(--TS)" }}>{getRoleLabel(currentUser)} · {currentUser.email}</div>
          </div>
        </div>
        <div className="frow"><label className="flbl">อีเมล (ไม่สามารถแก้ไขได้)</label><input className="inp" value={currentUser.email} disabled style={{ background:"#F3F4F6", color:"#9CA3AF" }}/></div>
        <div className="frow"><label className="flbl">ชื่อ-นามสกุล</label><input className="inp" value={displayName} onChange={e => setDisplayName(e.target.value)}/></div>
        {msg && <div style={{ color:"var(--G)", fontWeight:700, fontSize:13, marginBottom:10 }}>{msg}</div>}
        <button onClick={saveProfile} disabled={saving} className="btn bp">💾 {saving ? "กำลังบันทึก..." : "บันทึกข้อมูล"}</button>
      </div>
      <div className="card">
        <h3 style={{ fontWeight:700, color:"var(--P)", marginBottom:6, fontSize:16 }}>🔑 เปลี่ยนรหัสผ่าน</h3>
        <p style={{ fontSize:13, color:"var(--TS)", marginBottom:18 }}>กรอกรหัสเดิมก่อนแล้วตั้งรหัสใหม่</p>
        <div className="frow">
          <label className="flbl">รหัสผ่านปัจจุบัน</label>
          <div style={{ position:"relative" }}>
            <input className="inp" type={showPw?"text":"password"} value={curPw} onChange={e=>{setCurPw(e.target.value);setPwErr("");}} placeholder="กรอกรหัสผ่านปัจจุบัน" style={{paddingRight:44}}/>
            <button onClick={()=>setShowPw(!showPw)} style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:17,padding:0,lineHeight:1}}>{showPw?"🙈":"👁️"}</button>
          </div>
        </div>
        <div className="frow"><label className="flbl">รหัสผ่านใหม่</label><input className="inp" type={showPw?"text":"password"} value={newPw} onChange={e=>{setNewPw(e.target.value);setPwErr("");}} placeholder="อย่างน้อย 6 ตัวอักษร"/></div>
        <div className="frow"><label className="flbl">ยืนยันรหัสผ่านใหม่</label>
          <input className="inp" type={showPw?"text":"password"} value={cfmPw}
            onChange={e=>{setCfmPw(e.target.value);setPwErr("");}}
            style={{borderColor:cfmPw&&newPw&&cfmPw!==newPw?"#ef4444":"var(--BD)"}}
            onKeyDown={e=>e.key==="Enter"&&changePassword()}/>
        </div>
        {newPw.length>0&&<div style={{fontSize:12,marginBottom:12,color:newPw.length<MIN_PASSWORD?"#ef4444":newPw.length<8?"#f59e0b":"#10b981"}}>{newPw.length<MIN_PASSWORD?"⚠️ สั้นเกินไป":newPw.length<8?"🟡 ปานกลาง":"🟢 แข็งแกร่ง"}</div>}
        {pwErr&&<div style={{background:"#FEE2E2",color:"#991B1B",borderRadius:8,padding:"9px 13px",marginBottom:12,fontSize:13,fontWeight:600}}>⚠️ {pwErr}</div>}
        {pwMsg&&<div style={{background:"#D1FAE5",color:"#065F46",borderRadius:8,padding:"9px 13px",marginBottom:12,fontSize:13,fontWeight:600}}>{pwMsg}</div>}
        <button onClick={changePassword} disabled={savingPw} style={{width:"100%",padding:"11px",borderRadius:9,border:"none",background:savingPw?"#94a3b8":"#6366f1",color:"#fff",fontWeight:700,fontSize:14,cursor:savingPw?"wait":"pointer",fontFamily:"var(--font-th)"}}>
          🔐 {savingPw?"กำลังบันทึก...":"เปลี่ยนรหัสผ่าน"}
        </button>
      </div>
    </div>
  );
}

// ─── บังคับตั้งรหัสผ่านใหม่ หลังเข้าสู่ระบบด้วยรหัสชั่วคราว ───
function ForceChangePassword({ currentUser, onLogout }) {
  const [pw1,setPw1]=useState(""), [pw2,setPw2]=useState(""), [show,setShow]=useState(false);
  const [err,setErr]=useState(""), [saving,setSaving]=useState(false);
  const save = async () => {
    setErr("");
    if(pw1.length<MIN_PASSWORD){setErr(`รหัสผ่านใหม่ต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`);return;}
    if(pw1!==pw2){setErr("รหัสผ่านทั้งสองช่องไม่ตรงกัน");return;}
    setSaving(true);
    try {
      await updatePassword(auth.currentUser, pw1);
      await updateDoc(userRef(currentUser.id),{mustChangePassword:false});
    } catch (e) { setErr(authErrorText(e)); setSaving(false); }
  };
  return (
    <div className="card" style={{maxWidth:440,margin:"40px auto"}}>
      <div style={{fontSize:34,textAlign:"center"}}>🔑</div>
      <h2 style={{fontWeight:800,fontSize:19,color:"#172554",textAlign:"center",margin:"6px 0 4px"}}>ตั้งรหัสผ่านใหม่</h2>
      <p style={{fontSize:13,color:"var(--TS)",textAlign:"center",marginBottom:18}}>คุณเข้าสู่ระบบด้วยรหัสผ่านชั่วคราว กรุณาตั้งรหัสผ่านใหม่ก่อนใช้งาน</p>
      <div className="frow"><label className="flbl">รหัสผ่านใหม่</label>
        <div style={{position:"relative"}}>
          <input className="inp" type={show?"text":"password"} value={pw1} onChange={e=>{setPw1(e.target.value);setErr("");}} placeholder="อย่างน้อย 6 ตัวอักษร" autoComplete="new-password" style={{paddingRight:44}}/>
          <button type="button" onClick={()=>setShow(!show)} aria-label={show?"ซ่อนรหัสผ่าน":"แสดงรหัสผ่าน"} style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:16,padding:0,lineHeight:1}}>{show?"🙈":"👁️"}</button>
        </div>
      </div>
      <div className="frow"><label className="flbl">ยืนยันรหัสผ่านใหม่</label>
        <input className="inp" type={show?"text":"password"} value={pw2} onChange={e=>{setPw2(e.target.value);setErr("");}} onKeyDown={e=>e.key==="Enter"&&save()} autoComplete="new-password"/>
      </div>
      {err&&<div style={{background:"#FEE2E2",color:"#991B1B",borderRadius:10,padding:"9px 13px",marginBottom:12,fontSize:13,fontWeight:600}}>⚠️ {err}</div>}
      <button onClick={save} disabled={saving} className="btn bp" style={{width:"100%",padding:12,fontSize:15}}>💾 {saving?"กำลังบันทึก...":"บันทึกรหัสผ่านใหม่"}</button>
      <button onClick={onLogout} className="btn bo" style={{width:"100%",marginTop:8,fontSize:13}}>ออกจากระบบ</button>
    </div>
  );
}

// ═══════════════════════════════════════════════
//  USERS TAB
// ═══════════════════════════════════════════════
const ROLE_META = {
  admin:    { label:"ผู้บริหาร",    icon:"👔", color:"#6366f1", bg:"#eef2ff" },
  teacher:  { label:"ครูผู้สอน",   icon:"👩‍🏫", color:"#0ea5e9", bg:"#e0f2fe" },
  sysadmin: { label:"ผู้ดูแลระบบ", icon:"🔧", color:"#f59e0b", bg:"#fef9c3" },
};

function UAvatar({ name, role, size=40 }) {
  const m = ROLE_META[role] || ROLE_META.teacher;
  return (
    <div style={{ width:size, height:size, borderRadius:"50%", background:m.bg, border:`2px solid ${m.color}`, display:"flex", alignItems:"center", justifyContent:"center", color:m.color, fontWeight:800, fontSize:size*0.38, flexShrink:0 }}>
      {name?.slice(0,1)?.toUpperCase()||"?"}
    </div>
  );
}

function UserModal({ user, onClose, onSave }) {
  const isEdit = !!user?.id;
  const initRoles = Array.isArray(user?.roles)&&user.roles.length ? user.roles : user?.role ? [user.role] : ["teacher"];
  const [form, setForm] = useState({ displayName:user?.displayName||"", email:user?.email||"", roles:initRoles, password:"", subjectGroup:user?.subjectGroup||"", subjectTrack:user?.subjectTrack||"" });
  const [loading, setLoading] = useState(false);
  const set = k => e => setForm(f=>({...f,[k]:e.target.value}));
  const toggleRole = (role) => setForm(f => {
    const has = f.roles.includes(role);
    if (has && f.roles.length === 1) return f;
    return { ...f, roles: has ? f.roles.filter(r=>r!==role) : [...f.roles, role] };
  });
  const handleSave = async () => {
    if(!form.displayName.trim()||!form.email.trim()) { alert("กรุณากรอกชื่อและอีเมล"); return; }
    setLoading(true);
    try { await onSave({...form, id:user?.id}); onClose(); }
    catch(e) { alert("เกิดข้อผิดพลาด: " + e.message); }
    finally { setLoading(false); }
  };
  const inp = { width:"100%", padding:"9px 12px", borderRadius:8, border:"1.5px solid var(--BD)", fontSize:14, background:"var(--W)", color:"inherit", outline:"none", boxSizing:"border-box", fontFamily:"var(--font-th)" };
  const lbl = { fontSize:12, fontWeight:700, color:"var(--TS)", marginBottom:4, display:"block" };
  return (
    <div style={{position:"fixed",inset:0,background:"rgba(30,58,138,.3)",backdropFilter:"blur(4px)",zIndex:9999,display:"flex",alignItems:"center",justifyContent:"center",padding:16,animation:"fadeUp .2s ease-out"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:"var(--W)",borderRadius:20,width:"100%",maxWidth:460,boxShadow:"0 24px 64px rgba(30,58,138,.22)",overflow:"hidden"}}>
        <div style={{background:"linear-gradient(135deg,#1E3A8A 0%,#1E2F6B 100%)",padding:"20px 24px",color:"#fff",display:"flex",alignItems:"center",justifyContent:"space-between",position:"relative",overflow:"hidden"}}>
          <div style={{position:"absolute",top:"-30px",right:"-20px",width:100,height:100,borderRadius:"50%",background:"rgba(255,255,255,.07)",pointerEvents:"none"}}/>
          <div style={{fontWeight:800,fontSize:16,display:"flex",alignItems:"center",gap:8,position:"relative"}}>{isEdit?"✏️ แก้ไขผู้ใช้งาน":"➕ เพิ่มผู้ใช้งานใหม่"}</div>
          <button onClick={onClose} style={{background:"rgba(255,255,255,.15)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",borderRadius:8,padding:"4px 11px",cursor:"pointer",fontSize:16,position:"relative"}}>✕</button>
        </div>
        <div style={{padding:"22px 24px",display:"flex",flexDirection:"column",gap:14}}>
          <div><label style={lbl}>ชื่อ-นามสกุล *</label><input style={inp} value={form.displayName} onChange={set("displayName")} placeholder="ชื่อ นามสกุล"/></div>
          <div><label style={lbl}>อีเมล *</label><input style={inp} type="email" value={form.email} onChange={set("email")} placeholder="example@school.ac.th"/></div>
          {!isEdit&&<div><label style={lbl}>รหัสผ่านเริ่มต้น</label><input style={inp} type="password" value={form.password} onChange={set("password")} placeholder="อย่างน้อย 6 ตัวอักษร"/></div>}
          <div>
            <label style={lbl}>บทบาท</label>
            <div style={{display:"flex",flexDirection:"column",gap:6,padding:"10px 12px",border:"1.5px solid var(--BD)",borderRadius:8}}>
              {[{v:"teacher",icon:"👩‍🏫",label:"ครูผู้สอน",color:"#0ea5e9",bg:"#e0f2fe"},{v:"admin",icon:"👔",label:"ผู้บริหาร",color:"#6366f1",bg:"#eef2ff"},{v:"sysadmin",icon:"🔧",label:"ผู้ดูแลระบบ",color:"#f59e0b",bg:"#fef9c3"}].map(({v,icon,label:rl,color,bg})=>{
                const on = form.roles.includes(v);
                return(
                  <label key={v} style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",padding:"7px 10px",borderRadius:7,background:on?bg:"transparent",border:`1.5px solid ${on?color:"var(--BD)"}`}}>
                    <input type="checkbox" checked={on} onChange={()=>toggleRole(v)} style={{width:15,height:15,accentColor:color,cursor:"pointer"}}/>
                    <span style={{fontSize:16}}>{icon}</span>
                    <span style={{fontSize:14,fontWeight:on?700:400,color:on?color:"inherit",fontFamily:"var(--font-th)"}}>{rl}</span>
                  </label>
                );
              })}
            </div>
          </div>
          {form.roles.includes("teacher")&&(
            <div>
              <label style={lbl}>กลุ่มสาระการเรียนรู้</label>
              <select style={inp} value={form.subjectGroup} onChange={set("subjectGroup")}>
                <option value="">-- ไม่ระบุ --</option>
                {SUBJECT_GROUPS.map(g=><option key={g} value={g}>{g}</option>)}
              </select>
            </div>
          )}
          {form.roles.includes("teacher")&&form.subjectGroup===SCI_GROUP&&(
            <div>
              <label style={lbl}>สาขา (กลุ่มวิทยาศาสตร์และเทคโนโลยี)</label>
              <div style={{display:"flex",gap:8}}>
                {SCI_TRACKS.map(tr=>{const on=form.subjectTrack===tr;return(
                  <button key={tr} type="button" onClick={()=>setForm(f=>({...f,subjectTrack:tr}))}
                    style={{flex:1,padding:"10px",borderRadius:9,border:`2px solid ${on?"#0369a1":"var(--BD)"}`,background:on?"#e0f2fe":"transparent",color:on?"#0369a1":"var(--T)",cursor:"pointer",fontSize:14,fontWeight:700,fontFamily:"var(--font-th)"}}>
                    {tr==="วิทยาศาสตร์"?"🔬 ครูวิทยาศาสตร์":"💻 ครูเทคโนโลยี"}
                  </button>);})}
              </div>
              {!form.subjectTrack&&<div style={{fontSize:12,color:"#B45309",marginTop:6}}>⚠️ ยังไม่ระบุสาขา — ระบบจะถือเป็นครูวิทยาศาสตร์</div>}
            </div>
          )}
          <div style={{display:"flex",gap:10,marginTop:4}}>
            <button onClick={onClose} style={{flex:1,padding:"10px",borderRadius:9,border:"1.5px solid var(--BD)",background:"transparent",cursor:"pointer",fontSize:14,fontWeight:600,fontFamily:"var(--font-th)"}}>ยกเลิก</button>
            <button onClick={handleSave} disabled={loading} style={{flex:2,padding:"10px",borderRadius:9,border:"none",background:isEdit?"#6366f1":"#10b981",color:"#fff",cursor:loading?"wait":"pointer",fontSize:14,fontWeight:700,fontFamily:"var(--font-th)"}}>
              {loading?"กำลังบันทึก…":isEdit?"💾 บันทึก":"✅ เพิ่มผู้ใช้งาน"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function USection({ title, icon, color, count, children, emptyText }) {
  return (
    <div style={{background:"var(--BG,#f8fafc)",borderRadius:14,border:"1.5px solid var(--BD)",overflow:"hidden"}}>
      <div style={{display:"flex",alignItems:"center",gap:10,padding:"13px 18px",borderBottom:"1.5px solid var(--BD)",background:"var(--W)"}}>
        <span style={{fontSize:18}}>{icon}</span>
        <span style={{fontWeight:800,fontSize:15,color}}>{title}</span>
        <span style={{marginLeft:"auto",background:color+"22",color,borderRadius:20,padding:"1px 12px",fontSize:12,fontWeight:800,border:`1px solid ${color}44`}}>{count}</span>
      </div>
      <div style={{padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
        {count===0 ? <div style={{textAlign:"center",color:"var(--TS)",fontSize:13,padding:"16px 0"}}>{emptyText}</div> : children}
      </div>
    </div>
  );
}

function UsersTab({ users, resetRequests=[] }) {
  const [modal, setModal] = useState(null);
  const [resetDone, setResetDone] = useState(null); // {user, temp}
  const resetPassword = async (u, req) => {
    if(!u){ if(req&&confirm(`ไม่พบบัญชี ${req.email} ในระบบ ลบคำขอนี้?`)) await deleteDoc(rrRef(req.id)); return; }
    if(!confirm(`ตั้งรหัสผ่านชั่วคราวใหม่ให้ ${u.displayName}?\nรหัสเดิมจะใช้ไม่ได้ทันที`)) return;
    const temp = genTempPassword();
    try {
      await adminApi("setPassword",{id:u.id,password:temp});
      const rid = req?.id || rrIdOf(u.email||"");
      if(req || resetRequests.some(r=>r.id===rid)) await deleteDoc(rrRef(rid));
      setResetDone({user:u,temp});
    } catch (e) { alert("รีเซ็ตไม่สำเร็จ: " + e.message); }
  };
  const keyBtn = u => <button onClick={()=>resetPassword(u)} title="รีเซ็ตรหัสผ่าน" aria-label={`รีเซ็ตรหัสผ่าน ${u.displayName}`} style={{padding:"6px 10px",borderRadius:8,border:"1.5px solid #f59e0b",background:"#fffbeb",color:"#b45309",fontSize:13,cursor:"pointer",fontWeight:700,fontFamily:"var(--font-th)"}}>🔑</button>;
  const updateStatus = id => updateDoc(userRef(id),{approved:true});
  const updateRole   = (id,role) => updateDoc(userRef(id),{role,roles:[role]});
  const removeUser   = id => { if(confirm("ยืนยันการลบผู้ใช้งานรายนี้?")) adminApi("remove",{id}).catch(e=>alert("ลบไม่สำเร็จ: "+e.message)); };
  const handleSave = async ({ id, displayName, email, roles, password, subjectGroup, subjectTrack }) => {
    const ra = Array.isArray(roles) && roles.length ? roles : ["teacher"];
    const sg = ra.includes("teacher") ? (subjectGroup||"") : "";
    const st = sg===SCI_GROUP ? (subjectTrack||"") : "";
    if(id) {
      const em = email.trim().toLowerCase();
      if(em!==(users.find(u=>u.id===id)?.email||"")) await adminApi("setEmail",{id,email:em});
      await updateDoc(userRef(id), { displayName, roles: ra, role: ra[0], subjectGroup: sg, subjectTrack: st });
    } else {
      if((password||"").length<MIN_PASSWORD) throw new Error(`กรุณาตั้งรหัสผ่านเริ่มต้นอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`);
      await adminApi("create",{ email, displayName, password, roles:ra, subjectGroup:sg, subjectTrack:st });
    }
  };
  const pending  = users.filter(u=>!u.approved&&u.role!=="sysadmin");
  const admins   = users.filter(u=>u.approved&&isAdminUser(u)&&u.role!=="sysadmin");
  const teachers = users.filter(u=>u.approved&&u.role==="teacher"&&!isAdminUser(u));
  const sysadms  = users.filter(u=>u.role==="sysadmin");
  const stats = [
    {label:"ผู้ใช้ทั้งหมด",value:users.length,color:"#6366f1"},
    {label:"รอการอนุมัติ",value:pending.length,color:"#f59e0b"},
    {label:"ครูผู้สอน",value:teachers.length,color:"#0ea5e9"},
    {label:"ผู้บริหาร",value:admins.length,color:"#8b5cf6"},
  ];
  return (
    <div style={{maxWidth:860,padding:"0 0 32px"}}>
      <PageHeader icon="👥" title="จัดการผู้ใช้งาน" subtitle="เพิ่ม แก้ไข หรือลบบัญชีผู้ใช้ในระบบ" right={
  <button onClick={()=>setModal({user:{}})} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 18px",borderRadius:10,border:"1.5px solid rgba(255,255,255,.4)",background:"rgba(255,255,255,.15)",color:"#fff",fontWeight:700,fontSize:14,cursor:"pointer",fontFamily:"var(--font-th)",whiteSpace:"nowrap"}}>
    ➕ เพิ่มผู้ใช้งาน
  </button>
}/>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(130px,100%),1fr))",gap:10,marginBottom:22}}>
        {stats.map(s=>(
          <div key={s.label} style={{background:"var(--W)",borderRadius:12,padding:"12px 14px",border:"1.5px solid var(--BD)",textAlign:"center"}}>
            <div style={{fontSize:24,fontWeight:800,color:s.color}}>{s.value}</div>
            <div style={{fontSize:11,color:"var(--TS)",marginTop:2}}>{s.label}</div>
          </div>
        ))}
      </div>
      {resetRequests.length>0&&(
        <div style={{marginBottom:20}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10,padding:"10px 14px",background:"#FEF2F2",borderRadius:10,border:"1.5px solid #FCA5A5"}}>
            <span style={{fontSize:16}}>🔑</span>
            <span style={{fontWeight:800,fontSize:14,color:"#991B1B"}}>คำขอรีเซ็ตรหัสผ่าน ({resetRequests.length})</span>
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {[...resetRequests].sort((a,b)=>(a.createdAt||"").localeCompare(b.createdAt||"")).map(r=>{
              const u=users.find(x=>(x.email||"").toLowerCase()===r.email);
              return (
                <div key={r.id} className="urow" style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",background:"#FFF7F7",border:"1.5px solid #FECACA",borderRadius:12,padding:"12px 16px"}}>
                  <UAvatar name={u?.displayName||r.email} role={getPrimaryRole(u)} size={42}/>
                  <div className="urow-info" style={{flex:"1 1 220px",minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:14}}>{u?.displayName||"(ไม่พบบัญชี)"}</div>
                    <div style={{fontSize:12,color:"var(--TS)"}}>{r.email} · ขอเมื่อ {r.createdAt?`${fmtDate(r.createdAt.slice(0,10))} ${new Date(r.createdAt).toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"})} น.`:"-"}</div>
                    {r.note&&<div style={{fontSize:12,color:"#475569",marginTop:3}}>💬 {r.note}</div>}
                  </div>
                  <div className="urow-ctl" style={{display:"flex",gap:7,flexShrink:0}}>
                    <button onClick={()=>resetPassword(u,r)} style={{padding:"7px 14px",borderRadius:8,border:"none",background:"#f59e0b",color:"#1a0000",fontWeight:700,fontSize:12.5,cursor:"pointer",fontFamily:"var(--font-th)"}}>🔑 ตั้งรหัสชั่วคราว</button>
                    <button onClick={()=>{if(confirm("ยกเลิกคำขอนี้?")) deleteDoc(rrRef(r.id));}} style={{padding:"7px 12px",borderRadius:8,border:"1.5px solid var(--BD)",background:"#fff",color:"#475569",fontWeight:700,fontSize:12.5,cursor:"pointer",fontFamily:"var(--font-th)"}}>ยกเลิก</button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {pending.length>0&&(
        <div style={{marginBottom:20}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10,padding:"10px 14px",background:"#fffbeb",borderRadius:10,border:"1.5px solid #fbbf24"}}>
            <span style={{fontSize:16}}>⏳</span>
            <span style={{fontWeight:800,fontSize:14,color:"#92400e"}}>รอการอนุมัติ ({pending.length} คน)</span>
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {pending.map(u=>(
              <div key={u.id} className="urow" style={{display:"flex",alignItems:"center",gap:12,background:"#fffbeb",border:"1.5px solid #fbbf24",borderRadius:12,padding:"12px 16px"}}>
                <UAvatar name={u.displayName} role="teacher" size={42}/>
                <div className="urow-info" style={{flex:1,minWidth:0}}>
                  <div style={{fontWeight:700,fontSize:14}}>{u.displayName}</div>
                  <div style={{fontSize:12,color:"var(--TS)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.email}</div>
                </div>
                <div className="urow-ctl" style={{display:"flex",gap:7,flexShrink:0}}>
                  <button onClick={()=>updateStatus(u.id)} style={{padding:"6px 14px",borderRadius:8,border:"none",background:"#10b981",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer",fontFamily:"var(--font-th)"}}>อนุมัติ</button>
                  <button onClick={()=>removeUser(u.id)} style={{padding:"6px 12px",borderRadius:8,border:"1.5px solid #f87171",background:"transparent",color:"#ef4444",fontWeight:700,fontSize:12,cursor:"pointer",fontFamily:"var(--font-th)"}}>ลบ</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div style={{display:"flex",flexDirection:"column",gap:16}}>
        {[
          {title:"ผู้บริหาร",icon:"👔",color:"#8b5cf6",grp:admins,empty:"ยังไม่มีผู้บริหารในระบบ"},
          {title:"ผู้ดูแลระบบ",icon:"🔧",color:"#f59e0b",grp:sysadms,empty:"—"},
        ].map(({title,icon,color,grp,empty})=>(
          <USection key={title} title={title} icon={icon} color={color} count={grp.length} emptyText={empty}>
            {grp.map(u=>{
              const isSA=u.id===mainAdminId;
              const m=ROLE_META[u.role]||ROLE_META.teacher;
              return (
                <div key={u.id} className="urow" style={{display:"flex",alignItems:"center",gap:12,background:"var(--W)",border:"1.5px solid var(--BD)",borderRadius:12,padding:"12px 16px",borderLeft:`4px solid ${m.color}`}}>
                  <UAvatar name={u.displayName} role={u.role} size={44}/>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:14}}>{u.displayName}{isSA&&<span style={{fontSize:10,background:"#fef3c7",color:"#92400e",border:"1px solid #fbbf24",borderRadius:4,padding:"1px 6px",marginLeft:6}}>SYSTEM</span>}</div>
                    <div style={{fontSize:12,color:"var(--TS)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.email}</div>
                  </div>
                  {!isSA&&(
                    <select value={u.role} onChange={e=>updateRole(u.id,e.target.value)}
                      style={{padding:"6px 8px",borderRadius:8,border:"1.5px solid var(--BD)",fontSize:12,background:m.bg,color:m.color,fontWeight:700,cursor:"pointer",outline:"none",flexShrink:0,fontFamily:"var(--font-th)"}}>
                      <option value="teacher">👩‍🏫 ครูผู้สอน</option>
                      <option value="admin">👔 ผู้บริหาร</option>
                      <option value="sysadmin">🔧 ผู้ดูแลระบบ</option>
                    </select>
                  )}
                  {isSA&&<div className="urow-ctl" style={{flexShrink:0}}>{keyBtn(u)}</div>}
                  {!isSA&&(
                    <div className="urow-ctl" style={{display:"flex",gap:6,flexShrink:0,flexWrap:"wrap"}}>
                      {keyBtn(u)}
                      <button onClick={()=>setModal({user:u})} style={{padding:"6px 10px",borderRadius:8,border:"1.5px solid #6366f1",background:"#eef2ff",color:"#6366f1",fontSize:13,cursor:"pointer",fontWeight:700,fontFamily:"var(--font-th)"}}>✏️</button>
                      <button onClick={()=>removeUser(u.id)} style={{padding:"6px 10px",borderRadius:8,border:"1.5px solid #f87171",background:"#fff1f2",color:"#ef4444",fontSize:13,cursor:"pointer",fontWeight:700,fontFamily:"var(--font-th)"}}>🗑️</button>
                    </div>
                  )}
                </div>
              );
            })}
          </USection>
        ))}
        <div style={{background:"var(--BG,#f8fafc)",borderRadius:14,border:"1.5px solid var(--BD)",overflow:"hidden"}}>
          <div style={{display:"flex",alignItems:"center",gap:10,padding:"13px 18px",borderBottom:"1.5px solid var(--BD)",background:"var(--W)"}}>
            <span style={{fontSize:18}}>👩‍🏫</span>
            <span style={{fontWeight:800,fontSize:15,color:"#0ea5e9"}}>ครูผู้สอน</span>
            <span style={{marginLeft:"auto",background:"#0ea5e922",color:"#0ea5e9",borderRadius:20,padding:"1px 12px",fontSize:12,fontWeight:800,border:"1px solid #0ea5e944"}}>{teachers.length}</span>
          </div>
          <div style={{padding:"12px 14px",display:"flex",flexDirection:"column",gap:12}}>
            {teachers.length===0 ? (
              <div style={{textAlign:"center",color:"var(--TS)",fontSize:13,padding:"16px 0"}}>ยังไม่มีครูผู้สอนในระบบ</div>
            ) : (() => {
              const grouped = {};
              teachers.forEach(u => {
                const g = u.subjectGroup || "ไม่ได้ระบุกลุ่มสาระ";
                if(!grouped[g]) grouped[g] = [];
                grouped[g].push(u);
              });
              const groupOrder = [...SUBJECT_GROUPS, "ไม่ได้ระบุกลุ่มสาระ"];
              const sortedKeys = Object.keys(grouped).sort((a,b) => {
                const ai = groupOrder.indexOf(a); const bi = groupOrder.indexOf(b);
                return (ai===-1?999:ai) - (bi===-1?999:bi);
              });
              return sortedKeys.map(grpName => (
                <div key={grpName}>
                  <div style={{display:"flex",alignItems:"center",gap:8,padding:"7px 10px",background:"#e0f2fe",borderRadius:8,marginBottom:6}}>
                    <span style={{fontSize:13,fontWeight:800,color:"#0369a1"}}>📚 {grpName}</span>
                    <span style={{marginLeft:"auto",fontSize:12,color:"#0369a1",fontWeight:700}}>{grouped[grpName].length} คน</span>
                  </div>
                  <div style={{display:"flex",flexDirection:"column",gap:7,paddingLeft:8}}>
                    {grouped[grpName].map(u => {
                      const m = ROLE_META.teacher;
                      return (
                        <div key={u.id} className="urow" style={{display:"flex",alignItems:"center",gap:12,background:"var(--W)",border:"1.5px solid var(--BD)",borderRadius:12,padding:"12px 16px",borderLeft:`4px solid ${m.color}`}}>
                          <UAvatar name={u.displayName} role="teacher" size={44}/>
                          <div className="urow-info" style={{flex:1,minWidth:0}}>
                            <div style={{fontWeight:700,fontSize:14}}>{u.displayName}
                              {u.subjectGroup===SCI_GROUP&&<span style={{marginLeft:6,fontSize:11,fontWeight:700,borderRadius:10,padding:"1px 8px",background:u.subjectTrack==="เทคโนโลยี"?"#EDE9FE":u.subjectTrack?"#DCFCE7":"#FEF3C7",color:u.subjectTrack==="เทคโนโลยี"?"#6D28D9":u.subjectTrack?"#166534":"#92400E"}}>{u.subjectTrack==="เทคโนโลยี"?"💻 เทคโนโลยี":u.subjectTrack?"🔬 วิทยาศาสตร์":"⚠️ ยังไม่ระบุสาขา"}</span>}
                            </div>
                            <div style={{fontSize:12,color:"var(--TS)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.email}</div>
                          </div>
                          <select value={u.role} onChange={e=>updateRole(u.id,e.target.value)}
                            style={{padding:"6px 8px",borderRadius:8,border:"1.5px solid var(--BD)",fontSize:12,background:m.bg,color:m.color,fontWeight:700,cursor:"pointer",outline:"none",flexShrink:0,fontFamily:"var(--font-th)"}}>
                            <option value="teacher">👩‍🏫 ครูผู้สอน</option>
                            <option value="admin">👔 ผู้บริหาร</option>
                            <option value="sysadmin">🔧 ผู้ดูแลระบบ</option>
                          </select>
                          <div className="urow-ctl" style={{display:"flex",gap:6,flexShrink:0,flexWrap:"wrap"}}>
                            {keyBtn(u)}
                            <button onClick={()=>setModal({user:u})} style={{padding:"6px 10px",borderRadius:8,border:"1.5px solid #6366f1",background:"#eef2ff",color:"#6366f1",fontSize:13,cursor:"pointer",fontWeight:700,fontFamily:"var(--font-th)"}}>✏️</button>
                            <button onClick={()=>removeUser(u.id)} style={{padding:"6px 10px",borderRadius:8,border:"1.5px solid #f87171",background:"#fff1f2",color:"#ef4444",fontSize:13,cursor:"pointer",fontWeight:700,fontFamily:"var(--font-th)"}}>🗑️</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ));
            })()}
          </div>
        </div>
      </div>
      {modal&&<UserModal user={modal.user} onClose={()=>setModal(null)} onSave={handleSave}/>}
      {resetDone&&(
        <div style={{position:"fixed",inset:0,background:"rgba(15,23,42,.45)",backdropFilter:"blur(4px)",zIndex:9999,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={e=>e.target===e.currentTarget&&setResetDone(null)}>
          <div className="card" style={{maxWidth:420,width:"100%",textAlign:"center"}}>
            <div style={{fontSize:34}}>🔑</div>
            <h3 style={{fontWeight:800,fontSize:17,color:"#172554",margin:"6px 0 4px"}}>ตั้งรหัสผ่านชั่วคราวแล้ว</h3>
            <p style={{fontSize:13,color:"var(--TS)",marginBottom:14}}>แจ้งรหัสนี้ให้ <b>{resetDone.user.displayName}</b> ({resetDone.user.email})<br/>เมื่อเข้าสู่ระบบ ระบบจะบังคับให้ตั้งรหัสใหม่</p>
            <div style={{fontFamily:"ui-monospace,Consolas,monospace",fontSize:26,fontWeight:800,letterSpacing:3,background:"#F1F5F9",border:"1.5px dashed #94A3B8",borderRadius:12,padding:"12px 8px",userSelect:"all",color:"#0F172A"}}>{resetDone.temp}</div>
            <div style={{display:"flex",gap:8,marginTop:14}}>
              <button className="btn bx" style={{flex:1}} onClick={()=>{ try{ navigator.clipboard.writeText(`รหัสผ่านชั่วคราวระบบนิเทศการสอน\nอีเมล: ${resetDone.user.email}\nรหัสผ่าน: ${resetDone.temp}\n(เข้าสู่ระบบแล้วระบบจะให้ตั้งรหัสใหม่)`); alert("คัดลอกแล้ว"); }catch{ /* ignore */ } }}>📋 คัดลอกข้อความ</button>
              <button className="btn bp" style={{flex:1}} onClick={()=>setResetDone(null)}>เสร็จสิ้น</button>
            </div>
            <p style={{fontSize:11.5,color:"#B45309",marginTop:10}}>รหัสนี้จะแสดงครั้งเดียว ปิดหน้าต่างแล้วจะดูอีกไม่ได้</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════
//  ROOT APP
// ═══════════════════════════════════════════════
// ลิงก์ไม่มีรหัสโรงเรียน ไม่พบ หรือถูกปิดใช้งาน
function SchoolPicker({ inactive }) {
  const [code, setCode] = useState("");
  const go = e => { e.preventDefault(); const c=code.trim().toLowerCase(); if(c) window.location.href=schoolUrl(c); };
  return (
    <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",padding:16,background:"#1E3A8A",fontFamily:"var(--font-th)"}}>
      <form onSubmit={go} style={{background:"#fff",borderRadius:20,padding:28,width:"100%",maxWidth:380,textAlign:"center",color:"#172554"}}>
        <div style={{fontSize:32}}>🏫</div>
        <h1 style={{fontSize:18,margin:"8px 0"}}>ระบบนิเทศการสอน</h1>
        <p style={{fontSize:13,color:"#475569",marginBottom:14}}>
          {inactive ? "โรงเรียนนี้ถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลกลาง" : SCHOOL_ID ? `ไม่พบโรงเรียนรหัส "${SCHOOL_ID}"` : "กรอกรหัสโรงเรียน หรือเปิดจากลิงก์ที่โรงเรียนแจ้ง"}
        </p>
        <input value={code} onChange={e=>setCode(e.target.value)} aria-label="รหัสโรงเรียน" placeholder="รหัสโรงเรียน"
          style={{boxSizing:"border-box",width:"100%",padding:"11px 14px",border:"1.5px solid #CBD5E1",borderRadius:12,fontSize:15,marginBottom:10}}/>
        <button type="submit" style={{width:"100%",padding:12,border:0,borderRadius:12,background:"#2563EB",color:"#fff",fontWeight:700,fontSize:15,cursor:"pointer"}}>เปิดระบบ</button>
      </form>
    </div>
  );
}

export default function App() {
  const [loaded,       setLoaded      ] = useState(false);
  // undefined = กำลังตรวจ, null = ยังไม่เข้าสู่ระบบ / ไม่มีข้อมูลผู้ใช้
  const [authUser, setAuthUser] = useState(undefined);
  const [profile,  setProfile ] = useState(undefined);
  const [booted,   setBooted  ] = useState(false);
  // หน้าปัจจุบันเก็บไว้ใน URL (#/summary) — รีเฟรชแล้วอยู่หน้าเดิม และปุ่มย้อนกลับของเบราว์เซอร์ใช้ได้
  const pageFromHash = () => decodeURIComponent((window.location.hash||"").replace(/^#\/?/,""));
  const [route, setPageState] = useState(pageFromHash);
  const [page, section] = route.split("/");   // #/settings/periods → หน้า settings หัวข้อ periods
  const setPage = useCallback(p => {
    setPageState(p);
    const h = p ? `#/${p}` : "";
    if(window.location.hash!==h) window.history.pushState(null,"",h||(window.location.pathname+window.location.search));
    window.scrollTo(0,0);
  },[]);
  useEffect(()=>{ const on=()=>setPageState(pageFromHash()); window.addEventListener("popstate",on); return ()=>window.removeEventListener("popstate",on); },[]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const nowHM = () => new Date().toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"})+" น.";
  const [clock, setClock] = useState(nowHM);
  useEffect(()=>{ const t=setInterval(()=>setClock(nowHM()),30000); return ()=>clearInterval(t); },[]);
  const [settings,     setSettings    ] = useState(DEF_SETTINGS);
  // undefined = กำลังโหลด, null = ไม่พบโรงเรียนนี้
  const [school,       setSchool      ] = useState(SCHOOL_ID?undefined:null);
  const [termSel,      setTermSel     ] = useState(null);
  const [structure,    setStructure   ] = useState(DEF_STRUCTURE);
  const [bookings,     setBookings    ] = useState([]);
  const [blockedDates, setBlockedDates] = useState([]);
  const [usersRaw,     setUsers       ] = useState([]);
  const [ttDoc,        setTtDoc       ] = useState(null);
  const [ttExc,        setTtExc       ] = useState([]);
  const [resetReqsRaw, setResetReqs   ] = useState([]);

  useEffect(()=>{
    localStorage.removeItem("sv_currentUser"); // ข้อมูลเซสชันแบบเก่า (มีรหัสผ่านค้างอยู่)
    return onAuthStateChanged(auth, u=>{ setProfile(u?undefined:null); setAuthUser(u); });
  },[]);
  useEffect(()=>{
    if(!SCHOOL_ID) return;
    getDoc(schoolRef()).then(snap=>{
      const d = snap.exists() ? snap.data() : null;
      mainAdminId = d?.mainAdminId || "";
      if(d) rememberSchool(SCHOOL_ID); else forgetSchool();
      setSchool(d);
    }).catch(()=>setSchool(null));
  },[]);
  useEffect(()=>{
    if(!authUser||!SCHOOL_ID) return;
    return onSnapshot(userRef(authUser.uid),
      snap=>setProfile(snap.exists()?{...snap.data(),id:snap.id}:null),
      ()=>setProfile(null));
  },[authUser]);
  // ใช้งานได้เมื่ออนุมัติแล้ว (หรือเป็นผู้ดูแลระบบ) — ตรงกับ isMember() ใน firestore.rules
  const currentUser = authUser && profile && profile.id===authUser.uid && (profile.approved||hasRole(profile,"sysadmin")) ? profile : null;
  const memberId = currentUser?.id;
  const users = memberId ? usersRaw : [];

  // settings อ่านได้ก่อนเข้าสู่ระบบ ส่วนที่เหลือต้องเป็นสมาชิก
  useEffect(()=>{
    if(!SCHOOL_ID) return;
    (async()=>{
      const keys = memberId ? ["settings","structure","blockedDates","timetable","timetableExceptions"] : ["settings"];
      const [s,st,bd,td,te] = await Promise.all(keys.map(fsGet));
      if(s)  setSettings({...DEF_SETTINGS,...s});
      if(st) setStructure(st);
      if(bd) setBlockedDates(normBlocked(bd));
      if(td) setTtDoc(td);
      if(Array.isArray(te)) setTtExc(te);
      setLoaded(true);
    })();
  },[memberId]);

  applySchoolConfig(settings);
  const terms = settings.terms||[];
  const schoolName = settings.schoolName || school?.name || "";
  const shownSettings = {...settings, schoolName};
  const earliestTermStart = terms.reduce((m,t)=>t.start&&t.start<m?t.start:m, getStartOfAcademicYear());
  useEffect(()=>{
    if(!memberId) return;
    const recentBookingsQuery = query(bkCol(), where("date", ">=", earliestTermStart));
    const unsub = onSnapshot(recentBookingsQuery, (snap)=>{
      const bks=snap.docs.map(d=>({...d.data(),id:d.id}));
      bks.sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));
      setBookings(bks);
    }, e=>console.error(e));
    return ()=>{ unsub(); setBookings([]); };
  },[memberId,earliestTermStart]);

  useEffect(()=>{
    if(!memberId) return;
    const unsub = onSnapshot(usersCol(),
      snap=>setUsers(snap.docs.map(d=>({...d.data(),id:d.id}))),
      e=>console.error(e));
    return ()=>{ unsub(); setUsers([]); };
  },[memberId]);

  const isSysAdmin = hasRole(currentUser,"sysadmin");
  useEffect(()=>{
    if(!isSysAdmin) return;
    const unsub = onSnapshot(rrCol(), snap=>setResetReqs(snap.docs.map(d=>({...d.data(),id:d.id}))), ()=>setResetReqs([]));
    return ()=>unsub();
  },[isSysAdmin]);
  const resetReqs = isSysAdmin ? resetReqsRaw : [];

  const addBooking    = async (nb) => await setDoc(bkRef(nb.id),nb);
  const updateBooking = async (up) => await setDoc(bkRef(up.id),up);
  const deleteBooking = async (id) => await deleteDoc(bkRef(id));
  // เขียนเฉพาะผลของกรรมการคนนั้น — ไม่ทับผลของคนอื่นที่บันทึกระหว่างเปิดแบบฟอร์มค้างไว้
  const saveEval = async (bookingId, evaluatorId, data) => await updateDoc(bkRef(bookingId),{[`evals.${evaluatorId}`]:data});
  const saveSettings  = async (s)  => { setSettings(s); return fsSet("settings",s); };
  const saveStructure = async (st) => { setStructure(st); await fsSet("structure",st); };
  const saveBlocked   = async (bd) => { const v=normBlocked(bd); setBlockedDates(v); await fsSet("blockedDates",v); };
  const saveTimetable = async (td) => { setTtDoc(td); await fsSet("timetable",td); };
  const saveTtExc     = async (te) => { setTtExc(te); await fsSet("timetableExceptions",te); };
  const tt = useMemo(()=>makeTT(ttDoc,settings.timetableMap,ttExc),[ttDoc,settings.timetableMap,ttExc]);

  // เมนู "ตารางสอน" เปิดระบบตารางสอนในแท็บใหม่ ไม่เปลี่ยนหน้าในระบบ
  const goPage = id => {
    if(id==="timetable"){ window.open(settings.timetableUrl,"_blank","noopener,noreferrer"); return; }
    setPage(id);
  };
  const handleLogout = () => { signOut(auth); setPage(""); setMobileMenuOpen(false); };

  const getNav = useCallback(()=>{
    if(!currentUser) return [];
    if(hasRole(currentUser,"sysadmin")) return [
      ["home","🏠","หน้าแรก"],["dashboard","📊","Dashboard"],["summary","📋","สรุปผล"],["evaluate","📝","ประเมิน"],
      ["schedule","🗓️","ตาราง"],["timetable","🕘","ตารางสอน"],["users","👥","ผู้ใช้"],["settings","⚙️","ตั้งค่า"],["profile","👤","โปรไฟล์"]
    ];
    if(hasRole(currentUser,"admin")&&!hasRole(currentUser,"teacher")) return [
      ["home","🏠","หน้าแรก"],["dashboard","📊","Dashboard"],["summary","📋","สรุปผล"],["evaluate","📝","ประเมิน"],
      ["schedule","🗓️","ตาราง"],["timetable","🕘","ตารางสอน"],["profile","👤","โปรไฟล์"]
    ];
    const nav=[["home","🏠","หน้าแรก"],["booking","📅","จองเวลา"],["timetable","🕘","ตารางสอน"]];
    if(hasRole(currentUser,"admin")) nav.push(...[["dashboard","📊","Dashboard"],["schedule","🗓️","ตาราง"]]);
    nav.push(["summary","📋","สรุปผล / ผลของฉัน"]);
    if(isEvaluator(currentUser.id,bookings)||hasRole(currentUser,"admin")) nav.push(["evaluate","📝","ประเมิน"]);
    nav.push(["profile","👤","โปรไฟล์"]);
    return nav;
  },[currentUser,bookings]);

  const navItems=getNav().filter(n=>n[0]!=="timetable"||settings.timetableUrl);
  // หน้าที่ไม่มีในเมนูของผู้ใช้คนนี้ (หรือยังไม่ได้เลือก) → ไปหน้าแรก แทนการแสดงหน้าว่าง
  // "evaluate" อาจยังไม่อยู่ในเมนูระหว่างรอข้อมูลการนิเทศ จึงไม่ถือว่าผิด
  const pageOk = navItems.some(n=>n[0]===page) || (page==="evaluate"&&!!currentUser);
  const curPage = pageOk ? page : "home";
  const curNav=navItems.find(n=>n[0]===curPage);
  const termId = termSel ?? defaultTermId(terms);
  const activeTerm = terms.find(t=>t.id===termId)||null;
  const termBookings = bookings.filter(b=>inTerm(b,activeTerm));
  const termPicker = <TermPicker terms={terms} value={activeTerm?activeTerm.id:""} onChange={setTermSel}/>;
  if(!booted && loaded && authUser!==undefined && profile!==undefined) setBooted(true);
  const extPendingCount = isSysAdmin ? termBookings.filter(b=>b.date<=today()).reduce((n,b)=>n+extPendingOf(b).length,0) : 0;
  const pendingCount=currentUser?termBookings.filter(b=>
    !b.evals?.[currentUser.id]?.submitted&&
    evalIds(b).includes(currentUser.id)
  ).length:0;

  if(school===null||school?.active===false) return <SchoolPicker inactive={school?.active===false}/>;

  if(school===undefined||!loaded||authUser===undefined||(authUser&&profile===undefined&&!booted)) return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",fontFamily:"var(--font-th)",backgroundImage:"radial-gradient(circle at 15% 20%,rgba(14,165,233,.35),transparent 40%),radial-gradient(circle at 85% 80%,rgba(37,99,235,.35),transparent 45%),linear-gradient(135deg,#0F1A3D 0%,#1E3A8A 100%)"}}>
      <div style={{background:"#fff",borderRadius:20,padding:"40px 56px",boxShadow:"0 24px 64px rgba(30,58,138,.18)",textAlign:"center",animation:"loginFadeIn .5s ease-out"}}>
        <style>{`@keyframes loginFadeIn{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}`}</style>
        <div style={{width:60,height:60,borderRadius:16,background:"linear-gradient(135deg,#1E3A8A,#1E2F6B)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:28,margin:"0 auto 16px",boxShadow:"0 8px 24px rgba(30,58,138,.3)"}}>🏫</div>
        <div style={{fontSize:16,fontWeight:800,color:"#1E3A8A",marginBottom:6}}>ระบบนิเทศการสอน</div>
        <div style={{fontSize:13,color:"#6B7280",display:"flex",alignItems:"center",gap:6,justifyContent:"center"}}>
          <span style={{display:"inline-block",width:8,height:8,borderRadius:"50%",background:"#1E3A8A",animation:"pulse2 1.2s infinite"}}/>กำลังเชื่อมต่อ...
        </div>
        <style>{`@keyframes pulse2{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.7)}}`}</style>
      </div>
    </div>
  );

  return(
    <div style={{minHeight:"100vh",fontFamily:"var(--font-th)"}}>
      <style>{CSS}</style>
      {currentUser&&mobileMenuOpen&&<div className="side-backdrop np" onClick={()=>setMobileMenuOpen(false)}/>}
      {currentUser&&(
        <aside className={`sidebar np${mobileMenuOpen?" open":""}`} aria-label="เมนูหลัก">
          <div className="side-brand">
            <div className="side-logo">
              {settings.logo?<img src={settings.logo} alt="" onError={e=>{e.target.style.display="none";}}/>:"🏫"}
            </div>
            <div style={{minWidth:0,lineHeight:1.3}}>
              <div style={{fontWeight:700,fontSize:14}}>ระบบนิเทศการสอน</div>
              <div className="side-line2" title={schoolName}>{schoolName}</div>
            </div>
          </div>
          <div className="side-user">
            <div className="side-avatar">{currentUser.displayName?.slice(0,1)||"?"}</div>
            <div style={{minWidth:0,lineHeight:1.3}}>
              <div style={{fontWeight:700,fontSize:13,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{currentUser.displayName}</div>
              <div style={{fontSize:11,color:"#BAE6FD"}}>{getRoleLabel(currentUser)}</div>
            </div>
          </div>
          <nav className="side-nav">
            {navItems.map(([id,icon,lb])=>(<Fragment key={id}>
              <button className={`nav-item${curPage===id?" active":""}`} aria-expanded={id==="settings"?curPage==="settings":undefined}
                onClick={e=>{
                  goPage(id);
                  // "ตั้งค่า" กางเมนูย่อย จึงยังไม่ปิดแถบเมนูบนมือถือ
                  if(id==="settings"){ const el=e.currentTarget; requestAnimationFrame(()=>el.scrollIntoView({block:"nearest"})); }
                  else setMobileMenuOpen(false);
                }}>
                <span className="nav-ic">{icon}</span><span style={{flex:1}}>{lb}</span>
                {id==="evaluate"&&pendingCount+extPendingCount>0&&<span className="nav-badge">{pendingCount+extPendingCount}</span>}
                {id==="users"&&resetReqs.length>0&&<span className="nav-badge" title="คำขอรีเซ็ตรหัสผ่าน">🔑 {resetReqs.length}</span>}
                {id==="settings"&&<span aria-hidden="true" style={{fontSize:11,opacity:.75}}>{curPage==="settings"?"▾":"▸"}</span>}
              </button>
              {id==="settings"&&curPage==="settings"&&(
                <div className="side-sub" role="group" aria-label="หัวข้อการตั้งค่า">
                  {SETTINGS_MENU.map(({group,items})=>(
                    <Fragment key={group}>
                      <div className="side-sub-title">{group}</div>
                      {items.map(([k,ic,name])=>{
                        const on=settingsSection(section).key===k;
                        return <button key={k} className={`nav-item sub${on?" active":""}`} aria-current={on?"page":undefined}
                          onClick={()=>{setPage(`settings/${k}`);setMobileMenuOpen(false);}}>
                          <span className="nav-ic">{ic}</span><span style={{flex:1}}>{name}</span>
                        </button>;
                      })}
                    </Fragment>
                  ))}
                </div>
              )}
            </Fragment>))}
          </nav>
          <button className="nav-item side-logout" onClick={handleLogout}><span className="nav-ic">🚪</span><span>ออกจากระบบ</span></button>
        </aside>
      )}
      <div className={currentUser?"app-main":""}>
      {currentUser&&(
        <header className="topbar np">
          <button className="nav-toggle topbar-menu" onClick={()=>setMobileMenuOpen(true)} aria-label="เปิดเมนู">☰</button>
          <h2 className="topbar-title">{curNav?`${curNav[1]} ${curNav[2]}${curPage==="settings"?` › ${settingsSection(section).label}`:""}`:""}</h2>
          <div className="topbar-user">
            <div style={{fontWeight:700,fontSize:13.5,color:"#172554"}}>{currentUser.displayName}</div>
            <div className="tb-clock" style={{fontSize:11.5,color:"#64748B"}}>🕘 {fmtDate(today())} · {clock}</div>
          </div>
        </header>
      )}
      <main className={currentUser?"app-content":""} style={currentUser?{maxWidth:1180,margin:"0 auto",padding:"20px 18px 60px"}:undefined}>
        {!currentUser&&<LoginPage settings={shownSettings}/>}
        {currentUser&&currentUser.mustChangePassword&&<ForceChangePassword currentUser={currentUser} onLogout={handleLogout}/>}
        {currentUser&&!currentUser.mustChangePassword&&(<div key={curPage} className="page-fade">
          {curPage==="home"                                        &&<HomePage currentUser={currentUser} users={users} bookings={termBookings} settings={curPage==="settings"?settings:shownSettings} term={activeTerm} navItems={navItems} pendingCount={pendingCount} extPendingCount={extPendingCount} resetCount={resetReqs.length} clock={clock} onGo={goPage}/>}
          {curPage==="dashboard"                                   &&<DashboardPage bookings={termBookings} users={users} structure={structure} settings={curPage==="settings"?settings:shownSettings} term={activeTerm} termPicker={termPicker}/>}
          {curPage==="booking"  &&hasRole(currentUser,"teacher")   &&<BookingPage currentUser={currentUser} users={users} bookings={bookings} blockedDates={blockedDates} settings={curPage==="settings"?settings:shownSettings} tt={tt} onSave={addBooking} onDelete={deleteBooking}/>}
          {curPage==="summary"                                     &&<SummaryPage currentUser={currentUser} bookings={termBookings} allBookings={bookings} structure={structure} users={users} settings={curPage==="settings"?settings:shownSettings} term={activeTerm} termPicker={termPicker} onUpdate={updateBooking} onDelete={deleteBooking} blockedDates={blockedDates} tt={tt}/>}
          {curPage==="evaluate"                                    &&<EvaluateTab currentUser={currentUser} bookings={termBookings} allBookings={bookings} structure={structure} terms={terms} term={activeTerm} termPicker={termPicker} onTermChange={setTermSel} onSaveEval={saveEval}/>}
          {curPage==="schedule"                                    &&<ScheduleSummary bookings={termBookings} users={users} term={activeTerm} termPicker={termPicker}/>}
          {curPage==="users"   &&hasRole(currentUser,"sysadmin")   &&<UsersTab users={users} resetRequests={resetReqs}/>}
          {curPage==="settings"&&hasRole(currentUser,"sysadmin")   &&<SettingsPage settings={settings} structure={structure} blockedDates={blockedDates} users={users} bookings={bookings} onUpdateBooking={updateBooking} onSaveSettings={saveSettings} onSaveStructure={saveStructure} onSaveBlocked={saveBlocked} tt={tt} onSaveTimetable={saveTimetable} onSaveTtExc={saveTtExc} section={section} onSection={k=>setPage(`settings/${k}`)}/>}
          {curPage==="profile"                                     &&<ProfileTab currentUser={currentUser}/>}
        </div>)}
      </main>
      </div>
      {currentUser&&(
        <nav className="bottom-nav np" aria-label="เมนูลัด">
          {navItems.slice(0,4).map(([id,icon,lb])=>(
            <button key={id} className={curPage===id?"active":""} onClick={()=>{goPage(id);setMobileMenuOpen(false);}}>
              <span className="bn-ic">{icon}{id==="evaluate"&&pendingCount+extPendingCount>0&&<span className="bn-badge">{pendingCount+extPendingCount}</span>}</span>
              <span className="bn-lb">{lb.split(" / ")[0]}</span>
            </button>
          ))}
          <button className={mobileMenuOpen?"active":""} onClick={()=>setMobileMenuOpen(o=>!o)}>
            <span className="bn-ic">☰</span><span className="bn-lb">เมนู</span>
          </button>
        </nav>
      )}
    </div>
  );
}
