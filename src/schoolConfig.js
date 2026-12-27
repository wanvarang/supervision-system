// ค่าที่แต่ละโรงเรียนกำหนดเอง: คาบเรียน กลุ่มสาระ ระดับชั้น/ห้อง (เก็บใน sv_config/settings)
// โรงเรียนที่ยังไม่ได้ตั้งค่าใช้ค่าเริ่มต้นด้านล่าง
export const MAX_PERIODS = 15;

export const DEFAULT_PERIODS = [
  ["08:20","09:10"],["09:10","10:00"],["10:00","10:50"],["10:50","11:40"],["11:40","12:30"],
  ["12:30","13:20"],["13:20","14:10"],["14:10","15:00"],["15:00","15:50"],
].map(([start,end])=>({start,end}));

export const DEFAULT_GROUPS = [
  "ภาษาไทย","คณิตศาสตร์","วิทยาศาสตร์และเทคโนโลยี","สังคมศึกษา ศาสนา และวัฒนธรรม",
  "สุขศึกษาและพลศึกษา","ศิลปะ","การงานอาชีพ","ภาษาต่างประเทศ","แนะแนว",
];

export const DEFAULT_CLASS_LEVELS = [1,2,3,4,5,6].map(n=>({ name:`ม.${n}`, rooms:["1","2","3","4","5","6","7","8","9"] }));

const list = (value, fallback) => Array.isArray(value) && value.length ? value : fallback;
export const periodsOf     = settings => list(settings?.periods, DEFAULT_PERIODS).slice(0, MAX_PERIODS);
export const groupsOf      = settings => list(settings?.subjectGroups, DEFAULT_GROUPS);
export const classLevelsOf = settings => list(settings?.classLevels, DEFAULT_CLASS_LEVELS);

export const slotLabel = ({start,end}, index) => `${start} - ${end}\n(คาบที่ ${index+1})`;

// เลขคาบจากข้อความที่บันทึกไว้ในรายการจอง (ยังอ่านได้แม้โรงเรียนเปลี่ยนเวลาของคาบภายหลัง)
export const periodNumber = time => Number(/คาบที่\s*(\d+)/.exec(time||"")?.[1] || 0);
export const samePeriod = (a, b) => a===b || (periodNumber(a)>0 && periodNumber(a)===periodNumber(b));

// ตารางสอนเก็บคาบไม่ว่างเป็นสตริง 1 ตัวอักษรต่อคาบ: 1-9 แล้วต่อด้วย a-f สำหรับคาบ 10-15
export const periodCode = p => p.toString(36);

// "1-9, EP" → ["1",...,"9","EP"]
export const parseRooms = text => {
  const rooms = [];
  String(text||"").split(",").map(s=>s.trim()).filter(Boolean).forEach(part=>{
    const range = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(part);
    if(range && +range[1] <= +range[2]) for(let n=+range[1]; n<=+range[2]; n++) rooms.push(String(n));
    else rooms.push(part.slice(0,20));
  });
  return [...new Set(rooms)];
};

export const formatRooms = rooms => {
  const out = [];
  for(let i=0; i<rooms.length; i++){
    let j=i;
    while(/^\d+$/.test(rooms[i]) && rooms[j+1]!==undefined && Number(rooms[j+1])===Number(rooms[j])+1) j++;
    if(j-i>=2){ out.push(`${rooms[i]}-${rooms[j]}`); i=j; } else out.push(rooms[i]);
  }
  return out.join(", ");
};

export const periodsError = periods => {
  if(!periods.length) return "ต้องมีอย่างน้อย 1 คาบ";
  if(periods.length>MAX_PERIODS) return `กำหนดได้ไม่เกิน ${MAX_PERIODS} คาบ`;
  for(let i=0;i<periods.length;i++){
    const {start,end}=periods[i];
    if(!start||!end) return `คาบที่ ${i+1}: กรอกเวลาเริ่มและสิ้นสุด`;
    if(start>=end) return `คาบที่ ${i+1}: เวลาสิ้นสุดต้องหลังเวลาเริ่ม`;
    if(i && start<periods[i-1].end) return `คาบที่ ${i+1}: เวลาซ้อนกับคาบก่อนหน้า`;
  }
  return "";
};
