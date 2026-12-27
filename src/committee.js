// คณะกรรมการประเมิน: โรงเรียนกำหนดได้ 1–5 ตำแหน่ง (เก็บใน settings.committee)
// 3 ตำแหน่งแรกใช้ช่องข้อมูลเดิม รายการจองเก่าจึงอ่านได้เหมือนเดิมทุกอย่าง
export const MAX_SEATS = 5;
export const SEAT_FIELDS = [
  ["adminId","adminName"],["teacher1Id","teacher1Name"],["teacher2Id","teacher2Name"],
  ["member4Id","member4Name"],["member5Id","member5Name"],
];
export const WHO = {
  exec:"ผู้บริหาร / รองผู้อำนวยการ", head:"หัวหน้ากลุ่มสาระ", same:"ครูในกลุ่มสาระเดียวกัน",
  other:"ครูต่างกลุ่มสาระ", any:"ครูคนใดก็ได้",
};
export const PICK = {
  locked:"ระบบล็อกตามที่โรงเรียนกำหนด", teacher:"ครูผู้รับการนิเทศเลือก",
  random:"สุ่ม (จุ่มกล่อง)", staff:"ฝ่ายวิชาการแต่งตั้งภายหลัง",
};
export const picksFor = who => who==="head" ? ["locked"] : who==="exec" ? ["locked","teacher","random","staff"] : ["teacher","random","staff"];
const SHORT = { exec:"ผู้บริหาร", head:"หัวหน้ากลุ่มสาระ", same:"กลุ่มสาระ", other:"ครูต่างกลุ่มสาระ", any:"กรรมการ" };

export const DEFAULT_SEATS = [{who:"exec",pick:"locked"},{who:"same",pick:"teacher"},{who:"other",pick:"random"}];
const validSeat = s => !!s && Object.hasOwn(WHO,s.who) && picksFor(s.who).includes(s.pick);
export const seatsOf = settings => {
  const list = Array.isArray(settings?.committee) ? settings.committee.filter(validSeat).slice(0,MAX_SEATS) : [];
  return list.length ? list : DEFAULT_SEATS;
};
export const isDefaultSeats = seats => seats.length===DEFAULT_SEATS.length && seats.every((s,i)=>s.who===DEFAULT_SEATS[i].who&&s.pick===DEFAULT_SEATS[i].pick);

export const seatsError = seats => {
  if(!seats.length) return "ต้องมีกรรมการอย่างน้อย 1 ท่าน";
  if(seats.length>MAX_SEATS) return `กำหนดได้ไม่เกิน ${MAX_SEATS} ท่าน`;
  if(!seats.every(validSeat)) return "เลือกผู้ประเมินและวิธีเลือกให้ครบทุกตำแหน่ง";
  for(const who of ["exec","head"])
    if(seats.filter(s=>s.who===who&&s.pick==="locked").length>1) return `ตำแหน่งแบบ "ระบบล็อก" ของ${WHO[who]} มีได้ตำแหน่งเดียว`;
  return "";
};

// ── อ่านจากรายการจอง ── (รายการที่ไม่มี b.seats คือรูปแบบเดิม 3 ท่าน)
export const bookingSeats = b => Array.isArray(b?.seats)&&b.seats.length ? b.seats : DEFAULT_SEATS;
export const seatTag = seat => SHORT[seat?.who] || "กรรมการ";
export const members = b => SEAT_FIELDS
  .map(([idKey,nameKey],i)=>({ i, id:b[idKey], name:b[nameKey], tag:seatTag(bookingSeats(b)[i]) }))
  .filter(m=>m.id);
export const evalIds = b => members(b).map(m=>m.id);
// ตำแหน่งที่ยังไม่มีชื่อ (เช่น รอฝ่ายวิชาการแต่งตั้ง) — มีได้เฉพาะรายการแบบกำหนดเอง
export const vacantSeats = b => Array.isArray(b?.seats) ? b.seats.map((s,i)=>({...s,i})).filter(s=>!b[SEAT_FIELDS[s.i][0]]) : [];
export const seatCount = b => evalIds(b).length + vacantSeats(b).length;
export const isFullyEval = b => { const ids=evalIds(b); return ids.length>0 && !vacantSeats(b).length && ids.every(id=>b.evals?.[id]?.submitted); };

// คนที่ถูกสุ่มได้ในรายการนี้ (ใช้กันสุ่มซ้ำในภาคเรียนเดียวกัน)
export const drawnOf = b => (Array.isArray(b?.seats)&&b.seats.length
  ? (b.drawnIds||[])
  : [b.drawnId, b.teacher2Drawn!==false ? b.teacher2Id : ""]).filter(Boolean);

// ช่องข้อมูลกรรมการที่จะบันทึกลงรายการจอง
export const seatData = (seats, ids, nameOf, drawn=[]) => {
  const data = {};
  seats.forEach((_,i)=>{ const [idKey,nameKey]=SEAT_FIELDS[i]; data[idKey]=ids[i]||""; data[nameKey]=ids[i]?nameOf(ids[i]):""; });
  SEAT_FIELDS.slice(seats.length,3).forEach(([idKey,nameKey])=>{ data[idKey]=""; data[nameKey]=""; });
  if(!isDefaultSeats(seats)){ data.seats=seats.map(({who,pick})=>({who,pick})); data.drawnIds=drawn; }
  return data;
};
