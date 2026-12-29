"""Extrai do HTML do site: links wa.me, Instagram, agendamento, e-mails, telefones e CNPJ."""

import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

from ..phone import normalize_br_phone

BOOKING_HOSTS = (
    "calendly.com", "doctoralia.com.br", "agendor", "simplesagenda", "agendaedu", "booksy.com",
    "trinks.com", "clinicorp", "feegow", "ninsaude", "iclinic", "zenklub", "avec.app", "appbarber",
    "google.com/calendar", "calendar.app.google", "cal.com", "tidycal.com", "linktr.ee/", "beacons.ai",
)
BOOKING_WORDS = re.compile(r"agend|marcar|marque|reserv|book|consulta|horário|horario|appointment", re.I)
WA_RE = re.compile(r"(wa\.me/|api\.whatsapp\.com/send|web\.whatsapp\.com/send|whatsapp://send)", re.I)
IG_RE = re.compile(r"instagram\.com/([A-Za-z0-9_.]{2,30})/?", re.I)
EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
CNPJ_RE = re.compile(r"\b(\d{2})\.?(\d{3})\.?(\d{3})/?(\d{4})-?(\d{2})\b")
PHONE_RE = re.compile(r"(?:\+?55\s?)?\(?0?([1-9]{2})\)?[\s.-]?(9?\d{4})[\s.-]?(\d{4})\b")
IG_RESERVED = {"p", "reel", "reels", "explore", "accounts", "stories", "tv", "about", "developer", "legal"}


@dataclass
class Link:
    href: str
    text: str


@dataclass
class SiteFacts:
    url: str
    wa_links: list[str] = field(default_factory=list)
    instagram_handles: list[str] = field(default_factory=list)
    booking_links: list[Link] = field(default_factory=list)
    has_booking_form: bool = False
    forms: int = 0
    emails: list[str] = field(default_factory=list)
    phones: list[str] = field(default_factory=list)
    cnpjs: list[str] = field(default_factory=list)


class _Parser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.links: list[Link] = []
        self.iframes: list[str] = []
        self.forms: list[str] = []
        self._a: dict[str, str] | None = None
        self._text: list[str] = []
        self._form_text: list[str] | None = None
        self.text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k: v or "" for k, v in attrs}
        if tag == "a" and a.get("href"):
            self._a, self._text = a, []
        elif tag == "iframe" and a.get("src"):
            self.iframes.append(a["src"])
        elif tag == "form":
            self._form_text = [a.get("action", ""), a.get("id", ""), a.get("class", "")]
        elif tag in ("input", "select", "textarea", "button") and self._form_text is not None:
            self._form_text.extend([a.get("name", ""), a.get("placeholder", ""), a.get("type", ""), a.get("value", "")])

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self._a is not None:
            self.links.append(Link(self._a["href"], " ".join(self._text).strip()[:120]))
            self._a = None
        elif tag == "form" and self._form_text is not None:
            self.forms.append(" ".join(self._form_text))
            self._form_text = None

    def handle_data(self, data: str) -> None:
        if self._a is not None:
            self._text.append(data.strip())
        if self._form_text is not None:
            self._form_text.append(data.strip())
        self.text.append(data)


def _uniq(items: list[str]) -> list[str]:
    seen: dict[str, None] = {}
    for i in items:
        seen.setdefault(i, None)
    return list(seen)


def is_booking(href: str, text: str) -> bool:
    h = href.lower()
    return any(b in h for b in BOOKING_HOSTS) or bool(BOOKING_WORDS.search(text)) or bool(BOOKING_WORDS.search(urlparse(h).path))


def parse_site(html: str, base_url: str) -> SiteFacts:
    p = _Parser()
    try:
        p.feed(html)
    except Exception:  # HTML quebrado: segue com o que leu
        pass
    facts = SiteFacts(url=base_url, forms=len(p.forms))
    own_host = urlparse(base_url).netloc.removeprefix("www.")
    for link in p.links:
        href = urljoin(base_url, link.href.strip())
        if WA_RE.search(href):
            facts.wa_links.append(href)
            continue
        if m := IG_RE.search(href):
            if m.group(1).lower() not in IG_RESERVED:
                facts.instagram_handles.append(m.group(1).lower().rstrip("."))
            continue
        if href.startswith("mailto:"):
            facts.emails.append(href[7:].split("?")[0].lower())
            continue
        if href.startswith("tel:"):
            if n := normalize_br_phone(href[4:]):
                facts.phones.append(n)
            continue
        if href.startswith(("http://", "https://")) and is_booking(href, link.text):
            host = urlparse(href).netloc.removeprefix("www.")
            # link interno só conta se o texto falar em agendar (evita menu "Consultas" genérico)
            if host != own_host or BOOKING_WORDS.search(link.text):
                facts.booking_links.append(Link(href, link.text))
    for src in p.iframes:
        if any(b in src.lower() for b in BOOKING_HOSTS):
            facts.booking_links.append(Link(urljoin(base_url, src), "iframe de agendamento"))
    facts.has_booking_form = any(BOOKING_WORDS.search(f) for f in p.forms)
    text = " ".join(p.text)
    facts.emails += [e.lower() for e in EMAIL_RE.findall(text) if not e.lower().endswith((".png", ".jpg", ".webp", ".svg"))]
    facts.phones += [n for m in PHONE_RE.finditer(text) if (n := normalize_br_phone("".join(m.groups())))]
    facts.cnpjs = _uniq(["".join(m.groups()) for m in CNPJ_RE.finditer(text)])
    facts.wa_links = _uniq(facts.wa_links)
    facts.instagram_handles = _uniq(facts.instagram_handles)
    facts.emails = _uniq(facts.emails)
    facts.phones = _uniq(facts.phones)
    seen: set[str] = set()
    facts.booking_links = [b for b in facts.booking_links if not (b.href in seen or seen.add(b.href))]
    return facts


def valid_cnpj(cnpj: str) -> bool:
    d = re.sub(r"\D", "", cnpj)
    if len(d) != 14 or d == d[0] * 14:
        return False

    def dv(base: str) -> str:
        weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2][-len(base):]
        s = sum(int(x) * w for x, w in zip(base, weights, strict=True)) % 11
        return "0" if s < 2 else str(11 - s)

    return d[12] == dv(d[:12]) and d[13] == dv(d[:13])
