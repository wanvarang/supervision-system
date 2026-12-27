// โรงเรียนที่กำลังใช้งาน — อ่านจากลิงก์ ?school=<รหัสโรงเรียน>
// การแยกข้อมูลจริงบังคับที่ firestore.rules และ api/users.js ค่านี้บอกแค่ว่าหน้าเว็บจะเปิดโรงเรียนไหน
export const SCHOOL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,29}$/;
const LAST_KEY = "sv_lastSchool";

const read = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };

const params = new URLSearchParams(window.location.search);
export const IS_PLATFORM = params.has("platform");
const wanted = (params.get("school") || read() || import.meta.env.VITE_DEFAULT_SCHOOL || "").toLowerCase();
export const SCHOOL_ID = SCHOOL_ID_PATTERN.test(wanted) ? wanted : "";

export const rememberSchool = id => { try { localStorage.setItem(LAST_KEY, id); } catch { /* ignore */ } };
export const forgetSchool = () => { try { localStorage.removeItem(LAST_KEY); } catch { /* ignore */ } };
export const schoolUrl = id => `${window.location.origin}${window.location.pathname}?school=${id}`;
