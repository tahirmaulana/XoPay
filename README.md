# XoPay

XoPay adalah closed-loop dummy payment system untuk pembayaran QR antar-user menggunakan saldo mock IDR.

XoPay menyediakan onboarding akun melalui Google, login lokal menggunakan username dan password, otorisasi pembayaran menggunakan PIN transaksi, QR open-amount, QR fixed-amount, serta ledger debit-credit pada PostgreSQL.

> Seluruh saldo dan transaksi XoPay bersifat dummy/non-riil.

## Fitur

- Login menggunakan username dan password.
- Onboarding dan login menggunakan Google.
- Akun hasil onboarding Google tetap dapat login melalui username dan password.
- Saldo awal IDR 200.000 untuk akun Google baru.
- Saldo onboarding diberikan tepat satu kali.
- Password login dan PIN transaksi dipisahkan.
- PIN wajib dimasukkan oleh payer sebelum pembayaran.
- QR Saya untuk pembayaran open-amount.
- Tagih Pembayaran untuk pembayaran fixed-amount.
- QR bertanda tangan HMAC, memiliki expiry, dan bersifat single-use.
- Scanner QR Web menggunakan ZXing.
- Scanner native menggunakan Expo Camera.
- Saldo payer dan payee diperbarui secara atomik.
- Riwayat transaksi masuk dan keluar.
- Modal pembayaran berhasil atau gagal untuk payer.
- Notifikasi pembayaran masuk untuk payee selama dashboard aktif.
- Web dan API disajikan melalui satu deployment Fly.io.
- Deployment otomatis dari GitHub Actions.

Password digunakan bersama username untuk login.

PIN digunakan secara terpisah untuk mengotorisasi pembayaran oleh payer setelah QR dipindai. Pembuatan **QR Saya** dan **Tagih Pembayaran** oleh payee tidak memerlukan PIN.

Database menyimpan `password_hash` dan `pin_hash` menggunakan bcrypt. Password dan PIN plaintext tidak disimpan dalam database atau dikembalikan melalui API.

## Google Onboarding

### Lifecycle

1. User memilih **Continue with Google**.
2. Google mengembalikan ID token kepada frontend.
3. Frontend mengirim ID token ke backend XoPay.
4. Backend memverifikasi signature, audience, issuer, expiry, email verification, dan Google subject.
5. Jika Google identity sudah terhubung, backend langsung membuat session XoPay.
6. Jika Google identity belum terhubung, backend membuat onboarding token yang berlaku selama 10 menit.
7. User memilih username.
8. User membuat password login 8 digit.
9. User membuat dan mengonfirmasi PIN transaksi 8 digit.
10. Password dan PIN wajib berbeda.
11. Backend secara atomik membuat:
    - user;
    - Google identity;
    - wallet IDR;
    - onboarding credit IDR 200.000.
12. Backend menerbitkan JWT XoPay.
13. User masuk ke dashboard.

### Login Setelah Onboarding

Akun hasil onboarding Google dapat login melalui:

- **Continue with Google**; atau
- **username + password**.

Kedua metode login mengarah ke user dan wallet XoPay yang sama.

Login ulang tidak membuat wallet baru dan tidak memberikan ulang saldo IDR 200.000.

### One-Time Onboarding Credit

Saldo onboarding dicatat menggunakan reference key unik:

```text
google:<google-sub>:onboarding
```

Constraint database mencegah onboarding credit diberikan lebih dari satu kali kepada Google identity yang sama, termasuk ketika request diulang atau terjadi request bersamaan.

## Credential Semantics

| Credential | Fungsi |
|---|---|
| Google identity | Federated authentication |
| Username | Identitas login lokal dan tampilan akun |
| Password | Login lokal |
| PIN | Otorisasi pembayaran oleh payer |
| JWT | Session XoPay setelah autentikasi |

Password dan PIN tidak boleh sama.

PIN tidak digunakan untuk login. Password tidak dapat digunakan untuk mengotorisasi pembayaran.

## Jenis QR

### QR Saya

**QR Saya** merupakan QR open-amount:

- Payee membuat payment intent tanpa nominal tetap.
- Payer memasukkan nominal setelah QR dipindai.
- Payer wajib memasukkan PIN transaksi sebelum membayar.

### Tagih Pembayaran

**Tagih Pembayaran** merupakan QR fixed-amount:

- Payee menentukan nominal saat membuat tagihan.
- Payer melihat nominal secara otomatis setelah QR dipindai.
- Payer tidak dapat mengubah nominal.
- Payee tidak perlu memasukkan PIN saat membuat tagihan.
- Payer tetap wajib memasukkan PIN transaksi sebelum membayar.

## Lifecycle Pembayaran

