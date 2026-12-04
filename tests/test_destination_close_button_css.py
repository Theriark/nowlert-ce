from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STYLE = ROOT / "src" / "webui" / "destination_routes.css"


def test_destination_close_button_stays_anchored_on_hover():
    stylesheet = STYLE.read_text(encoding="utf-8")

    # The heading reaches 8px into the form's padding, so the close button
    # sits in the corner without a relative offset, which overflowed the
    # heading by 8px at every width (#731 Frontend re-shoot).
    base_start = stylesheet.index(".destination-editor-heading {")
    base_end = stylesheet.index("}", base_start) + 1
    base_block = stylesheet[base_start:base_end]

    assert "margin: -8px -8px 0 0;" in base_block
    assert "right: -8px;" not in stylesheet
    # A fixed 38px, also when a long title wraps (#731 Frontend item 412).
    button_start = stylesheet.index(".destination-editor-heading > .icon-button {")
    button_block = stylesheet[button_start:stylesheet.index("}", button_start) + 1]
    assert "flex: 0 0 38px;" in button_block and "width: 38px;" in button_block
    assert "position: relative;" not in button_block
    assert "transform: translate(8px, -8px);" not in stylesheet

    hover_selector = ".destination-editor-heading > .icon-button:hover:not(:disabled) {"
    hover_start = stylesheet.index(hover_selector)
    hover_end = stylesheet.index("}", hover_start) + 1
    hover_block = stylesheet[hover_start:hover_end]

    assert "transform: none;" in hover_block
