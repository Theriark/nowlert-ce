"""The sidebar edition name stays in English in every language.

Ruben decided on 3 December 2026 (item 216) that the product's edition name
is not translated: "COMMUNITY EDITION" under the sidebar logo and "Community
Edition" in the first-run setup brand stay in English in every language, as
in the other 18 catalogues; the Chinese catalogue had "社区版" for both.
"""

from __future__ import annotations

import json
from pathlib import Path

I18N = Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"


EDITION_NAMES = ("COMMUNITY EDITION", "Community Edition")


def test_every_catalogue_keeps_the_edition_name_in_english():
    source = json.loads((I18N / "source.json").read_text(encoding="utf-8"))
    for key in EDITION_NAMES:
        assert key in source
    catalogues = sorted(path for path in I18N.glob("*.json") if path.name != "source.json")
    assert len(catalogues) == 19
    for path in catalogues:
        catalogue = json.loads(path.read_text(encoding="utf-8"))
        for key in EDITION_NAMES:
            assert catalogue.get(key) == key, f"{path.name}: {key}"
