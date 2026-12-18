"""Every raster under docs/images is accounted for in the image inventory.

The inventory lives in docs/images/INVENTORY.md; the masking policy is
docs/guides/screenshot-privacy.md. A retained capture has
a table row ``| `images/<path>` | retained | <record> |``; a withdrawn capture is
a bullet ``- `images/<path>` — <reason>`` and must not exist in the checkout,
except as an empty placeholder file left where the withdrawing tool could
overwrite but not delete it. No current document may reference a withdrawn
path. A raster that is on disk, or linked from a current guide, without a
retained row fails here, so a new image cannot land without a privacy record.
PNG and JPEG files must also be free of EXIF, XMP and author, artist, creator
or copyright text metadata.
"""

from __future__ import annotations

import re
import struct
from pathlib import Path

import pytest
from PIL import Image, ImageFilter


ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
IMAGES = DOCS / "images"
PRIVACY = DOCS / "guides" / "screenshot-privacy.md"
INVENTORY = IMAGES / "INVENTORY.md"
RASTER_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
RETAINED_ROW_RE = re.compile(r"^\| `(images/[^`]+)` \| retained \|", re.MULTILINE)
WITHDRAWN_ROW_RE = re.compile(r"^- `(images/[^`]+)`", re.MULTILINE)
LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_TEXT_CHUNKS = {b"tEXt", b"iTXt", b"zTXt"}
PERSONAL_KEYWORDS = {"author", "artist", "creator", "copyright", "xml:com.adobe.xmp"}


def rasters_on_disk() -> list[str]:
    return sorted(
        path.relative_to(DOCS).as_posix()
        for path in IMAGES.rglob("*")
        if path.is_file() and path.suffix.lower() in RASTER_SUFFIXES and path.stat().st_size > 0
    )


def retained_inventory() -> set[str]:
    return set(RETAINED_ROW_RE.findall(INVENTORY.read_text(encoding="utf-8")))


def withdrawn_inventory() -> set[str]:
    return set(WITHDRAWN_ROW_RE.findall(INVENTORY.read_text(encoding="utf-8")))


def current_documents() -> list[Path]:
    documents = [ROOT / "README.md", ROOT / "DOCKERHUB_README.md"]
    documents.extend(
        path for path in sorted(DOCS.rglob("*.md"))
        if "releases" not in path.relative_to(ROOT).parts
    )
    return [path for path in documents if path.is_file()]


def linked_rasters() -> dict[str, list[str]]:
    links: dict[str, list[str]] = {}
    images_root = IMAGES.resolve()
    for document in current_documents():
        text = document.read_text(encoding="utf-8")
        for raw in LINK_RE.findall(text):
            target = raw.split("#", 1)[0].strip()
            if not target or "://" in target or target.startswith("mailto:"):
                continue
            resolved = (document.parent / target).resolve()
            if resolved.suffix.lower() not in RASTER_SUFFIXES:
                continue
            try:
                relative = resolved.relative_to(images_root)
            except ValueError:
                continue
            key = f"images/{relative.as_posix()}"
            links.setdefault(key, []).append(document.relative_to(ROOT).as_posix())
    return links


def png_metadata_chunks(data: bytes) -> list[tuple[str, str]]:
    """Return (chunk type, keyword) pairs for the textual and EXIF chunks of a PNG."""
    found: list[tuple[str, str]] = []
    offset = len(PNG_SIGNATURE)
    while offset + 8 <= len(data):
        length, chunk_type = struct.unpack(">I4s", data[offset:offset + 8])
        body = data[offset + 8:offset + 8 + length]
        if chunk_type in PNG_TEXT_CHUNKS:
            keyword = body.split(b"\x00", 1)[0].decode("latin-1", "replace")
            found.append((chunk_type.decode("ascii"), keyword))
        elif chunk_type == b"eXIf":
            found.append(("eXIf", ""))
        if chunk_type == b"IEND":
            break
        offset += 12 + length
    return found


def jpeg_has_exif(data: bytes) -> bool:
    """Return True when a JPEG carries an Exif APP1 segment before the scan data."""
    offset = 2
    while offset + 4 <= len(data) and data[offset] == 0xFF:
        marker = data[offset + 1]
        if marker == 0xFF:
            offset += 1
            continue
        if marker == 0xDA:
            break
        length = struct.unpack(">H", data[offset + 2:offset + 4])[0]
        if marker == 0xE1 and data[offset + 4:offset + 10] == b"Exif\x00\x00":
            return True
        offset += 2 + length
    return False


def test_inventory_document_exists_with_entries():
    assert PRIVACY.is_file() and INVENTORY.is_file()
    assert retained_inventory(), "the retained inventory must list the packaged rasters"
    assert withdrawn_inventory(), "the withdrawn capture record must not be empty"


def test_every_raster_on_disk_has_a_retained_row():
    retained = retained_inventory()
    missing = [relative for relative in rasters_on_disk() if relative not in retained]
    assert not missing, f"rasters without a screenshot-privacy inventory row: {missing}"


