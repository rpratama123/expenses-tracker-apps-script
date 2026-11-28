#!/usr/bin/env python3
"""Draft a fixture from a local bank email for human review."""
import argparse
import html
import json
import re
import secrets
import string
import subprocess
import uuid
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OWNER = "ANDI WIJAYA"
PERSON = "BUDI CONTOH"
MASK = r"[*∗•]{2,}"
MONTHS = "Jan Feb Mar Apr May Mei Jun Jul Aug Agu Sep Oct Okt Nov Dec Des".lower().split()
SERVICES = (
    "PLN Prabayar", "PLN", "Kartu Kredit", "Credit Card", "Pinjaman", "Loan", "Finance", "Cicilan",
    "GoPay", "OVO", "ShopeePay", "DANA", "LinkAja", "e-money", "Flazz", "Brizzi", "TapCash",
)


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = None

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.skip = tag
        if not self.skip and tag in {"br", "div", "p", "td", "th", "tr", "li", "table"}:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag == self.skip:
            self.skip = None
        if not self.skip and tag in {"div", "p", "td", "th", "tr", "li", "table"}:
            self.parts.append(" ")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


class Scrubber:
    def __init__(self, args, subject, labels):
        self.args = args
        self.transfer = subject.casefold().startswith("transfer")
        self.labels = labels
        self.randomized = {}
        self.references = {}
        aliases = sorted(labels, key=len, reverse=True)
        self.markers = re.compile(r"(?<!\S)(" + "|".join(map(re.escape, aliases)) + r")(?= |$|[0-9]|Rp|IDR|(?<=:))", re.I)

    def digits(self, source):
        if source not in self.randomized:
            prefix = "000" if len(source) >= 6 else ""
            alphabet = string.digits
            generated = prefix + "".join(secrets.choice(alphabet) for _ in range(len(source) - len(prefix)))
            if generated == source:
                generated = generated[:-1] + str((int(generated[-1]) + 1) % 10)
            self.randomized[source] = generated
        return self.randomized[source]

    def mask(self, value):
        match = re.search(r"(" + MASK + r")([0-9]{4})\b", value)
        if not match:
            return ""
        space = " " if match.start() and value[match.start() - 1].isspace() else ""
        return space + match[1] + self.digits(match[2])

    def merchant(self, value):
        phone = re.search(r" \+([0-9]{7,}) ([A-Z]{2})$", value)
        prefix = next((name for name in ("Tokopedia", "Shopee", "APPLE.COM/BILL")
                       if re.match(re.escape(name) + r"(?:\b|$)", value, re.I)), None)
        merchant = prefix + " CONTOH" if prefix else "TOKO CONTOH"
        if phone:
            return merchant + " +" + self.digits(phone[1]) + " " + phone[2]
        if self.transfer:
            name = OWNER if self.args.self_transfer else PERSON
            head, separator, account = value.partition(" - ")
            bank = re.search(r"(?<!^)(?<![a-z])Bank [A-Za-z]", head)
            if not bank:
                bank = re.search(r" Bank [A-Za-z]", head, re.I)
            if bank:
                before = head[:bank.start()].rstrip()
                number = re.search(r" ([0-9]{4,})$", before)
                if number:
                    name += " " + self.digits(number[1])
                if head[bank.start()].isspace() or before != head[:bank.start()]:
                    name += " "
                name += "Bank Contoh"
            elif separator:
                name += " Contohbank"
            if separator:
                account_number = re.search(r"([0-9]{4,})", account)
                name += " - " + (self.mask(account) or (self.digits(account_number[1]) if account_number else "0000"))
            return name
        suffix = re.search(r"(?: - | )([A-Z]{2})$", value)
        return merchant + (suffix[0] if suffix else "")

    def safe_value(self, key, marker, value):
        if key == "merchant" and marker.casefold() == "penyedia jasa":
            service = next((name for name in SERVICES if name.casefold() in value.casefold()), "Penyedia Contoh")
            masked = self.mask(value)
            return service + (" " + masked.lstrip() if masked else "")
        if key == "merchant":
            return self.merchant(value)
        if key == "funding_source" or marker.casefold() == "rekening sumber":
            if "kartu kredit" in value.casefold():
                name = "Kartu Kredit Contoh"
            else:
                name = OWNER if self.args.owner_funding or marker.casefold() == "rekening sumber" else PERSON
            return name + self.mask(value)
        if key in {"principal", "fee", "total"}:
            amount = re.match(r"(Rp|[A-Za-z]{3})( ?)([0-9][0-9.,]*)", value, re.I)
            if amount:
                def redact(match):
                    digits = match[0]
                    if len(digits) >= 6:
                        return self.digits(digits)
                    return ("1" if digits[0] != "0" else "0") + "0" * (len(digits) - 1)
                return amount[1] + amount[2] + re.sub(r"[0-9]+", redact, amount[3])
            return ""
        if key in {"ref", "qris_reference"}:
            reference = re.match(r"[A-Za-z0-9_-]{1,120}", value)
            if reference:
                original = reference[0]
                if original not in self.references:
                    self.references[original] = re.sub(
                        r"[0-9]+|[A-Za-z]+", lambda part: self.digits(part[0]) if part[0].isdigit()
                        else "".join(secrets.choice(string.ascii_uppercase) for _ in part[0]), original,
                    )
                return self.references[original]
            return ""
        if key in {"date", "time", "datetime"}:
            month = re.match(r"([0-9]{1,2}) ([A-Za-z]{3}) [0-9]{4}\b", value)
            slash = re.match(r"[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}\b", value)
            clock = re.search(r"\b[0-9]{2}:[0-9]{2}:[0-9]{2}( WIB)?\b", value, re.I)
            date = ""
            if month and month[2].lower() in MONTHS:
                date = ("05" if len(month[1]) == 2 else "5") + " " + month[2] + " 2026"
            elif slash:
                date = "05/11/2026"
            time = "08:30:00" + (clock[1] or "") if clock else ""
            return date if key == "date" else time if key == "time" else " ".join(filter(None, (date, time)))
        if marker.casefold() == "merchant pan":
            number = re.search(r"[0-9]{6,}", value)
            return self.digits(number[0]) if number else "-"
        return "-"

    def body(self, text):
        normalized = " ".join(html.unescape(text).split())
        markers = list(self.markers.finditer(normalized))
        chunks = []
        for i, marker in enumerate(markers):
            end = markers[i + 1].start() if i + 1 < len(markers) else len(normalized)
            raw = normalized[marker.end():end]
            value = self.safe_value(self.labels[marker[0].casefold()], marker[0], raw.strip())
            separator = " " if value and (not raw or raw.startswith(" ")) else ""
            chunks.append(marker[0] + separator + value)
        return "\n".join(chunks) or "Sample bank notification."


