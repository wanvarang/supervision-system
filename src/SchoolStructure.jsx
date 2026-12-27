import { MAX_SEATS, WHO, PICK, picksFor, seatsOf, seatsError, DEFAULT_SEATS } from "./committee.js";
// แท็บตั้งค่าโครงสร้างของโรงเรียน: คาบเรียน / กลุ่มสาระ / ระดับชั้นและห้อง
import { useState } from "react";
import { periodsOf, groupsOf, classLevelsOf, periodsError, parseRooms, formatRooms, MAX_PERIODS } from "./schoolConfig.js";

const row = { display:"flex", alignItems:"center", gap:8, flexWrap:"wrap", background:"#F9FAFB", borderRadius:10, padding:"8px 12px", marginBottom:8 };
const removeBtn = { border:"1.5px solid #FECACA", background:"#fff", color:"#B91C1C", borderRadius:8, padding:"6px 10px", cursor:"pointer", fontFamily:"var(--font-th)" };

let seq = 0;
const keyed = item => ({ ...item, key: ++seq });

function Card({ title, help, msg, saving, onAdd, addLabel, onSave, children }) {
  return (
    <div className="card" style={{maxWidth:640}}>
      <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>{title}</h3>
      <p style={{fontSize:13,color:"var(--TS)",marginBottom:14}}>{help}</p>
      {children}
      {msg && <div role="status" style={{fontWeight:700,fontSize:13,margin:"8px 0",color:msg.ok?"#065F46":"#B91C1C"}}>{msg.text}</div>}
      <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginTop:12}}>
        <button type="button" className="btn bx" onClick={onAdd}>➕ {addLabel}</button>
        <button type="button" className="btn bp" onClick={onSave} disabled={saving}>💾 {saving?"กำลังบันทึก...":"บันทึก"}</button>
      </div>
    </div>
  );
}

const useSaver = () => {
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const run = async (error, action) => {
    if(error) return setMsg({ ok:false, text:error });
    setSaving(true); setMsg(null);
    try { await action(); setMsg({ ok:true, text:"✅ บันทึกแล้ว" }); }
    catch { setMsg({ ok:false, text:"บันทึกไม่สำเร็จ กรุณาลองใหม่" }); }
    setSaving(false);
  };
  return { msg, saving, run };
};

export function PeriodsEditor({ settings, onSave }) {
  const [periods, setPeriods] = useState(() => periodsOf(settings).map(keyed));
  const { msg, saving, run } = useSaver();
  const edit = (key, patch) => setPeriods(list => list.map(p => p.key===key ? { ...p, ...patch } : p));
  const add = () => setPeriods(list => list.length>=MAX_PERIODS ? list : [...list, keyed({ start:list.at(-1)?.end||"08:30", end:"" })]);
  const save = () => {
    const clean = periods.map(({start,end}) => ({ start, end }));
    run(periodsError(clean), () => onSave({ ...settings, periods:clean }));
  };
  return (
    <Card title="คาบเรียน" addLabel="เพิ่มคาบ" onAdd={add} onSave={save} msg={msg} saving={saving}
      help={`กำหนดได้ไม่เกิน ${MAX_PERIODS} คาบ รายการที่จองไว้แล้วยังแสดงเวลาเดิม และนับตามเลขคาบ หลังเปลี่ยนจำนวนคาบควรอัปโหลดตารางสอนใหม่`}>
      {periods.map((p,i) => (
        <div key={p.key} style={row}>
          <b style={{width:52,fontSize:13}}>คาบ {i+1}</b>
          <input className="inp" type="time" aria-label={`คาบ ${i+1} เริ่ม`} style={{flex:"1 1 100px",width:100,minWidth:0,padding:"8px 6px"}} value={p.start} onChange={e=>edit(p.key,{start:e.target.value})}/>
          <span>–</span>
          <input className="inp" type="time" aria-label={`คาบ ${i+1} สิ้นสุด`} style={{flex:"1 1 100px",width:100,minWidth:0,padding:"8px 6px"}} value={p.end} onChange={e=>edit(p.key,{end:e.target.value})}/>
          {/* ลบได้เฉพาะคาบสุดท้าย เลขคาบที่จองไว้จะได้ไม่เลื่อน */}
          {i===periods.length-1 && i>0 && <button type="button" style={removeBtn} onClick={()=>setPeriods(list=>list.slice(0,-1))}>ลบ</button>}
        </div>
      ))}
    </Card>
  );
}

