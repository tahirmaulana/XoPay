# SmartDooit DASP adapter

This adapter provides separate server-to-server routes for Crypto Pay
transactions from Indorax. It does not replace or change the native Indorax
partner routes.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/dasp/withdrawal` | Credit an XoPay account for an Indorax Crypto Pay withdrawal. |
| POST | `/api/dasp/deposit` | Debit an XoPay account for an Indorax Crypto Pay deposit. |

Native Indorax integrations continue to use
`POST /api/partner/withdrawals` and `POST /api/partner/deposits`.

## QRIS payment routes

The isolated QRIS flow uses these paired routes between SmartDooit INDORAX and
the XoPay proxy. The INDORAX API forwards the logged-in XoPay session to these
authenticated XoPay routes; browser clients use the INDORAX API routes.

| Purpose | SmartDooit INDORAX | XoPay |
| --- | --- | --- |
| Validate one-button QRIS flow | `POST /api/protocol/cryptopay/qris/authorizations` | `POST /api/protocol/cryptopay/qris/authorizations` |
| Resolve scanned QR | `POST /api/dasp/cryptopay/qris/resolve` | `POST /api/psp/cryptopay/qris/resolve` |
| Process payment | `POST /api/dasp/cryptopay/qris/payments` | `POST /api/psp/cryptopay/qris/payments` |
| Check payment after interrupted response | `GET /api/dasp/cryptopay/qris/payments/:paymentReference` | `GET /api/psp/cryptopay/qris/payments/:paymentReference` |

QR resolve accepts `{"qr":"<scanned QR payload>"}`. Payment accepts the QR,
the XoPay transaction PIN, a UUID `paymentReference`, and an optional positive
whole-IDR `amount` for variable-amount QR codes:

```json
{
  "qr": "<scanned QR payload>",
  "pin": "12345678",
  "paymentReference": "123e4567-e89b-42d3-a456-426614174000",
  "amount": 25000
}
```

The payment reference is an idempotency key. Retrying the same payer, QR, and
amount with the same reference returns the original completed payment without
another debit. Reusing the reference for a different payment is rejected.
The status route is scoped to the authenticated payer and returns `404` when
that reference has no completed QRIS payment.

The authorization route validates the authenticated XoPay payer and active QR
payment intent before the one-button flow starts. Its request contains the
authorization UUID, payment intent, IDR amount, payee username, USDC sell
estimate, quote snapshot, and linked Dynamic wallet address. It does not accept
the transaction PIN or execute a payment. The USDC transfer still uses the
existing Dynamic wallet transaction confirmation; the PIN is sent to XoPay
only by the final QRIS payment route.

The authorization route is a session-authenticated preflight, not a separate
wallet-message signature or a persisted authorization record. It leaves the
existing sell, withdrawal, and payment routes and their authentication checks
unchanged.

The native `/api/qr/resolve` and `/api/payments` routes remain available and
retain their existing behavior. QRIS payments are stored as
`QRIS_PAYMENT` transactions and appear in XoPay history as
`CryptoPay: pembayaran ke {username}` for the payer. The QRIS flow withdraws
the net USDC sell proceeds to the payer's XoPay balance before paying the QR;
any amount not used by the payment remains in that ordinary balance. It does
not create a separate QRIS refund transaction or holding balance.

## Authentication and configuration

Both DASP routes require:

```text
Authorization: Bearer <INDORAX_WITHDRAWAL_API_KEY>
Content-Type: application/json
```

Configure `INDORAX_WITHDRAWAL_API_KEY` in the XoPay server and the Indorax API
with the same random value of at least 32 characters. Keep the key in server
environment configuration; do not send it from the browser or commit it.

`INDORAX_TREASURY_USERNAME` selects the Indorax treasury wallet in XoPay and
defaults to `indorax`.

## Request payloads

Withdrawal:

```json
{
  "withdrawalId": "UUID from Indorax",
  "email": "customer@example.com",
  "amount": "50000"
}
```

Deposit:

```json
{
  "depositId": "UUID from Indorax",
  "email": "customer@example.com",
  "amount": "50000"
}
```

The amount must be a positive whole IDR amount encoded as a decimal string.
The email must match exactly one active XoPay account with a verified Google
identity. The reference ID is the idempotency key: replaying it with the same
details returns the previous transfer; reusing it with different details is
rejected.

## Ledger and history

The withdrawal route records a `DASP_WITHDRAWAL` transfer, funds the Indorax
treasury wallet, and credits the verified customer wallet in one XoPay database
transaction. The deposit route records `DASP_DEPOSIT` and applies the
corresponding customer debit and treasury credit.

XoPay history labels DASP withdrawals from the logged-in account's perspective:
the treasury sees `CryptoPay: withdrawal ke {nama akun penerima}`, while the
recipient sees `CryptoPay: withdrawal dari {nama treasury}`. The counterparty
name comes from the account at the other end of the transfer. For DASP deposits,
the sending customer sees `CryptoPay: deposit ke Indorax` and the treasury sees
`CryptoPay: deposit dari {nama pengirim}`. Native transfers retain their
existing history labels.

The accepted DASP transfer and credit types are defined in
`server/src/schema.ts`; `initializeSchema()` applies those constraints during
server startup.
