import os

import pytest


@pytest.fixture(autouse=True)
def no_claude(monkeypatch: pytest.MonkeyPatch):
    """No test may reach the real Claude, whatever is set on this computer."""
    for name in [name for name in os.environ if name.startswith("ANTHROPIC_")]:
        monkeypatch.delenv(name)
