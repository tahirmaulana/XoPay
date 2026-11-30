# XoPay

XoPay adalah closed-loop dummy payment system untuk pembayaran QR antar-user menggunakan saldo fixture IDR non-riil.

## Fixture

| Username | Display Name | Password Login | PIN Transaksi | Saldo Awal |
|---|---|---:|---:|---:|
| `indomaret` | INDOMARET | `00000000` | `12345678` | IDR 100.000 |
| `akhdan` | AKHDAN | `00000000` | `11111111` | IDR 200.000 |
| `farros` | FARROS | `00000000` | `22222222` | IDR 200.000 |
| `tahir` | TAHIR | `00000000` | `33333333` | IDR 200.000 |

Password digunakan bersama username untuk login.

PIN digunakan secara terpisah untuk mengotorisasi pembayaran oleh payer setelah QR dipindai. Pembuatan **QR Saya** dan **Tagih Pembayaran** oleh payee tidak memerlukan PIN.

Database menyimpan `password_hash` dan `pin_hash` menggunakan bcrypt. Password dan PIN plaintext tidak disimpan dalam database atau dikembalikan melalui API.

> Seluruh saldo dan transaksi XoPay bersifat dummy/non-riil.

## Backend

### Environment

Salin template environment:

```bash
cp server/.env.example server/.env
```

Isi variabel berikut secara manual:

- `DATABASE_URL`: PostgreSQL connection URI dari Aiven.
- `JWT_SECRET`: nilai acak minimal 32 karakter.
- `QR_SIGNING_SECRET`: nilai acak minimal 32 karakter dan harus berbeda dari `JWT_SECRET`.
- `CORS_ORIGIN`: origin frontend yang diizinkan.
- `PORT`: port backend.
- `HOST`: alamat bind backend.
- `SEED_FIXTURES`: gunakan `true` hanya untuk membuat atau menyinkronkan fixture awal.

Jangan commit file `.env` atau credential Aiven ke repository.

### Instalasi dan validasi

```bash
cd server
npm install
npm run typecheck
npm run build
npm run dev
```

Saat fixture pertama kali dibuat atau credential fixture perlu disinkronkan, gunakan:

```env
SEED_FIXTURES=true
```

Setelah fixture terverifikasi, ubah kembali menjadi:

```env
SEED_FIXTURES=false
```

Kemudian restart backend.

Schema database dibuat secara idempotent saat backend dimulai. Seeder tidak mengembalikan saldo wallet existing ke saldo awal. Dengan demikian, restart backend tidak menghapus hasil pembayaran yang sudah terjadi.

### Health check

```bash
curl http://127.0.0.1:3000/health
```

Expected response:

```json
{
  "ok": true,
  "database": "connected"
}
```

### Uji login

```bash
curl --max-time 15 -i \
  -X POST http://127.0.0.1:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"tahir","password":"00000000"}'
```

Respons berhasil mengembalikan JWT dan data wallet user.

## App

### Environment

Salin template environment:

```bash
cp app/.env.example app/.env
```

Isi `EXPO_PUBLIC_API_URL` dengan URL backend yang dapat dijangkau.

```env
EXPO_PUBLIC_API_URL=http://127.0.0.1:3000
```

### Menjalankan aplikasi

```bash
cd app
npm install
npm run start
```

Untuk menjalankan Expo Web dengan cache bersih:

```bash
npx expo start --web --clear
```

## Autentikasi dan Otorisasi Pembayaran

### Login

1. User memasukkan username dan password.
2. Backend mencari user aktif berdasarkan username.
3. Backend membandingkan password dengan `password_hash`.
4. Backend mengembalikan JWT dan data wallet jika credential valid.
5. JWT digunakan untuk menentukan identitas user dan wallet aktif.

### Pembayaran

1. Payer memindai QR XoPay.
2. App meminta backend melakukan resolve dan validasi QR.
3. App menampilkan payee dan nominal authoritative dari backend.
4. Payer memasukkan PIN transaksi.
5. Backend menentukan payer berdasarkan JWT.
6. Backend membandingkan PIN dengan `pin_hash` milik payer.
7. Debit-credit hanya dijalankan jika PIN valid.

PIN tidak dapat digunakan untuk memilih atau mengotorisasi wallet user lain karena backend selalu mencocokkan PIN dengan user yang terdapat pada JWT aktif.

## Jenis QR

### QR Saya

**QR Saya** merupakan QR open-amount:

- Payee membuat payment intent tanpa nominal tetap.
- Payer memasukkan nominal setelah QR dipindai.
- Payer tetap wajib memasukkan PIN transaksi.

### Tagih Pembayaran

**Tagih Pembayaran** merupakan QR fixed-amount:

- Payee menentukan nominal saat membuat tagihan.
- Payer melihat nominal secara otomatis setelah QR dipindai.
- Payer tidak dapat mengubah nominal.
- Payee tidak perlu memasukkan PIN saat membuat tagihan.
- Payer tetap wajib memasukkan PIN sebelum membayar.

## Lifecycle QR

1. Payee membuat payment intent.
2. Backend menyimpan nonce, expiry, payee wallet, dan optional fixed amount.
3. Backend menghasilkan QR bertanda tangan HMAC.
4. Payer memindai QR.
5. App meminta backend melakukan resolve dan validasi.
6. Payer memeriksa recipient dan nominal authoritative dari backend.
7. Payer memasukkan PIN transaksi.
8. Backend memverifikasi PIN terhadap user pada JWT aktif.
9. Backend mengunci payment intent serta wallet payer dan payee.
10. Backend mendebit payer dan mengkredit payee.
11. Backend menyimpan transaksi dan ledger.
12. Payment intent berubah dari `ACTIVE` menjadi `PAID` dalam transaksi PostgreSQL yang sama.

QR bersifat single-use dan secara default kedaluwarsa setelah 300 detik.

## Aturan Keamanan Repository

File berikut tidak boleh di-commit:

- `.env`
- `.env.*`, kecuali `.env.example`
- `.context/`
- `CONTEXT.md`
- Database connection URI
- Password Aiven
- JWT secret
- QR signing secret

Pastikan `.gitignore` mencakup:

```gitignore
.context/
CONTEXT.md

.env
.env.*
!.env.example
```
