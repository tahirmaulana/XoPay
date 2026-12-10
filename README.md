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
- API di-deploy ke Railway; Expo Web akan di-deploy terpisah ke Cloudflare Pages.
- Backend dideploy manual ke Railway melalui Railway CLI.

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

Rencana production:

```text
https://xopay-tahir.pages.dev/
    -> Expo Web static application

https://xopay-tahir.up.railway.app/api/*
    -> Express API
```

Express di Railway melayani:

- authentication;
- Google onboarding;
- wallet;
- QR payment intent;
- QR resolution;
- payments;
- Indorax server-to-server withdrawals;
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
│   │   ├── internal-withdrawal-helpers.ts
│   │   ├── internal-withdrawals.ts
│   │   ├── index.ts
│   │   ├── qr.ts
│   │   └── schema.ts
│   ├── Dockerfile
│   ├── docker-entrypoint.sh
│   └── package.json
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
INDORAX_WITHDRAWAL_API_KEY=
INDORAX_TREASURY_USERNAME=indorax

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
- `INDORAX_WITHDRAWAL_API_KEY`: shared bearer key acak minimal 32 karakter;
  gunakan nilai yang sama di backend Indorax. Endpoint partner nonaktif jika
  key tidak diatur.
- `INDORAX_TREASURY_USERNAME`: username wallet treasury XoPay, default `indorax`.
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

### Public partner transfer endpoints

```text
POST https://xopay-tahir.up.railway.app/api/partner/withdrawals
Authorization: Bearer <INDORAX_WITHDRAWAL_API_KEY>
Content-Type: application/json

{
  "withdrawalId": "<UUID from Indorax>",
  "email": "customer@example.com",
  "amount": "50000"
}
```

Endpoint ini tersedia melalui domain HTTPS publik XoPay dan hanya menerima
request backend yang memakai shared key. Email dinormalisasi dan harus cocok
dengan tepat satu akun aktif yang memiliki Google identity terverifikasi.
Dalam satu transaksi database, XoPay mengkredit wallet treasury,
mendebit treasury untuk transfer, lalu mengkredit wallet customer dan menulis
ledger sesuai urutan tersebut. `withdrawalId` menjadi idempotency reference;
pengulangan dengan detail yang sama mengembalikan hasil sebelumnya. Saldo tetap
dummy IDR, bukan bukti transfer uang fiat.

Deposit XoPay ke Indorax memakai endpoint publik berikut:

```text
POST https://xopay-tahir.up.railway.app/api/partner/deposits
Authorization: Bearer <INDORAX_WITHDRAWAL_API_KEY>
Content-Type: application/json

{
  "depositId": "<UUID from Indorax>",
  "email": "customer@example.com",
  "amount": "50000"
}
```

Email harus cocok dengan tepat satu akun aktif yang memiliki Google identity
terverifikasi. Dalam satu transaksi database, XoPay mendebit wallet customer,
mengkredit wallet treasury Indorax, dan mencatat ledger kedua wallet.
`depositId` menjadi idempotency reference; pengulangan dengan detail yang sama
mengembalikan hasil sebelumnya. Indorax baru mengkredit saldo customer setelah
endpoint ini mengonfirmasi transfer selesai.

Transaksi yang berasal dari Crypto Pay memakai adapter DASP terpisah agar
route partner native tetap tidak berubah:

```text
POST https://xopay-tahir.up.railway.app/api/dasp/withdrawal
POST https://xopay-tahir.up.railway.app/api/dasp/deposit
Authorization: Bearer <INDORAX_WITHDRAWAL_API_KEY>
Content-Type: application/json
```

Body withdrawal menggunakan `withdrawalId`, `email`, dan `amount`; body deposit
menggunakan `depositId`, `email`, dan `amount`. Kedua route memakai verifikasi
email dan idempotency reference yang sama dengan route partner. Transfer
withdrawal diberi tipe `DASP_WITHDRAWAL`; pada riwayat, treasury melihat
`CryptoPay: withdrawal ke <nama akun penerima>` dan penerima melihat
`CryptoPay: withdrawal dari <nama treasury>`. Route native tetap memakai tipe
dan label lama.
Panduan adapter lengkap tersedia di
[`server/src/smartdooit/smartdooit.md`](server/src/smartdooit/smartdooit.md).

## Database

Tabel utama:

- `users`
- `user_identities`
- `wallets`
- `wallet_credits`
- `payment_intents`
- `transactions`
- `ledger_entries`
- `internal_transfers`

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
- Internal withdrawal memiliki reference unik dan pasangan ledger debit-credit.
- Payment intent hanya dapat berubah menjadi `PAID` sekali.

## Deployment

### Railway API

The production Railway service is named `xopay-tahir` and builds from the
repository root using [`Dockerfile`](./Dockerfile), which packages both the web
app and API. Its public API domain is `xopay-tahir.up.railway.app`; the service
health check path is `/api/health`. Keep the replica count at one because the
current server initializes and updates the database schema during startup.

Configure these variables in the Railway service before its first deployment:

```text
DATABASE_URL
DATABASE_CA_CERT_PEM (optional; CA certificate content in PEM format)
DATABASE_CA_CERT_BASE64 (optional; base64-encoded CA certificate)
DATABASE_CA_CERT_PATH=certs/ca.pem
JWT_SECRET
QR_SIGNING_SECRET
GOOGLE_CLIENT_ID
INDORAX_WITHDRAWAL_API_KEY
INDORAX_TREASURY_USERNAME=indorax
CORS_ORIGIN=https://xopay-tahir.pages.dev
HOST=0.0.0.0
SEED_FIXTURES=false
```

Provide the CA certificate as multiline PEM in `DATABASE_CA_CERT_PEM`, as
base64 in `DATABASE_CA_CERT_BASE64`, or as an existing file at
`DATABASE_CA_CERT_PATH`. If the PEM file is available inside the container,
set the path to that file. For compatibility, PEM content already stored in
`DATABASE_CA_CERT_BASE64` is also recognized; prefer `DATABASE_CA_CERT_PEM`
for new configuration. `PORT` is supplied by Railway; do not hard-code it in
the service variables.
Use the same `INDORAX_WITHDRAWAL_API_KEY` in the Indorax backend. Keep all
secrets in Railway variables, never in the frontend or Git repository.

Deploy manually from Git Bash at the repository root:

```bash
npm install --global @railway/cli
railway login
railway link
railway up --service xopay-tahir
```

During `railway link`, select the XoPay Railway project and its `production`
environment. The CLI uses the interactive Railway login; do not put a Railway
API token in `server/.env`.

### Production health check

```text
https://xopay-tahir.up.railway.app/api/health
```

In Railway service settings, set the health check path to `/api/health`.
Railway configuration is managed in the dashboard; legacy `fly.toml` and the
repository-root Dockerfile are not used by the backend deployment.

Add `https://xopay-tahir.pages.dev` to the authorized JavaScript origins in the
Google OAuth client configuration. The Pages frontend deployment is separate.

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
- Railway project token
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
- Railway API deployment; Cloudflare Pages frontend deployment is configured separately.
