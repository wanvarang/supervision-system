"""สร้าง src/timetable.js จากไฟล์ CSV ของชีท "DATA ตารางสอน" (Sheet1)
วิธีใช้: python scripts/build-timetable.py <ไฟล์.csv> [ภาคเรียน เช่น 2/2569]
ช่องที่มีข้อความ = ไม่ว่าง (สอน/กิจกรรม), ช่องว่าง = คาบว่าง"""
import csv, sys, re, json
rows = list(csv.reader(open(sys.argv[1], encoding="utf-8-sig")))
hdr = rows[0]
term = sys.argv[2] if len(sys.argv) > 2 else ""
out = []
for r in rows[1:]:
    m = re.match(r"ตารางสอน\s+(\d{4})\s+(.*?)\s+ภาคเรียนที่\s*(\S+)", r[0])
    if not m:
        continue
    term = term or m.group(3)
    busy = ["".join(str(p) for p in range(1, 10) if r[hdr.index(f"a{d}0{p}")].strip()) for d in range(1, 6)]
    out.append({"code": m.group(1), "name": m.group(2).strip(), "busy": busy})
lines = ",\n".join("  " + json.dumps(o, ensure_ascii=False) for o in out)
src = f"""// สร้างอัตโนมัติด้วย scripts/build-timetable.py — อย่าแก้ไขด้วยมือ
// ตารางสอนครู ภาคเรียนที่ {term}: busy[0..4] = จันทร์..ศุกร์, ตัวเลข = คาบที่ไม่ว่าง (1-9)
// รหัสครู 2 หลักแรก = กลุ่มสาระ (01 ภาษาไทย ... 09 แนะแนว)
export const TIMETABLE_TERM = {json.dumps(term, ensure_ascii=False)};
export const TIMETABLE = [
{lines}
];
"""
open("src/timetable.js", "w", encoding="utf-8", newline="\n").write(src)
print(len(out), "teachers, term", term)
