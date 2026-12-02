#!/usr/bin/env python3
"""Generate the synthetic bank-email fixtures in ../fixtures.

Every name, merchant, card digit, account number and reference here is invented.
The message bodies reproduce the layouts the original parser was tested against
(including the quirks: glued labels, the four recipient-block layouts, English and
Indonesian Jenius templates). They are NOT copies of real emails: in phase 1, add
anonymized real exports (npm run anonymize) next to these.

Owner name used throughout: ANDI WIJAYA (set owner_names to this in tests).

Usage: python3 make_fixtures.py   (rewrites ../fixtures)
"""
from __future__ import annotations

import json
import re
from email.message import EmailMessage
from email.utils import format_datetime
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(__file__).resolve().parent.parent / "fixtures"
WIB = ZoneInfo("Asia/Jakarta")
OWNER = "ANDI WIJAYA"
TO = "andi.wijaya@example.com"

MANDIRI_FROM = "Livin' by Mandiri <noreply.livin@bankmandiri.co.id>"
JENIUS_FROM = "Jenius <jenius_noreply@smbci.com>"

# Labels that start a new line in the rendered plain-text part. A label glued to
# the previous word (no space) is left glued, which is how the compact template looks.
LABELS = ["Penerima", "Penyedia Jasa", "Tanggal", "Jam", "Nominal Transaksi", "Nominal Transfer",
          "Nominal Top-up", "Nominal Pembayaran", "Nominal", "Biaya Transaksi", "Biaya Transfer",
          "Total Transaksi", "Jumlah Transfer", "No. Referensi", "Nomor Referensi", "No. Ref. QRIS",
          "Merchant PAN", "Sumber Dana", "Rekening Sumber", "Tujuan Transaksi", "Keterangan", "Simpan email"]


def auth_results(domain: str, ok: bool = True) -> str:
    if ok:
        return (f"mx.google.com; dkim=pass header.i=@{domain} header.s=selector1 header.b=FIXTURE; "
                f"spf=pass (google.com: domain of noreply@{domain} designates 192.0.2.10 as permitted sender) "
                f"smtp.mailfrom=noreply@{domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from={domain}")
    return (f"mx.google.com; dkim=none; spf=fail (google.com: domain of noreply@{domain} does not designate "
            f"198.51.100.7 as permitted sender) smtp.mailfrom=noreply@{domain}; "
            f"dmarc=fail (p=REJECT sp=REJECT dis=QUARANTINE) header.from={domain}")


def to_lines(compact: str) -> str:
    text = compact
    for label in sorted(LABELS, key=len, reverse=True):
        text = re.sub(r"(?<= )" + re.escape(label) + r"(?=[\s\d])", "\n" + label, text)
    return "\n".join(line.strip() for line in text.splitlines())


def build(sender: str, subject: str, plain: str, when: datetime, n: str, domain: str, auth_ok: bool = True) -> bytes:
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = TO
    msg["Subject"] = subject
    msg["Date"] = format_datetime(when)
    msg["Message-ID"] = f"<fixture-{n}@example.invalid>"
    msg["Authentication-Results"] = auth_results(domain, auth_ok)
    msg.set_content(plain + "\n")
    html = "".join(f"<p>{line}</p>" for line in plain.splitlines() if line.strip())
    msg.add_alternative(f"<html><body><div class=\"mail\">{html}</div></body></html>\n", subtype="html")
    return bytes(msg)


def wib(y, mo, d, h, mi, s):
    return datetime(y, mo, d, h, mi, s, tzinfo=WIB)


