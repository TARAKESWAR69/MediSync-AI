"""Match planning horizons and supply-network entities in an operator question."""

import re
from typing import Any


_GENERIC_FACILITY_WORDS = {
    "district", "hospital", "supply", "depot", "medical", "health", "centre",
    "center", "clinic", "rural", "block", "urban", "regional", "institute",
    "general", "community", "primary", "synthetic", "valley",
}
_REGIONS = ("North", "South", "East", "West", "Central")


def clean_facility_name(name: str) -> str:
    return name.replace(" (Synthetic)", "").strip()


def extract_horizon(question: str, default_horizon: int) -> int:
    q = question.lower()
    if re.search(r"\b(?:24[ -]*(?:hours?|h)|tomorrow)\b", q):
        return 1
    m = re.search(r"\b(\d+)[\s-]*days?\b", q)
    if m:
        return max(1, min(14, int(m.group(1))))
    return default_horizon


def contains_token(ql: str, token: str) -> bool:
    t = token.strip().lower()
    if not t:
        return False
    if len(t) <= 4 or " " not in t:
        return bool(re.search(rf"\b{re.escape(t)}\b", ql))
    return t in ql


def match_facility(ql: str, facilities: list[dict[str, Any]]) -> dict[str, Any] | None:
    for f in facilities:
        clean = clean_facility_name(f["name"]).split(" - ")[0].strip().lower()
        if clean and clean in ql:
            return f
        if contains_token(ql, f["city"]) or contains_token(ql, f["id"]):
            return f
    for f in facilities:
        clean = clean_facility_name(f["name"]).split(" - ")[0].strip().lower()
        words = [w for w in re.split(r"[^a-z0-9]+", clean) if len(w) >= 4 and w not in _GENERIC_FACILITY_WORDS]
        if any(contains_token(ql, w) for w in words):
            return f
    return None


def match_medicine(ql: str, medicines: list[dict[str, Any]]) -> dict[str, Any] | None:
    for m in medicines:
        if m["generic_name"].lower() in ql or contains_token(ql, m["id"]):
            return m
    for m in medicines:
        first_word = m["generic_name"].lower().split()[0]
        if contains_token(ql, first_word):
            return m
    return None


def match_category(ql: str, medicines: list[dict[str, Any]]) -> str | None:
    for cat in sorted({m["category"] for m in medicines}):
        stem = cat.lower().rstrip("s")
        if stem and stem in ql:
            return cat
    return None


def match_region(ql: str) -> str | None:
    for reg in _REGIONS:
        if contains_token(ql, reg):
            return reg
    return None
