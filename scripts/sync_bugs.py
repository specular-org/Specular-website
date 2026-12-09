#!/usr/bin/env python3
"""Snapshot the public Specular bug sheet into bugs/data.json.

The Google Sheet stays the single source of truth for findings. This script
downloads it as .xlsx (the only export that keeps link targets), reads the
"Bugs found" and "Systems checked" tabs by header name, joins them with the
curated per-system metadata in bugs/systems.json, and writes bugs/data.json
for the static page in bugs/. It only uses the Python standard library.

    python3 scripts/sync_bugs.py              # download the sheet and update
    python3 scripts/sync_bugs.py --logos      # also fetch missing system logos
    python3 scripts/sync_bugs.py --xlsx FILE  # read a local export instead

The run fails (and leaves the previous snapshot in place) when the sheet no
longer has the expected tab or columns, or when it suddenly lost a large part
of its rows.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

SHEET_ID = "1AVXdKjNfD4952hZqyB-_wTdrzeTw0SD73f3F0zWJ0as"
SHEET_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit?gid=996176958#gid=996176958"
EXPORT_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=xlsx"

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "bugs" / "data.json"
SYSTEMS_PATH = ROOT / "bugs" / "systems.json"
LOGO_DIR = ROOT / "assets" / "systems"

BUGS_TAB = "bugs found"
SYSTEMS_TAB = "systems checked"
# Largest share of findings the sheet may lose between two runs.
MAX_SHRINK = 0.3
USER_AGENT = "specular-website-sync"

NS_MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
NS_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
NS_PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"
HYPERLINK_RE = re.compile(r'^=?\s*HYPERLINK\(\s*"((?:[^"]|"")*)"', re.IGNORECASE)


class SyncError(Exception):
    pass


# --------------------------------------------------------------------------
# .xlsx reading
# --------------------------------------------------------------------------


def _column(ref: str) -> str:
    return re.match(r"[A-Z]+", ref).group(0)


def read_workbook(path: Path) -> dict[str, list[dict[str, dict]]]:
    """Return {lowercased tab name: [row, ...]}; a row maps column letter to
    {"text": str, "url": str | None}."""
    with zipfile.ZipFile(path) as archive:
        strings: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            shared = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            for item in shared.findall(f"{NS_MAIN}si"):
                strings.append("".join(t.text or "" for t in item.iter(f"{NS_MAIN}t")))

        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {rel.get("Id"): rel.get("Target") for rel in rels.findall(f"{NS_PKG}Relationship")}

        tabs: dict[str, list[dict[str, dict]]] = {}
        for sheet in workbook.iter(f"{NS_MAIN}sheet"):
            target = targets[sheet.get(f"{NS_REL}id")].lstrip("/")
            part = target if target.startswith("xl/") else f"xl/{target}"
            tabs[sheet.get("name", "").strip().lower()] = _read_sheet(archive, part, strings)
        return tabs


def _read_sheet(archive: zipfile.ZipFile, part: str, strings: list[str]) -> list[dict[str, dict]]:
    root = ET.fromstring(archive.read(part))

    # Links inserted through the UI live in a relationship part, not a formula.
    linked: dict[str, str] = {}
    rels_part = part.replace("worksheets/", "worksheets/_rels/") + ".rels"
    if rels_part in archive.namelist():
        rels = ET.fromstring(archive.read(rels_part))
        targets = {rel.get("Id"): rel.get("Target") for rel in rels.findall(f"{NS_PKG}Relationship")}
        for link in root.iter(f"{NS_MAIN}hyperlink"):
            url = targets.get(link.get(f"{NS_REL}id"))
            if url:
                linked[link.get("ref", "").split(":")[0]] = url

    # Neighbouring cells with the same formula are exported as one "shared"
    # formula: only the first cell carries the text, the others point at it.
    shared: dict[str, str] = {}
    for formula in root.iter(f"{NS_MAIN}f"):
        if formula.get("t") == "shared" and formula.text:
            shared[formula.get("si", "")] = formula.text

    rows = []
    for row in root.iter(f"{NS_MAIN}row"):
        cells: dict[str, dict] = {}
        for cell in row.findall(f"{NS_MAIN}c"):
            ref = cell.get("r", "")
            kind = cell.get("t")
            value = cell.find(f"{NS_MAIN}v")
            text = ""
            if kind == "s" and value is not None:
                text = strings[int(value.text)]
            elif kind == "inlineStr":
                text = "".join(t.text or "" for t in cell.iter(f"{NS_MAIN}t"))
            elif value is not None:
                text = value.text or ""
            url = linked.get(ref)
            formula = cell.find(f"{NS_MAIN}f")
            if formula is not None:
                source = formula.text
                if not source and formula.get("t") == "shared":
                    source = shared.get(formula.get("si", ""))
                match = HYPERLINK_RE.match(source or "")
                if match:
                    url = match.group(1).replace('""', '"')
            text = text.strip()
            if text or url:
                cells[_column(ref)] = {"text": text, "url": url}
        if cells:
            rows.append(cells)
    return rows


def table(rows: list[dict[str, dict]], required: list[str], tab: str) -> list[dict[str, dict]]:
    """Turn sheet rows into dicts keyed by lowercased header text."""
    if not rows:
        raise SyncError(f'tab "{tab}" is empty')
    header = {cell["text"].strip().lower(): col for col, cell in rows[0].items() if cell["text"]}
    missing = [name for name in required if name not in header]
    if missing:
        raise SyncError(f'tab "{tab}" has no column named {", ".join(missing)}; found {sorted(header)}')
    empty = {"text": "", "url": None}
    return [{name: row.get(col, empty) for name, col in header.items()} for row in rows[1:]]


# --------------------------------------------------------------------------
# Building the snapshot
# --------------------------------------------------------------------------


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "system"


def repo_owner(repo: str | None) -> tuple[str, str] | None:
    match = re.match(r"https?://(github|gitlab)\.com/([^/]+)/", (repo or "") + "/")
    return (match.group(1), match.group(2)) if match else None


def logo_for(repo: str | None) -> str | None:
    owner = repo_owner(repo)
    if not owner:
        return None
    for path in sorted(LOGO_DIR.glob(f"{owner[0]}-{owner[1].lower()}.*")):
        return f"assets/systems/{path.name}"
    return None


def build(tabs: dict[str, list[dict[str, dict]]], catalog: list[dict]) -> tuple[dict, list[str]]:
    if BUGS_TAB not in tabs:
        raise SyncError(f'no tab named "{BUGS_TAB}"; found {sorted(tabs)}')
    bug_rows = table(tabs[BUGS_TAB], ["system", "finding"], BUGS_TAB)
    scopes: dict[str, dict] = {}
    if SYSTEMS_TAB in tabs:
        for row in table(tabs[SYSTEMS_TAB], ["system"], SYSTEMS_TAB):
            name = row["system"]["text"]
            if name:
                scopes[name.lower()] = {
                    "scope": row.get("scope", {}).get("text") or None,
                    "details": row.get("details", {}).get("url") or None,
                }

    canonical: dict[str, dict] = {}
    for entry in catalog:
        for name in [entry["name"], *entry.get("aliases", [])]:
            canonical[name.lower()] = entry

    systems: dict[str, dict] = {}
    findings = []
    uncatalogued: list[str] = []

    def system_index(sheet_name: str) -> int:
        entry = canonical.get(sheet_name.lower())
        if entry is None:
            entry = {"name": sheet_name, "type": "Other"}
            canonical[sheet_name.lower()] = entry
            uncatalogued.append(sheet_name)
        name = entry["name"]
        if name not in systems:
            checked = scopes.get(entry.get("checkedAs", name).lower(), {})
            logo = entry["logo"] if "logo" in entry else logo_for(entry.get("repo"))
            systems[name] = {
                "id": slugify(name),
                "name": name,
                "type": entry.get("type") or "Other",
                "repo": entry.get("repo"),
                "logo": logo or None,
                "scope": checked.get("scope"),
                "details": checked.get("details"),
            }
        return list(systems).index(name)

    for row in bug_rows:
        sheet_name = row["system"]["text"]
        finding = row["finding"]["text"]
        if not sheet_name or not finding:
            continue  # totals at the bottom of the sheet, blank lines
        index = system_index(sheet_name)
        name = list(systems)[index]
        cell = lambda key: row.get(key, {"text": "", "url": None})
        item = {
            "sys": index,
            "sub": sheet_name if sheet_name.lower() != name.lower() else "",
            "protocol": cell("protocol")["text"],
            "lang": cell("language")["text"],
            "finding": finding,
            "kind": cell("new/known")["text"],
            "ref": cell("reference")["text"],
            "refUrl": cell("reference")["url"] or "",
            "status": cell("status")["text"],
            # The Notes column stays in the sheet: the page does not show it.
            "link": cell("link")["text"],
            "url": cell("link")["url"] or "",
        }
        findings.append({key: value for key, value in item.items() if value != ""})

    if not findings:
        raise SyncError(f'tab "{BUGS_TAB}" has no findings')

    data = {
        "sheet": SHEET_URL,
        "systems": [{k: v for k, v in system.items() if v is not None} for system in systems.values()],
        "findings": findings,
    }
    return data, uncatalogued


def dump(data: dict, updated: str) -> str:
    """One system / finding per line, so that the git history reads as a changelog."""
    line = lambda item: "    " + json.dumps(item, ensure_ascii=False, separators=(",", ":"))
    return (
        "{\n"
        f'  "updated": {json.dumps(updated)},\n'
        f'  "sheet": {json.dumps(data["sheet"])},\n'
        '  "systems": [\n' + ",\n".join(line(s) for s in data["systems"]) + "\n  ],\n"
        '  "findings": [\n' + ",\n".join(line(f) for f in data["findings"]) + "\n  ]\n"
        "}\n"
    )


# --------------------------------------------------------------------------
# Logos
# --------------------------------------------------------------------------


def http_get(url: str, token: str | None = None) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    if token and url.startswith("https://api.github.com/"):
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def fetch_logos(catalog: list[dict]) -> list[str]:
    """Download the avatar of every organization that owns a catalogued repo.

    Repositories owned by a personal account are skipped on purpose: their
    avatar is a portrait, not a project logo. The page draws initials instead.
    A file already in assets/systems/ is never replaced, so a hand-picked logo
    saved under the same name wins.
    """
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    notes = []
    owners = sorted({owner for entry in catalog if "logo" not in entry and (owner := repo_owner(entry.get("repo")))})
    for host, owner in owners:
        stem = f"{host}-{owner.lower()}"
        if any(LOGO_DIR.glob(f"{stem}.*")):
            continue
        try:
            if host == "github":
                info = json.loads(http_get(f"https://api.github.com/users/{owner}", token))
                if info.get("type") != "Organization":
                    notes.append(f"{owner}: personal account, no logo")
                    continue
                avatar = f'{info["avatar_url"]}&s=128'
            else:
                info = json.loads(http_get(f"https://gitlab.com/api/v4/groups/{owner}"))
                avatar = info.get("avatar_url")
                if not avatar:
                    notes.append(f"{owner}: no GitLab avatar")
                    continue
            image = http_get(avatar)
        except (urllib.error.URLError, KeyError, ValueError) as error:
            notes.append(f"{owner}: logo lookup failed ({error})")
            continue
        suffix = ".jpg" if image[:3] == b"\xff\xd8\xff" else ".gif" if image[:3] == b"GIF" else ".png"
        (LOGO_DIR / f"{stem}{suffix}").write_bytes(image)
        notes.append(f"{owner}: saved {stem}{suffix}")
    return notes


# --------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--xlsx", type=Path, help="read this .xlsx export instead of downloading the sheet")
    parser.add_argument("--logos", action="store_true", help="download missing organization logos")
    parser.add_argument("--force", action="store_true", help="accept a snapshot that lost many findings")
    args = parser.parse_args()

    catalog = json.loads(SYSTEMS_PATH.read_text(encoding="utf-8"))
    report: list[str] = []
    if args.logos:
        report += fetch_logos(catalog)

    source = args.xlsx
    if source is None:
        source = ROOT / ".sheet-export.xlsx"
        source.write_bytes(http_get(EXPORT_URL))
    try:
        data, uncatalogued = build(read_workbook(source), catalog)
    except zipfile.BadZipFile as error:
        raise SyncError(f"the sheet export is not a workbook; is the sheet still public? ({error})")
    finally:
        if args.xlsx is None:
            source.unlink(missing_ok=True)

    previous = json.loads(DATA_PATH.read_text(encoding="utf-8")) if DATA_PATH.exists() else None
    count = len(data["findings"])
    if previous and not args.force:
        before = len(previous.get("findings", []))
        if count < before * (1 - MAX_SHRINK):
            raise SyncError(f"the sheet went from {before} to {count} findings; rerun with --force if that is intended")

    comparable = lambda snapshot: {key: snapshot.get(key) for key in ("sheet", "systems", "findings")}
    changed = previous is None or comparable(previous) != data
    if changed:
        DATA_PATH.write_text(dump(data, dt.date.today().isoformat()), encoding="utf-8")

    report.insert(0, f'{count} findings in {len(data["systems"])} systems; data.json {"updated" if changed else "unchanged"}')
    for name in uncatalogued:
        report.append(f'"{name}" is not in bugs/systems.json: shown under type "Other" without a logo')
    print("\n".join(report))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write("### Bug list sync\n\n" + "\n".join(f"- {line}" for line in report) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SyncError as error:
        print(f"sync failed: {error}", file=sys.stderr)
        sys.exit(1)