# (id, subject, compact body, sent_at, expected)
# expected: outcome = what the NEW app must do (expense / ignore / review / unmatched / unverified)
#           python_status = what the reference Python parser returns for the same mail
MANDIRI = [
    ("m01-qris-debit", "Pembayaran Berhasil!",
     f"Penerima WARUNG SEDERHANA BAROKAH - ID Tanggal 5 Okt 2026 Jam 12:41:07 WIB Nominal Transaksi Rp 20.000,00 No. Referensi 1000000000000000001 No. Ref. QRIS 200000000001 Merchant PAN 9360000000000001 Sumber Dana {OWNER} ****4821 Simpan email",
     wib(2026, 10, 5, 12, 41, 9),
     dict(outcome="expense", python_status="expense", payment_method="qris_debit", amount="20000.00", currency="IDR",
          merchant="WARUNG SEDERHANA BAROKAH - ID", expense_at="2026-10-05T12:41:07+07:00", bank_reference="1000000000000000001")),
    ("m02-qris-credit", "Pembayaran Berhasil!",
     "Penerima KEDAI KOPI SENJA - ID Tanggal 6 Okt 2026 Jam 08:15:30 WIB Nominal Transaksi Rp 35.000,00 No. Referensi 1000000000000000002 No. Ref. QRIS 200000000002 Merchant PAN 9360000000000002 Sumber Dana Kartu Kredit Mandiri ****7712 Simpan email",
     wib(2026, 10, 6, 8, 15, 32),
     dict(outcome="expense", python_status="expense", payment_method="qris_credit", amount="35000.00", currency="IDR",
          merchant="KEDAI KOPI SENJA - ID", expense_at="2026-10-06T08:15:30+07:00", bank_reference="1000000000000000002")),
    ("m03-qris-idr-with-fee", "Pembayaran Berhasil!",
     f"Penerima Tokopedia 8800000000000001 Tanggal 1 Nov 2026 Jam 04:15:07 WIB Nominal Transaksi IDR 104.200,00 Biaya Transaksi IDR 1.000,00 Total Transaksi IDR 105.200,00 No. Referensi 1000000000000000003 Sumber Dana {OWNER} ****4821 Simpan email",
     wib(2026, 11, 1, 4, 15, 9),
     dict(outcome="expense", python_status="expense", payment_method="qris_debit", amount="104200.00", currency="IDR",
          merchant="Tokopedia 8800000000000001", expense_at="2026-11-01T04:15:07+07:00", bank_reference="1000000000000000003",
          note="Amount is Nominal Transaksi (before fee), as the original parser does. Merchant starts with tokopedia: default category shopping + confirm_category prompt.")),
    ("m04-qris-unknown-funding", "Pembayaran Berhasil!",
     "Penerima TOKO SERBA ADA - ID Tanggal 7 Okt 2026 Jam 19:02:11 WIB Nominal Transaksi Rp 48.500,00 No. Referensi 1000000000000000004 Sumber Dana BUDI HARTONO ****1111 Simpan email",
     wib(2026, 10, 7, 19, 2, 13),
     dict(outcome="review", python_status="review", note="Sumber Dana is neither a credit card nor an owner name, so the method can't be decided.")),
    ("m05-qris-missing-fields", "Pembayaran Berhasil!",
     "Penerima TOKO SERBA ADA - ID Transaksi Anda telah diproses.",
     wib(2026, 10, 8, 10, 0, 0),
     dict(outcome="review", python_status="review", note="Known subject, pattern fails: must go to Review, never be dropped.")),
    ("m06-payment-failed", "Pembayaran Tidak Berhasil",
     "Penerima TOKO SERBA ADA Tanggal 5 Agu 2026 Jam 07:30:13 WIB Nominal Transaksi Rp 18.000,00 No. Referensi 1000000000000000006",
     wib(2026, 8, 5, 7, 30, 15),
     dict(outcome="ignore", python_status="ignored")),
    ("m07-topup-pln-prepaid", "Top-up Berhasil",
     "Penyedia Jasa PLN Prabayar ****5566 Tanggal 30 Agu 2026 Jam 13:12:05 WIB Nominal Top-up Rp 500.000,00 Biaya Transaksi Rp 3.500,00 Total Transaksi Rp 503.500,00 No. Referensi 1000000000000000007",
     wib(2026, 8, 30, 13, 12, 7),
     dict(outcome="expense", python_status="expense", payment_method="transfer", amount="503500.00", currency="IDR",
          merchant="PLN Prabayar", expense_at="2026-08-30T13:12:05+07:00", bank_reference="1000000000000000007", category="utilities")),
    ("m08-topup-gopay", "Top-up Berhasil",
     "Penyedia Jasa GoPay Customer ****9988 Tanggal 30 Agu 2026 Jam 14:20:05 WIB Nominal Top-up Rp 100.000,00 Biaya Transaksi Rp 1.000,00 Total Transaksi Rp 101.000,00 No. Referensi 1000000000000000008",
     wib(2026, 8, 30, 14, 20, 7),
     dict(outcome="ignore", python_status="ignored", note="Stored-value top-up.")),
    ("m09-topup-unknown", "Top-up Berhasil",
     "Penyedia Jasa Voucher Nusantara ****1234 Tanggal 30 Agu 2026 Jam 15:12:05 WIB Nominal Top-up Rp 100.000,00 Biaya Transaksi Rp 1.000,00 Total Transaksi Rp 101.000,00 No. Referensi 1000000000000000009",
     wib(2026, 8, 30, 15, 12, 7),
     dict(outcome="review", python_status="review", candidate_amount="101000.00")),
    ("m10-card-settlement", "Pembayaran Berhasil",
     "Penyedia Jasa Kartu Kredit Mandiri ****7712 Tanggal 31 Jul 2026 Jam 09:33:15 WIB Nominal Pembayaran Rp 1.000.000,00 Biaya Transaksi Rp 0,00 Total Transaksi Rp 1.000.000,00 No. Referensi 1000000000000000010",
     wib(2026, 7, 31, 9, 33, 17),
     dict(outcome="review", python_status="ignored", payment_method="transfer",
          note="Send the parsed settlement candidate to Review.")),
    ("m11-bill-postpaid", "Pembayaran Berhasil",
     "Penyedia Jasa PLN Postpaid ****5566 Tanggal 31 Jul 2026 Jam 10:33:15 WIB Nominal Pembayaran Rp 300.000,00 Biaya Transaksi Rp 2.500,00 Total Transaksi Rp 302.500,00 No. Referensi 1000000000000000011",
     wib(2026, 7, 31, 10, 33, 17),
     dict(outcome="expense", python_status="expense", payment_method="transfer", amount="302500.00", currency="IDR",
          merchant="PLN Postpaid", expense_at="2026-07-31T10:33:15+07:00", bank_reference="1000000000000000011",
          note="Bill payments use Total Transaksi (fee included).")),
    ("m12-bill-loan", "Pembayaran Berhasil",
     "Penyedia Jasa Cicilan Motor Sejahtera Finance ****3030 Tanggal 1 Agu 2026 Jam 10:00:00 WIB Nominal Pembayaran Rp 850.000,00 Biaya Transaksi Rp 2.500,00 Total Transaksi Rp 852.500,00 No. Referensi 1000000000000000012",
     wib(2026, 8, 1, 10, 0, 2),
     dict(outcome="review", python_status="review", note="Loan / instalment payments need review.")),
    ("m13-transfer-same-bank", "Transfer Berhasil",
     "Penerima DEWI LESTARI Bank Mandiri - 1230000000001 Tanggal 13 Jul 2026 Jam 11:06:25 WIB Jumlah Transfer Rp 200.000,00 No. Referensi 1000000000000000013 Keterangan -",
     wib(2026, 7, 13, 11, 6, 27),
     dict(outcome="review", python_status="review", merchant="DEWI LESTARI", candidate_amount="200000.00")),
    ("m14-transfer-qr-compact", "Transfer Berhasil",
     f"Penerima RINA KUSUMABank BCA Tanggal14 Nov 2026 Jam10:58:25 WIB NominalRp 40.000,00 Biaya TransaksiRp 2.000,00 Total TransaksiRp 42.000,00 No. Referensi1000000000014 Keterangan - Sumber Dana {OWNER}****4821 Simpan email",
     wib(2026, 11, 14, 10, 58, 27),
     dict(outcome="review", python_status="review", merchant="RINA KUSUMA", candidate_amount="42000.00",
          note="Compact layout: labels glued to values, recipient glued to 'Bank'.")),
    ("m15-transfer-online-self", "Transfer Online Berhasil",
     f"Penerima {OWNER} Bank Tabungan Pensiunan Nasional - 4455 Tanggal 24 Des 2025 Jam 15:09:42 WIB Nominal Transfer Rp 5.600.000,00 Biaya Transfer Rp 6.500,00 Total Transaksi Rp 5.606.500,00 No. Referensi 1000000000000000015",
     wib(2025, 12, 24, 15, 9, 44),
     dict(outcome="ignore", python_status="ignored", note="Self-transfer (recipient is an owner name).")),
    ("m16-bifast-to-person", "Transfer dengan BI Fast Berhasil",
     "Penerima SITI RAHMAWATI Bank Rakyat Indonesia - 012345678901234 Tanggal 30 Agu 2026 Jam 13:10:36 WIB Nominal Transfer Rp 2.700.000,00 Biaya Transfer Rp 2.500,00 Total Transaksi Rp 2.702.500,00 Tujuan Transaksi Pembelian No. Referensi BI Fast 20260830BMRIIDJA010O0000000016",
     wib(2026, 8, 30, 13, 10, 38),
     dict(outcome="review", python_status="review", merchant="SITI RAHMAWATI", candidate_amount="2702500.00")),
    ("m17-topup-emoney", "Top-up e-money Berhasil",
     "Penyedia Jasa e-money ****6677 Tanggal 30 Mei 2026 Jam 08:32:24 WIB Nominal Top-up Rp 500.000,00 Nomor Referensi 1000000000000000017",
     wib(2026, 5, 30, 8, 32, 26),
     dict(outcome="ignore", python_status="ignored")),
    ("m18-bifast-brand-bank", "Transfer dengan BI Fast Berhasil",
     f"Penerima HENDRA Seabank - 900112233445 Tanggal 3 Okt 2026 Jam 19:15:22 WIB Nominal Transfer Rp 27.000,00 Biaya Transfer Rp 2.500,00 Total Transaksi Rp 29.500,00 Tujuan Transaksi Transfer Kekayaan No. Referensi BI Fast 20261003BMRIIDJA010O0000000018 Keterangan - Rekening Sumber {OWNER} ****4821",
     wib(2026, 10, 3, 19, 15, 24),
     dict(outcome="review", python_status="review", merchant="HENDRA", note="One-word bank brand, no 'Bank' token.")),
    ("m19-bifast-account-before-bank", "Transfer dengan BI Fast Berhasil",
     "Penerima AGUS SETIAWAN 90011223344 Bank SMBC Indonesia - ****3344 Tanggal 30 Sep 2026 Jam 17:04:04 WIB Nominal Transfer Rp 2.500.000,00 Biaya Transfer Rp 2.500,00 Total Transaksi Rp 2.502.500,00 Tujuan Transaksi Transfer No. Referensi BI Fast 20260930BMRIIDJA010O0000000019",
     wib(2026, 9, 30, 17, 4, 6),
     dict(outcome="review", python_status="review", merchant="AGUS SETIAWAN", note="Account number before the bank name.")),
    ("m20-bifast-self-brand-bank", "Transfer dengan BI Fast Berhasil",
     f"Penerima {OWNER} Seabank - 900112233446 Tanggal 3 Okt 2026 Jam 20:15:22 WIB Nominal Transfer Rp 27.000,00 Biaya Transfer Rp 2.500,00 Total Transaksi Rp 29.500,00 No. Referensi BI Fast 20261003BMRIIDJA010O0000000020",
     wib(2026, 10, 3, 20, 15, 24),
     dict(outcome="ignore", python_status="ignored", note="Self-transfer, one-word bank brand.")),
    ("m21-bifast-self-account-before-bank", "Transfer dengan BI Fast Berhasil",
     f"Penerima {OWNER} 90011223355 Bank SMBC Indonesia - ****3355 Tanggal 30 Sep 2026 Jam 18:04:04 WIB Nominal Transfer Rp 2.500.000,00 Biaya Transfer Rp 2.500,00 Total Transaksi Rp 2.502.500,00 No. Referensi BI Fast 20260930BMRIIDJA010O0000000021",
     wib(2026, 9, 30, 18, 4, 6),
     dict(outcome="ignore", python_status="ignored", note="Self-transfer, account number before bank.")),
    ("m22-unknown-subject-promo", "Promo Spesial Livin' Akhir Tahun",
     "Nikmati cashback hingga Rp 50.000 untuk transaksi QRIS pertamamu bulan ini.",
     wib(2026, 11, 20, 9, 0, 0),
     dict(outcome="unmatched", python_status="ignored", note="Unknown subject from a bank sender: log as unmatched, do not review.")),
    ("m23-forged-sender", "Pembayaran Berhasil!",
     f"Penerima TOKO PALSU - ID Tanggal 9 Okt 2026 Jam 10:00:00 WIB Nominal Transaksi Rp 9.999.000,00 No. Referensi 1000000000000000023 Sumber Dana {OWNER} ****4821 Simpan email",
     wib(2026, 10, 9, 10, 0, 2),
     dict(outcome="unverified", python_status="expense", auth_ok=False,
          note="Authentication-Results shows dkim/dmarc fail. The old parser had no check and would import it; the new app must not.")),
]

