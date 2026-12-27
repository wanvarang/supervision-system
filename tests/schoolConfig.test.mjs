import { test } from "node:test";
import assert from "node:assert/strict";
import * as c from "../src/schoolConfig.js";

test("ค่าเริ่มต้นตรงกับรูปแบบที่บันทึกไว้เดิม", () => {
  const slots = c.periodsOf({}).map(c.slotLabel);
  assert.equal(slots.length, 9);
  assert.equal(slots[0], "08:20 - 09:10\n(คาบที่ 1)");
  assert.equal(slots[8], "15:00 - 15:50\n(คาบที่ 9)");
});
test("รายการจองเก่ายังนับคาบได้หลังเปลี่ยนเวลา", () => {
  assert.ok(c.samePeriod("08:20 - 09:10\n(คาบที่ 1)", "08:30 - 09:20\n(คาบที่ 1)"));
  assert.ok(!c.samePeriod("08:20 - 09:10\n(คาบที่ 1)", "08:20 - 09:10\n(คาบที่ 2)"));
});
test("ห้องเรียน", () => {
  assert.deepEqual(c.parseRooms("1-3, EP, 2"), ["1","2","3","EP"]);
  assert.equal(c.formatRooms(["1","2","3","5","EP"]), "1-3, 5, EP");
});
test("ตรวจคาบ", () => {
  assert.equal(c.periodsError(c.DEFAULT_PERIODS), "");
  assert.ok(c.periodsError([{start:"09:00",end:"08:00"}]));
  assert.ok(c.periodsError([{start:"08:00",end:"09:00"},{start:"08:30",end:"10:00"}]));
  assert.equal(c.periodCode(9), "9");
  assert.equal(c.periodCode(10), "a");
});
