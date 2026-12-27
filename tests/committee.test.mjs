import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SEATS, seatsOf, seatsError, isDefaultSeats, members, evalIds, seatCount, isFullyEval, drawnOf, seatData } from "../src/committee.js";

const old = { adminId:"a", adminName:"A", teacher1Id:"b", teacher1Name:"B", teacher2Id:"c", teacher2Name:"C",
  evals:{ a:{submitted:true}, b:{submitted:true}, c:{submitted:true} } };

test("โรงเรียนที่ยังไม่ได้ตั้งค่า ใช้กรรมการ 3 ท่านแบบเดิม", () => {
  assert.equal(seatsOf({}), DEFAULT_SEATS);
  assert.ok(isDefaultSeats(seatsOf({committee:[...DEFAULT_SEATS]})));
});
test("รายการจองเก่าอ่านได้เหมือนเดิม", () => {
  assert.deepEqual(members(old).map(m=>m.tag), ["ผู้บริหาร","กลุ่มสาระ","ครูต่างกลุ่มสาระ"]);
  assert.ok(isFullyEval(old));
  assert.deepEqual(drawnOf(old), ["c"]);
  assert.deepEqual(drawnOf({...old, teacher2Drawn:false}), []);
});
test("รูปแบบเริ่มต้นบันทึกช่องข้อมูลเดิมเท่านั้น", () => {
  assert.deepEqual(Object.keys(seatData(DEFAULT_SEATS,["a","b","c"],id=>id)),
    ["adminId","adminName","teacher1Id","teacher1Name","teacher2Id","teacher2Name"]);
});
test("ตำแหน่งที่รอแต่งตั้ง ยังไม่นับว่าประเมินครบ", () => {
  const seats=[{who:"any",pick:"teacher"},{who:"exec",pick:"staff"}];
  const b={ ...seatData(seats,["a"],id=>id), evals:{a:{submitted:true}} };
  assert.equal(seatCount(b), 2);
  assert.ok(!isFullyEval(b));
  assert.ok(isFullyEval({...b, teacher1Id:"z", evals:{a:{submitted:true},z:{submitted:true}}}));
});
test("กรรมการ 5 ท่าน และการสุ่ม", () => {
  const seats=Array.from({length:5},()=>({who:"any",pick:"random"}));
  const b=seatData(seats,["1","2","3","4","5"],id=>id,["1","5"]);
  assert.deepEqual(evalIds(b), ["1","2","3","4","5"]);
  assert.deepEqual(drawnOf(b), ["1","5"]);
  assert.equal(seatsError(seats), "");
  assert.notEqual(seatsError([...seats,seats[0]]), "");
  assert.notEqual(seatsError([{who:"exec",pick:"locked"},{who:"exec",pick:"locked"}]), "");
});