JENIUS_ID = ("Hai {name},\n\nTerima kasih telah bertransaksi menggunakan Kartu Kredit Jenius. Kamu baru saja melakukan transaksi pada\n"
             "No. Kartu: 400000******1234\nMerchant: {mer}\nTanggal & waktu transaksi: {when}\nTotal Transaksi: {amt}\n"
             "Jika kamu tidak melakukan transaksi ini, segera hubungi 1500 365.")
JENIUS_EN = ("Hi {name},\n\nThank you for using Jenius Credit Card. You've just made a transaction with\n"
             "Card number: 400000******1234\nMerchant: {mer}\nTransaction date & time: {when}\nTotal: {amt}\n"
             "If you did not make this transaction, please call 1500 365.")
NAME = "Andi Wijaya"

JENIUS = [
    ("j01-id-qris", "Notifikasi Transaksi QRIS Kartu Kredit Jenius",
     JENIUS_ID.format(name=NAME, mer="MARTABAK MANIS BANG JALI QR", when="11/10/2026 20:34:03", amt="RP 16.000,00"),
     wib(2026, 10, 11, 20, 34, 10),
     dict(outcome="expense", python_status="expense", payment_method="qris_credit", amount="16000.00", currency="IDR",
          merchant="MARTABAK MANIS BANG JALI QR", expense_at="2026-10-11T20:34:03+07:00")),
    ("j02-id-card-usd-phone-suffix", "Notifikasi Transaksi Kartu Kredit Jenius",
     JENIUS_ID.format(name=NAME, mer="CLOUDHOST, INC +18005550199 US", when="12 OCT 2026 17:21:53 WIB", amt="USD 10,80"),
     wib(2026, 10, 12, 17, 22, 0),
     dict(outcome="expense", python_status="expense", payment_method="credit_card", amount="10.80", currency="USD",
          merchant="CLOUDHOST, INC", expense_at="2026-10-12T17:21:53+07:00", note="Phone number + country code stripped from merchant.")),
    ("j03-id-card-sgd", "Transaksi Kartu Kredit d-Card",
     JENIUS_ID.format(name=NAME, mer="EXAMPLE CLOUD SINGAPORE SG", when="02/10/2026 09:10:11", amt="SGD 1,38"),
     wib(2026, 10, 2, 9, 10, 20),
     dict(outcome="expense", python_status="expense", payment_method="credit_card", amount="1.38", currency="SGD",
          merchant="EXAMPLE CLOUD SINGAPORE SG", expense_at="2026-10-02T09:10:11+07:00", note="SGD 1,38 means 1.38, not 138.")),
    ("j04-en-qris", "Credit Card QRIS Transaction Notification",
     JENIUS_EN.format(name=NAME, mer="BUBUR AYAM PAK KUMIS", when="15/10/2026 07:34:07", amt="IDR 13,000.00"),
     wib(2026, 10, 15, 7, 34, 14),
     dict(outcome="expense", python_status="expense", payment_method="qris_credit", amount="13000.00", currency="IDR",
          merchant="BUBUR AYAM PAK KUMIS", expense_at="2026-10-15T07:34:07+07:00")),
    ("j05-en-qris-thousands", "Credit Card QRIS Transaction Notification",
     JENIUS_EN.format(name=NAME, mer="TOKO ELEKTRONIK MAJU", when="15/10/2026 12:01:44", amt="IDR 1,250,000.00"),
     wib(2026, 10, 15, 12, 1, 50),
     dict(outcome="expense", python_status="expense", payment_method="qris_credit", amount="1250000.00", currency="IDR",
          merchant="TOKO ELEKTRONIK MAJU", expense_at="2026-10-15T12:01:44+07:00")),
    ("j06-en-card-usd", "Credit Card Transaction Notification",
     JENIUS_EN.format(name=NAME, mer="CLOUDHOST, INC +18005550199 US", when="12 OCT 2026 18:21:53 WIB", amt="USD 10.80"),
     wib(2026, 10, 12, 18, 22, 0),
     dict(outcome="expense", python_status="expense", payment_method="credit_card", amount="10.80", currency="USD",
          merchant="CLOUDHOST, INC", expense_at="2026-10-12T18:21:53+07:00")),
    ("j07-en-card-apple", "Credit Card Transaction Notification",
     JENIUS_EN.format(name=NAME, mer="APPLE.COM/BILL ITUNES.COM IE", when="14 OCT 2026 07:21:41 WIB", amt="IDR 75,000.00"),
     wib(2026, 10, 14, 7, 21, 48),
     dict(outcome="expense", python_status="expense", payment_method="credit_card", amount="75000.00", currency="IDR",
          merchant="APPLE.COM/BILL ITUNES.COM IE", expense_at="2026-10-14T07:21:41+07:00",
          note="apple.com/bill prefix: confirm_category prompt after logging.")),
    ("j08-en-missing-fields", "Credit Card Transaction Notification",
     "Hi Andi Wijaya,\n\nSomething about your card changed. Open the app for details.",
     wib(2026, 10, 16, 9, 0, 0),
     dict(outcome="review", python_status="review", note="Known subject, pattern fails.")),
    ("j09-id-unsupported-currency", "Notifikasi Transaksi Kartu Kredit Jenius",
     JENIUS_ID.format(name=NAME, mer="TOKYO RAMEN STAND JP", when="20/10/2026 13:00:00", amt="JPY 1.200"),
     wib(2026, 10, 20, 13, 0, 5),
     dict(outcome="review", python_status="review", note="Currency not in Settings goes to review.")),
    ("j10-refund", "Pengembalian Dana Transaksi Kartu Kredit Jenius",
     "Hai Andi Wijaya, dana sebesar Rp 75.000,00 telah dikembalikan ke Kartu Kredit Jenius kamu.",
     wib(2026, 10, 21, 10, 0, 0),
     dict(outcome="ignore", python_status="ignored")),
    ("j11-cancelled", "Transaksi Kartu Kredit Jenius Berhasil Dibatalkan",
     "Hai Andi Wijaya, transaksi kamu di TOKO ELEKTRONIK MAJU sebesar Rp 1.250.000,00 berhasil dibatalkan.",
     wib(2026, 10, 22, 10, 0, 0),
     dict(outcome="review", python_status="review", note="Cancelled transaction: review, no candidate.")),
    ("j12-card-payment-unknown-subject", "Pembayaran Kartu Kredit Jenius Berhasil",
     "Pembayaran tagihan kartu kredit kamu berhasil.",
     wib(2026, 10, 25, 10, 0, 0),
     dict(outcome="review", python_status="ignored", note="Queue the settlement confirmation for review without a candidate.")),
]


def main():
    expected = {}
    for bank, cases, sender, domain in [("mandiri", MANDIRI, MANDIRI_FROM, "bankmandiri.co.id"),
                                        ("jenius", JENIUS, JENIUS_FROM, "smbci.com")]:
        folder = OUT / bank
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("*.eml"):
            old.unlink()
        for cid, subject, body, sent, exp in cases:
            plain = to_lines(body) if bank == "mandiri" else body
            auth_ok = exp.pop("auth_ok", True)
            (folder / f"{cid}.eml").write_bytes(build(sender, subject, plain, sent, cid, domain, auth_ok))
            expected[f"{bank}/{cid}.eml"] = {"bank": bank, "subject": subject, **exp}
    (OUT / "expected.json").write_text(json.dumps(expected, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {len(expected)} fixtures to {OUT}")


if __name__ == "__main__":
    main()
