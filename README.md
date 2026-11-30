# XoPay

XoPay adalah closed-loop dummy payment system untuk pembayaran QR antar-user
dengan saldo fixture IDR non-riil.

## Fixture

| Username | Display name | Password | PIN | Saldo |
|---|---|---:|---:|
| indomaret | INDOMARET | 00000000 | 12345678 | IDR 100.000 |
| akhdan | AKHDAN | 0000000 | 11111111 | IDR 200.000 |
| farros | FARROS | 0000000 | 22222222 | IDR 200.000 |
| tahir | TAHIR | 0000000 | 33333333 | IDR 200.000 |

PIN hanya digunakan sebagai input fixture. Database menyimpan hash bcrypt,
bukan nilai PIN plaintext.

## Backend

1. Salin template environment:

   cp server/.env.example server/.env

2. Isi secara manual:

   - DATABASE_URL: PostgreSQL connection URI dari Aiven.
   - JWT_SECRET: nilai acak minimal 32 karakter.
   - QR_SIGNING_SECRET: nilai acak minimal 32 karakter dan berbeda dari JWT_SECRET.
   - CORS_ORIGIN: origin frontend yang diizinkan.
   - PORT dan HOST: konfigurasi bind backend.
   - SEED_FIXTURES: true hanya untuk membuat atau menyinkronkan fixture awal.

3. Instal dan validasi:

   cd server
   npm install
   npm run typecheck
   npm run build
   npm run dev

4. Setelah fixture terverifikasi, ubah SEED_FIXTURES=false dan restart backend.

Schema database dibuat secara idempotent saat backend dimulai.

Seeder tidak mengembalikan saldo wallet existing ke saldo awal. Dengan demikian,
restart backend tidak menghapus hasil pembayaran yang sudah terjadi.

## Mobile

1. Salin environment:

   cp app/.env.example app/.env

2. Isi EXPO_PUBLIC_API_URL dengan URL backend yang dapat dijangkau perangkat.

3. Jalankan:

   cd app
   npm install
   npm run start

## Lifecycle QR

1. Payee membuat payment intent.
2. Backend menyimpan nonce, expiry, payee wallet, dan optional fixed amount.
3. Backend menghasilkan QR bertanda tangan HMAC.
4. Payer memindai QR.
5. Mobile meminta backend melakukan resolve dan validasi.
6. Payer menyetujui recipient dan nominal authoritative dari backend.
7. Backend mengunci payment intent serta wallet payer dan payee.
8. Backend mendebit payer, mengkredit payee, menyimpan transaksi dan ledger.
9. Payment intent berubah dari ACTIVE menjadi PAID dalam transaksi PostgreSQL yang sama.

QR bersifat single-use dan default kedaluwarsa setelah 300 detik.