// onSave(รายชื่อใหม่, {ชื่อเดิม: ชื่อใหม่})
export function GroupsEditor({ settings, countOf, onSave }) {
  const [groups, setGroups] = useState(() => groupsOf(settings).map(name => keyed({ name, orig:name })));
  const { msg, saving, run } = useSaver();
  const remove = g => {
    const n = g.orig ? countOf(g.orig) : 0;
    if(n) return window.alert(`ยังมีผู้ใช้ ${n} คนอยู่ในกลุ่ม "${g.orig}" กรุณาย้ายไปกลุ่มอื่นในหน้าผู้ใช้ก่อน`);
    setGroups(list => list.filter(x => x.key!==g.key));
  };
  const save = () => {
    const names = groups.map(g => g.name.trim());
    const error = !names.length ? "ต้องมีอย่างน้อย 1 กลุ่ม"
      : names.some(n => !n) ? "ชื่อกลุ่มเว้นว่างไม่ได้"
      : new Set(names).size!==names.length ? "มีชื่อกลุ่มซ้ำกัน" : "";
    const renames = Object.fromEntries(groups.filter(g => g.orig && g.orig!==g.name.trim()).map(g => [g.orig, g.name.trim()]));
    run(error, async () => {
      await onSave(names, renames);
      setGroups(names.map(name => keyed({ name, orig:name })));
    });
  };
  return (
    <Card title="กลุ่มสาระ / แผนก" addLabel="เพิ่มกลุ่ม" onAdd={()=>setGroups(l=>[...l,keyed({name:"",orig:""})])} onSave={save} msg={msg} saving={saving}
      help="เมื่อเปลี่ยนชื่อ ครูในกลุ่มนั้นจะย้ายตามชื่อใหม่ ส่วนรายการนิเทศเก่ายังแสดงชื่อเดิม กลุ่มที่ยังมีผู้ใช้จะลบไม่ได้">
      {groups.map(g => (
        <div key={g.key} style={row}>
          <input className="inp" aria-label="ชื่อกลุ่ม" maxLength={80} style={{flex:"1 1 120px",width:120,minWidth:0}} value={g.name}
            onChange={e=>setGroups(l=>l.map(x=>x.key===g.key?{...x,name:e.target.value}:x))}/>
          <span style={{fontSize:12,color:"var(--TS)",width:48}}>{g.orig?`${countOf(g.orig)} คน`:"ใหม่"}</span>
          <button type="button" style={removeBtn} onClick={()=>remove(g)}>ลบ</button>
        </div>
      ))}
    </Card>
  );
}

export function ClassLevelsEditor({ settings, onSave }) {
  const [levels, setLevels] = useState(() => classLevelsOf(settings).map(l => keyed({ name:l.name, rooms:formatRooms(l.rooms) })));
  const { msg, saving, run } = useSaver();
  const edit = (key, patch) => setLevels(list => list.map(l => l.key===key ? { ...l, ...patch } : l));
  const save = () => {
    const clean = levels.map(l => ({ name:l.name.trim(), rooms:parseRooms(l.rooms) }));
    const error = !clean.length ? "ต้องมีอย่างน้อย 1 ระดับชั้น"
      : clean.some(l => !l.name || !l.rooms.length) ? "กรอกชื่อระดับชั้นและห้องให้ครบทุกแถว"
      : new Set(clean.map(l=>l.name)).size!==clean.length ? "มีระดับชั้นซ้ำกัน" : "";
    run(error, () => onSave({ ...settings, classLevels:clean }));
  };
  return (
    <Card title="ระดับชั้น / ห้อง" addLabel="เพิ่มระดับชั้น" onAdd={()=>setLevels(l=>[...l,keyed({name:"",rooms:""})])} onSave={save} msg={msg} saving={saving}
      help={'ช่องห้องใส่เป็นช่วงหรือคั่นด้วยจุลภาคได้ เช่น 1-9 หรือ 1-4, EP'}>
      {levels.map(l => (
        <div key={l.key} style={row}>
          <input className="inp" aria-label="ระดับชั้น" placeholder="เช่น ป.1" maxLength={20} style={{flex:"1 1 90px",width:"auto"}} value={l.name} onChange={e=>edit(l.key,{name:e.target.value})}/>
          <input className="inp" aria-label={`ห้องของ ${l.name}`} placeholder="เช่น 1-6" style={{flex:"2 1 160px",width:"auto"}} value={l.rooms} onChange={e=>edit(l.key,{rooms:e.target.value})}/>
          <button type="button" style={removeBtn} onClick={()=>setLevels(list=>list.filter(x=>x.key!==l.key))}>ลบ</button>
        </div>
      ))}
    </Card>
  );
}