1. Payee membuat payment intent.
2. Backend menyimpan nonce, expiry, payee wallet, dan optional fixed amount.
3. Backend menghasilkan QR bertanda tangan HMAC.
4. Payer memindai QR.
5. Frontend meminta backend melakukan resolve dan validasi.
6. Backend mengembalikan payee dan nominal authoritative.
7. Payer memeriksa recipient dan nominal.
8. Payer memasukkan PIN transaksi.
9. Backend menentukan payer berdasarkan JWT.
10. Backend memverifikasi PIN terhadap `pin_hash` payer.
11. Backend mengunci payment intent serta wallet payer dan payee.
12. Backend memvalidasi saldo payer.
13. Backend mendebit payer dan mengkredit payee.
14. Backend menyimpan transaksi dan ledger entries.
15. Payment intent berubah dari `ACTIVE` menjadi `PAID` dalam transaksi PostgreSQL yang sama.
16. Payer menerima modal hasil pembayaran.
17. Dashboard payee mendeteksi transaksi masuk dan menampilkan notifikasi.

QR bersifat single-use dan secara default kedaluwarsa setelah 300 detik.

## Scanner QR

### Web

Scanner Web menggunakan `@zxing/browser`.

ZXing membaca QR langsung dari camera stream browser, lalu mengirim payload ke endpoint resolve XoPay.

### Android dan iOS

Scanner native menggunakan `expo-camera` dengan kamera belakang sebagai default.

## Notifikasi Pembayaran

### Payer

- Pembayaran berhasil menampilkan modal sukses.
- Modal menampilkan nominal dan payee.
- Tombol **Kembali ke Dashboard** mengarahkan payer ke Home.
- Saldo dan riwayat transaksi dimuat ulang.
- Pembayaran gagal menampilkan modal error dengan pesan backend.
- Payer tetap berada di halaman konfirmasi agar dapat mencoba kembali.

### Payee

- Dashboard melakukan polling data wallet dan transaksi.
- Transaksi `INCOMING` baru menampilkan modal **Pembayaran Masuk**.
- Saldo dan riwayat sudah diperbarui ketika modal muncul.
- Modal hanya ditampilkan sekali per transaction ID dalam sesi dashboard.

Notifikasi payee saat ini merupakan in-app notification. Web Push atau Firebase Cloud Messaging belum digunakan.

## Arsitektur

```text
Browser / Mobile
       |
       v
XoPay Web + API
       |
       v
PostgreSQL
```

Production menggunakan satu Fly App:

```text
https://xopay-tahir.fly.dev/
    -> Expo Web static application

https://xopay-tahir.fly.dev/api/*
    -> Express API
```

Express menjadi runtime utama dan melayani:

- static Expo Web;
- authentication;
- Google onboarding;
- wallet;
- QR payment intent;
- QR resolution;
- payments;
- transaction history.

## Struktur Repository

```text
XoPay/
├── app/
│   ├── App.tsx
│   ├── src/
│   │   ├── api.ts
│   │   ├── assets/
│   │   ├── components/
│   │   └── screens/
│   └── package.json
├── server/
│   ├── src/
│   │   ├── auth.ts
│   │   ├── config.ts
│   │   ├── database.ts
│   │   ├── google-auth.ts
│   │   ├── index.ts
│   │   ├── qr.ts
│   │   └── schema.ts
│   └── package.json
├── .github/
│   └── workflows/
│       └── deploy-fly.yml
├── Dockerfile
├── docker-entrypoint.sh
├── fly.toml
└── README.md
```

## Backend

### Environment

Salin template environment:

```bash
cp server/.env.example server/.env
```

Isi variabel berikut secara manual:

```env
DATABASE_URL=
DATABASE_CA_CERT_PATH=certs/ca.pem

JWT_SECRET=
QR_SIGNING_SECRET=

GOOGLE_CLIENT_ID=

CORS_ORIGIN=http://localhost:8081

PORT=3000
HOST=0.0.0.0

JWT_EXPIRES_IN=12h
QR_TTL_SECONDS=300

SEED_FIXTURES=false
```

Keterangan:

- `DATABASE_URL`: PostgreSQL connection URL.
- `DATABASE_CA_CERT_PATH`: lokasi CA certificate Database.
- `JWT_SECRET`: nilai acak minimal 32 karakter.
- `QR_SIGNING_SECRET`: nilai acak minimal 32 karakter dan berbeda dari `JWT_SECRET`.
- `GOOGLE_CLIENT_ID`: OAuth 2.0 Client ID tipe Web application.
- `CORS_ORIGIN`: daftar origin frontend yang diizinkan.
- `PORT`: port backend.
- `HOST`: alamat bind backend.
- `JWT_EXPIRES_IN`: umur JWT session XoPay.
- `QR_TTL_SECONDS`: masa berlaku payment intent QR.
- `SEED_FIXTURES`: gunakan `true` hanya untuk menyinkronkan fixture canonical.

### Instalasi dan Validasi

```bash
cd server
npm install
npm run typecheck
npm run build
npm run dev
```

### Fixture Synchronization

Untuk membuat atau menyinkronkan fixture canonical:

```env
SEED_FIXTURES=true
```

Setelah fixture tersedia:

```env
SEED_FIXTURES=false
```

Restart backend setelah mengubah nilai tersebut.

Seeder tidak mengembalikan saldo wallet existing ke saldo awal. Restart backend tidak menghapus hasil pembayaran yang telah terjadi.

### Health Check Lokal

```bash
curl http://127.0.0.1:3000/api/health
```

Expected:

