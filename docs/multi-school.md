# ขึ้นระบบแบบหลายโรงเรียน

ทำนอกเวลาใช้งาน และทำตามลำดับ **อย่า push ขึ้น `main` ก่อนข้อ 4** (push แล้ว Vercel จะขึ้นระบบจริงทันที)

## ก่อนเริ่ม

1. ทำ `docs/auth-migration.md` ให้เสร็จ (บัญชีอยู่ใน Firebase Authentication แล้ว)
2. ทดสอบกฎฐานข้อมูลในเครื่อง (ต้องมี Java)

   ```powershell
   npx -y firebase-tools@14 emulators:exec --project demo-sv "npm run test:rules"
   ```

   ต้องผ่านทุกข้อก่อนทำต่อ
3. Vercel → Settings → Environment Variables → เพิ่ม `VITE_DEFAULT_SCHOOL` = `banmi` (ให้ลิงก์เดิมยังเข้าโรงเรียนเดิม)

## ย้าย

4. ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\ที่เก็บ\service-account.json"
   node scripts/migrate-schools.mjs banmi            # ตรวจอย่างเดียว
   node scripts/migrate-schools.mjs banmi --apply    # สำรองแล้วคัดลอก
   node scripts/migrate-schools.mjs --platform-admin <อีเมลของคุณ> <รหัสผ่านอย่างน้อย 10 ตัว>
   ```

5. commit และ push ขึ้น `main` รอ deploy เสร็จ
6. วาง `firestore.rules` ใน Firebase Console → Firestore → Rules → Publish
7. ตรวจ: เข้า `?school=banmi` ด้วยบัญชีผู้ดูแลและครู, เข้า `?platform` ด้วยบัญชีผู้ดูแลกลาง,
   เพิ่มโรงเรียนทดลองแล้วดูว่าไม่เห็นข้อมูลของ banmi

ข้อมูลที่บันทึกระหว่างข้อ 4 ถึง 6 จะไม่ถูกย้าย จึงต้องแจ้งครูหยุดใช้ช่วงนั้น

## ย้อนกลับ

revert commit แล้ว push และ Publish rules ชุดเดิม ข้อมูลเดิมยังอยู่ครบ
ข้อมูลที่เกิดในระบบใหม่จะไม่ย้อนกลับไปด้วย

## เพิ่มโรงเรียนใหม่

เข้า `<ที่อยู่เว็บ>?platform` → กรอกข้อมูล → ส่งลิงก์ อีเมล และรหัสชั่วคราวให้ผู้ดูแลของโรงเรียนนั้น
อีเมลหนึ่งใช้ได้กับโรงเรียนเดียว