def sanitized_authentication(headers, domain):
    script = (
        "const {outcomes}=require(process.argv[1]);"
        "const headers=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
        "console.log(JSON.stringify(outcomes(headers,process.argv[2])));"
    )
    result = subprocess.run(
        ["node", "-e", script, str(ROOT / "src/EmailAuth.js"), domain],
        input=json.dumps(headers), text=True, capture_output=True, check=True,
    )
    outcomes = json.loads(result.stdout)
    dkim = "dkim=pass header.d=" + domain if outcomes["dkim"] else "dkim=fail"
    dmarc = "dmarc=pass header.from=" + domain if outcomes["dmarc"] else "dmarc=fail"
    return "mx.google.com; " + dkim + "; " + dmarc


def anonymize(args):
    source = BytesParser(policy=policy.default).parsebytes(args.file.read_bytes())
    rules = [rule for bank in ("mandiri", "jenius") for rule in json.loads((ROOT / f"rules/{bank}.json").read_text())]
    addresses = list(getattr(source.get("From"), "addresses", []))
    sender = addresses[0].addr_spec.lower() if len(addresses) == 1 else ""
    sender_rules = [rule for rule in rules if sender in rule["match"]["from"]]
    if not sender_rules:
        raise ValueError("The input needs a single recognized bank sender.")

    subject = str(source.get("Subject", "")).strip()
    exact = {item.casefold(): item for rule in sender_rules for item in rule["match"].get("subject", [])}
    contains = [term for rule in sender_rules for term in rule["match"].get("subject_contains", [])]
    safe_subject = exact.get(subject.casefold()) or next(
        (term.capitalize() + " sample" for term in contains if term in subject.casefold()), "Sample bank notification",
    )
    labels = {
        alias.casefold(): key for rule in sender_rules for key, aliases in rule.get("extract", {}).get("labels", {}).items()
        for alias in aliases
    }
    labels["rekening sumber"] = "funding_source"
    scrubber = Scrubber(args, safe_subject, labels)
    plain = source.get_body(preferencelist=("plain",))
    rich = source.get_body(preferencelist=("html",))
    parsed_html = VisibleText()
    if rich:
        parsed_html.feed(rich.get_content(errors="replace"))

    output = EmailMessage(policy=policy.SMTP)
    output["From"] = sender
    output["Subject"] = safe_subject
    output["Date"] = "Sat, 28 Nov 2026 08:30:00 +0700"
    fixture_id = uuid.uuid4()
    output["Message-ID"] = f"<fixture-{fixture_id}@example.invalid>"
    auth = [
        {"name": name, "value": value} for name, value in source.raw_items()
        if name.lower() == "authentication-results"
    ]
    output["Authentication-Results"] = sanitized_authentication(auth, sender.rsplit("@", 1)[1])
    plain_body = plain.get_content(errors="replace") if plain else "".join(parsed_html.parts)
    output.set_content(scrubber.body(plain_body))
    if rich:
        rich_body = scrubber.body("".join(parsed_html.parts))
        output.add_alternative("<pre>" + html.escape(rich_body) + "</pre>", subtype="html")

    output_path = ROOT / "dev/anonymized" / f"{sender_rules[0]['bank']}-{fixture_id}.eml"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("xb") as destination:
        destination.write(output.as_bytes())
    print("Fixture draft:", output_path)
    print("Rebuilt headers and body fields, replaced names and account details, and generated a synthetic Message-ID.")
    print("Review the draft and add an expected result before moving it into fixtures/.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--owner-funding", action="store_true", help="Use the fixture owner for a known debit account.")
    parser.add_argument("--self-transfer", action="store_true", help="Use the fixture owner as the transfer recipient.")
    args = parser.parse_args()
    try:
        anonymize(args)
    except ValueError as error:
        if str(error) == "The input needs a single recognized bank sender.":
            parser.exit(1, str(error) + "\n")
        parser.exit(1, "Could not read or anonymize the email.\n")
    except (OSError, subprocess.SubprocessError):
        parser.exit(1, "Could not read or anonymize the email.\n")


if __name__ == "__main__":
    main()