```json
{
  "ok": true,
  "database": "connected"
}
```

### Uji Login Lokal

```bash
curl --max-time 15 -i \
  -X POST http://127.0.0.1:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"tahir","password":"00000000"}'
```

Respons berhasil mengembalikan JWT dan wallet TAHIR.

## App

### Environment

Salin template environment:

```bash
cp app/.env.example app/.env
```

Untuk development lokal:

```env
EXPO_PUBLIC_API_URL=http://127.0.0.1:3000/api
```

Untuk unified production deployment, frontend menggunakan relative API URL:

```env
EXPO_PUBLIC_API_URL=/api
```

### Instalasi

```bash
cd app
npm install
npx tsc --noEmit
npm run start
```

### Expo Web

```bash
npx expo start --web --clear
```

### Static Web Export

```bash
EXPO_PUBLIC_API_URL=/api npx expo export \
  --platform web \
  --output-dir dist
```

## Google Cloud Configuration

Gunakan OAuth 2.0 Client dengan application type:

```text
Web application
```

Authorized JavaScript origins:

```text
http://localhost:8081
```

Google Client ID digunakan frontend dan backend.

Frontend menggunakan Google Identity Services untuk memperoleh ID token. Backend menggunakan `google-auth-library` untuk memverifikasi ID token.

## API Utama

### Public

```text
GET  /api
GET  /api/health
GET  /api/config/public
POST /api/auth/login
POST /api/auth/google
POST /api/auth/google/complete
```

### Authenticated

```text
GET  /api/me
POST /api/me/qr
POST /api/qr/resolve
POST /api/payments
GET  /api/transactions
```

## Database

Tabel utama:

- `users`
- `user_identities`
- `wallets`
- `wallet_credits`
- `payment_intents`
- `transactions`
- `ledger_entries`

### Identity Constraints

- Username unik secara case-insensitive.
- Kombinasi Google provider dan provider subject unik.
- Satu Google identity hanya terhubung ke satu user.
- Satu user hanya memiliki satu Google identity.
- Satu wallet IDR per user.

### Monetary Constraints

- Saldo disimpan sebagai PostgreSQL `BIGINT`.
- Nominal pembayaran wajib berupa integer positif.
- Saldo wallet tidak boleh negatif.
- Debit-credit dijalankan dalam satu transaksi PostgreSQL.
- Wallet payer dan payee dikunci sebelum saldo diperbarui.
- Onboarding credit mempunyai unique reference key.
- Payment intent hanya dapat berubah menjadi `PAID` sekali.

## Deployment

Production deployment dipicu oleh push ke branch `main`:

```text
GitHub repository
        |
        v
GitHub Actions
        |
        v
Fly.io
        |
        +-- Expo Web
        +-- Express API
        |
        v
PostgreSQL
```

Workflow:

```text
.github/workflows/deploy-fly.yml
```

Workflow menjalankan:

1. Backend dependency installation.
2. Backend typecheck.
3. Backend build.
4. Frontend dependency installation.
5. Frontend typecheck.
6. Expo Web export.
7. Unified Docker image build.
8. Fly.io deployment.

### Production URL

```text
https://xopay-tahir.fly.dev
```

### Production Health Check

```bash
curl https://xopay-tahir.fly.dev/api/health
```

### Fly Runtime Secrets

Runtime secrets yang diperlukan:

```text
DATABASE_URL
DATABASE_CA_CERT_BASE64
JWT_SECRET
QR_SIGNING_SECRET
GOOGLE_CLIENT_ID
```

Verifikasi nama secrets:

```bash
flyctl secrets list -a xopay-tahir
```

### Deployment Status

```bash
flyctl status -a xopay-tahir
flyctl logs -a xopay-tahir
```

## Validasi Sebelum Commit

Backend:

```bash
cd server
npm run typecheck
npm run build
```

Frontend:

```bash
cd ../app
npx tsc --noEmit
```

Expo Web export:

```bash
EXPO_PUBLIC_API_URL=/api npx expo export \
  --platform web \
  --output-dir dist
```

Repository:

```bash
cd ..
git diff --check
git status --short
```

## Aturan Keamanan Repository

File dan nilai berikut tidak boleh di-commit:

- `.env`
- `.env.*`, kecuali `.env.example`
- `.context/`
- `CONTEXT.md`
- `certs/ca.pem`
- Database connection URI
- Database service password
- JWT secret
- QR signing secret
- Fly API token
- Google Client Secret

Pastikan `.gitignore` mencakup:

```gitignore
.context/
CONTEXT.md

.env
.env.*
!.env.example

server/certs/*.pem
```

Google Client ID bukan secret, tetapi tetap dikonfigurasi melalui environment agar deployment konsisten.

## Status

XoPay telah berhasil diuji untuk:

- login fixture;
- Google onboarding;
- saldo awal IDR 200.000;
- login ulang melalui Google;
- login ulang melalui username dan password;
- QR open-amount;
- QR fixed-amount;
- scanner QR Web;
- PIN transaction authorization;
- debit-credit saldo;
- transaction history;
- payer result modal;
- incoming payment notification;
- unified Fly.io deployment.
