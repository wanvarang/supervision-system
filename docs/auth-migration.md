# ขั้นตอนเปลี่ยนไปใช้ Firebase Authentication

ทำนอกเวลาใช้งาน และ **ทำตามลำดับ** — ถ้า push โค้ดก่อนข้อ 4 ครูจะเข้าระบบไม่ได้

## เตรียม

1. Firebase Console → Authentication → Sign-in method → เปิด **Email/Password**
2. Firebase Console → Project settings → Service accounts → **Generate new private key**
   เก็บไฟล์ไว้ **นอกโฟลเดอร์โปรเจกต์** (ใครได้ไฟล์นี้จะควบคุมฐานข้อมูลได้ทั้งหมด)
3. Vercel → Project → Settings → Environment Variables → เพิ่ม `FIREBASE_SERVICE_ACCOUNT`
   ค่า = เนื้อหาไฟล์ JSON ทั้งไฟล์ (Environment: Production, ห้ามขึ้นต้นชื่อด้วย `VITE_`)

## ย้าย

4. ย้ายบัญชี (PowerShell ในโฟลเดอร์โปรเจกต์)

   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\ที่เก็บ\service-account.json"
   node scripts/migrate-auth.mjs            # ตรวจอย่างเดียว
   node scripts/migrate-auth.mjs --apply    # ย้ายจริง (ระบบเดิมยังใช้ได้)
   ```

5. commit และ push ขึ้น `main` แล้วรอ Vercel deploy เสร็จ
6. **ทันทีหลัง deploy:** วาง `firestore.rules` ใน Firebase Console → Firestore → Rules → Publish
7. ตรวจ
   - ผู้ดูแลระบบและครูเข้าสู่ระบบด้วยรหัสเดิมได้
   - บัญชีที่สคริปต์แจ้งว่า "รหัสสั้นกว่า 6 ตัว" เข้าได้ (ส่วนนี้ทดสอบกับ emulator ไม่ได้)
   - หน้าผู้ใช้: เพิ่มบัญชีทดลอง รีเซ็ตรหัส แล้วลบ
   - กรรมการส่งแบบประเมินได้
8. เมื่อทุกอย่างผ่าน ลบรหัสผ่านเดิมออกจากฐานข้อมูล

   ```powershell
   node scripts/migrate-auth.mjs --cleanup
   ```

   **ก่อนทำข้อนี้ สมาชิกที่เข้าสู่ระบบแล้วยังอ่านรหัสเดิมได้** จึงไม่ควรทิ้งไว้นาน
9. ลบไฟล์ service account ออกจากเครื่อง (สร้างใหม่ได้เมื่อต้องใช้)

## ถ้ามีปัญหา

- **ก่อนข้อ 8** ย้อนกลับได้: revert commit แล้ว push และ Publish rules ชุดเดิม (Console เก็บประวัติไว้)
  รหัสที่ครูเปลี่ยนในระบบใหม่จะไม่ย้อนกลับไปด้วย
- ผู้ดูแลระบบลืมรหัส: `node scripts/migrate-auth.mjs --set-password <อีเมล> <รหัสใหม่>`

## สิ่งที่เปลี่ยนสำหรับผู้ใช้

- ทุกคนต้องเข้าสู่ระบบใหม่หนึ่งครั้ง
- รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัว (รหัสเดิมใช้ต่อได้)
- บัญชีที่ใช้รหัสตั้งต้น (`admin`, `school1234`) หรือรหัสสั้นกว่า 6 ตัว ต้องตั้งรหัสใหม่
- บัญชีที่ผู้ดูแลระบบเพิ่มให้ ต้องตั้งรหัสใหม่เมื่อเข้าครั้งแรก และไม่มีรหัสตั้งต้นอัตโนมัติแล้ว
