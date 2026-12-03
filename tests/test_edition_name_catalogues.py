"""The sidebar edition name stays in English in every language.

Ruben decided on 3 December 2026 that "COMMUNITY EDITION" under the sidebar
logo is the product's edition name and is not translated, as in the other 18
catalogues; the Chinese catalogue had "社区版".
"""

from __future__ import annotations

import json
from pathlib import Path

I18N = Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"


def test_every_catalogue_keeps_the_edition_name_in_english():
    catalogues = sorted(path for path in I18N.glob("*.json") if path.name != "source.json")
    assert len(catalogues) == 19
    for path in catalogues:
        catalogue = json.loads(path.read_text(encoding="utf-8"))
        assert catalogue.get("COMMUNITY EDITION") == "COMMUNITY EDITION", path.name