def test_retained_rows_point_at_existing_files():
    stale = sorted(relative for relative in retained_inventory() if not (DOCS / relative).is_file())
    assert not stale, f"retained inventory rows without a file: {stale}"


def test_withdrawn_captures_are_absent_and_not_retained():
    withdrawn = withdrawn_inventory()
    present = sorted(
        relative for relative in withdrawn
        if (DOCS / relative).exists() and (DOCS / relative).stat().st_size > 0
    )
    assert not present, f"withdrawn captures still in the checkout: {present}"
    overlap = sorted(withdrawn & retained_inventory())
    assert not overlap, f"captures listed as both retained and withdrawn: {overlap}"


def test_withdrawn_captures_are_not_referenced_by_current_documents():
    withdrawn = withdrawn_inventory()
    references = []
    for document in current_documents():
        if document == INVENTORY:
            continue
        text = document.read_text(encoding="utf-8")
        for relative in sorted(withdrawn):
            if relative in text:
                references.append(f"{document.relative_to(ROOT).as_posix()} -> {relative}")
    assert not references, "\n".join(references)


def test_linked_rasters_exist_and_are_retained():
    retained = retained_inventory()
    problems = []
    for relative, documents in sorted(linked_rasters().items()):
        if not (DOCS / relative).is_file():
            problems.append(f"{relative} is missing; linked from {', '.join(documents)}")
        elif relative not in retained:
            problems.append(f"{relative} has no retained row; linked from {', '.join(documents)}")
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize("relative", rasters_on_disk())
def test_captures_carry_no_exif_or_personal_text_metadata(relative):
    data = (DOCS / relative).read_bytes()
    if data.startswith(PNG_SIGNATURE):
        chunks = png_metadata_chunks(data)
        assert not [chunk for chunk in chunks if chunk[0] == "eXIf"], f"{relative} carries an eXIf chunk"
        personal = [chunk for chunk in chunks if chunk[1].lower() in PERSONAL_KEYWORDS]
        assert not personal, f"{relative} carries personal text metadata: {personal}"
    elif data[:2] == b"\xff\xd8":
        assert not jpeg_has_exif(data), f"{relative} carries an Exif segment"


# Deployment host names (the Development and Stage sites) must not reach the
# published captures. Pixels cannot be read here, so the text that travels
# with the images is checked (the capture index, the JSON and HTML readback
# records and the inventory itself), and the inventory's own checklist must
# tell the person adding a capture to look for them. A host under a
# development or private-network suffix, or a URL whose host names a
# development or stage site (other than a reserved example name), counts.
DEPLOYMENT_HOST_RE = re.compile(
    r"\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:dev|internal|lan|local)\b"
    r"|https?://(?![a-z0-9.-]*\bexample\b)[a-z0-9.-]*(?:dev|stg|stage)[a-z0-9.-]*",
    re.IGNORECASE,
)
TEXT_SUFFIXES = {".md", ".json", ".html", ".txt", ".csv"}


def test_image_text_and_inventory_name_no_deployment_host():
    found = [
        path.relative_to(ROOT).as_posix()
        for path in [PRIVACY, *IMAGES.rglob("*")]
        if path.is_file()
        and path.suffix.lower() in TEXT_SUFFIXES
        and DEPLOYMENT_HOST_RE.search(path.read_text(encoding="utf-8", errors="replace"))
    ]
    assert found == []


def test_inventory_checklist_asks_for_deployment_hosts_and_urls():
    steps = INVENTORY.read_text(encoding="utf-8").split("## Adding or replacing an image", 1)[1]
    assert "host name of the Development or Stage deployment" in " ".join(steps.split())


# A mask is a solid black box (docs/guides/screenshot-privacy.md). The Notes
# column says whether a capture has one; check that against the pixels: an
# opaque, pure black area of at least 7 x 7 px.
ROW_NOTES_RE = re.compile(r"^\| `(images/[^`]+)` \| retained \| ([^|]+) \|", re.MULTILINE)


def has_mask(path: Path) -> bool:
    with Image.open(path) as image:
        rgba = image.convert("RGBA")
    red, green, blue, alpha = rgba.split()
    black = Image.eval(Image.merge("RGB", (red, green, blue)).convert("L"), lambda value: 255 if value == 0 else 0)
    opaque = Image.eval(alpha, lambda value: 255 if value == 255 else 0)
    solid = Image.composite(black, Image.new("L", rgba.size, 0), opaque).filter(ImageFilter.MinFilter(7))
    return solid.getbbox() is not None


@pytest.mark.parametrize("relative, notes", ROW_NOTES_RE.findall(INVENTORY.read_text(encoding="utf-8")))
def test_inventory_mask_notes_match_the_pixels(relative, notes):
    claims_mask = "no mask" not in notes
    assert has_mask(DOCS / relative) == claims_mask, f"{relative}: notes say '{notes.strip()}'"