export function CommitteeEditor({settings,groupRows,people,onSave}){
  const [seats,setSeats]=useState(()=>seatsOf(settings).map(s=>({...s})));
  const [heads,setHeads]=useState(()=>({...(settings.groupHeads||{})}));
  const [msg,setMsg]=useState(""); const [saving,setSaving]=useState(false);
  const set=(i,next)=>{ setSeats(p=>p.map((s,j)=>j===i?next:s)); setMsg(""); };
  const sorted=[...people].sort((a,b)=>(a.displayName||"").localeCompare(b.displayName||"","th"));
  const save=async()=>{
    const error=seatsError(seats); if(error){setMsg("⚠️ "+error);return;}
    setSaving(true);
    try{
      const groupHeads=Object.fromEntries(Object.entries(heads).filter(([,id])=>id));
      await onSave({...settings,committee:seats,groupHeads}); setMsg("✅ บันทึกแล้ว");
    }catch{ setMsg("⚠️ บันทึกไม่สำเร็จ กรุณาลองใหม่"); }
    setSaving(false);
  };
  const row={display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",background:"#F9FAFB",borderRadius:8,padding:"10px 12px"};
  const sel={flex:"1 1 200px",width:"auto",minWidth:0};
  return (
    <div className="card" style={{maxWidth:760}}>
      <h3 style={{fontWeight:700,color:"var(--P)",fontSize:16,marginBottom:6}}>คณะกรรมการประเมิน</h3>
      <p style={{fontSize:13,color:"var(--TS)",marginBottom:14}}>กำหนดได้ 1–{MAX_SEATS} ท่าน มีผลกับการจองใหม่เท่านั้น รายการที่จองไว้แล้วใช้กรรมการชุดเดิม</p>
      <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:12}}>
        {seats.map((s,i)=>(
          <div key={i} style={row}>
            <b style={{fontSize:13,width:60}}>ท่านที่ {i+1}</b>
            <select className="inp" style={sel} aria-label={`ผู้ประเมินท่านที่ ${i+1}`} value={s.who}
              onChange={e=>{const who=e.target.value; set(i,{who,pick:picksFor(who).includes(s.pick)?s.pick:picksFor(who)[0]});}}>
              {Object.entries(WHO).map(([k,v])=><option key={k} value={k}>{v}</option>)}
            </select>
            <select className="inp" style={sel} aria-label={`วิธีเลือกท่านที่ ${i+1}`} value={s.pick} onChange={e=>set(i,{...s,pick:e.target.value})}>
              {picksFor(s.who).map(k=><option key={k} value={k}>{PICK[k]}</option>)}
            </select>
            <button className="btn br" style={{padding:"7px 10px",fontSize:12}} disabled={seats.length<=1}
              onClick={()=>{setSeats(p=>p.filter((_,j)=>j!==i));setMsg("");}}>ลบ</button>
          </div>
        ))}
      </div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:16}}>
        <button className="btn bx" disabled={seats.length>=MAX_SEATS} onClick={()=>{setSeats(p=>[...p,{who:"any",pick:"teacher"}]);setMsg("");}}>➕ เพิ่มกรรมการ</button>
        <button className="btn bx" onClick={()=>{setSeats(DEFAULT_SEATS.map(s=>({...s})));setMsg("");}}>↺ ใช้แบบเริ่มต้น 3 ท่าน</button>
      </div>
      {seats.some(s=>s.who==="exec"&&s.pick==="locked")&&<p style={{fontSize:12.5,color:"var(--TS)",marginBottom:14}}>🔒 ผู้บริหารที่ล็อกให้แต่ละกลุ่มสาระหรือรายบุคคล กำหนดที่เมนู "ผู้บริหารประจำกลุ่มสาระ"</p>}
      {seats.some(s=>s.who==="head")&&(
        <div style={{marginBottom:16}}>
          <h4 style={{fontWeight:700,color:"var(--P)",fontSize:14,marginBottom:8}}>หัวหน้ากลุ่มสาระ</h4>
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {groupRows.map(({key,label})=>(
              <div key={key} style={row}>
                <span style={{flex:"1 1 200px",fontWeight:600,fontSize:13.5}}>📚 {label}</span>
                <select className="inp" style={sel} aria-label={`หัวหน้า ${label}`} value={heads[key]||""} onChange={e=>{setHeads(p=>({...p,[key]:e.target.value}));setMsg("");}}>
                  <option value="">- ไม่กำหนด (ครูเลือกเอง) -</option>
                  {sorted.map(u=><option key={u.id} value={u.id}>{u.displayName}</option>)}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}
      {msg&&<div style={{fontWeight:700,fontSize:13,marginBottom:10,color:msg.startsWith("✅")?"var(--G)":"var(--R)"}}>{msg}</div>}
      <button className="btn bp" disabled={saving} onClick={save}>💾 {saving?"กำลังบันทึก...":"บันทึกคณะกรรมการ"}</button>
    </div>
  );
}
