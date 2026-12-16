"""The desktop client's own risk words are generated from decide/local.py."""

import subprocess
import sys
from pathlib import Path


def test_riskwords_rs_is_up_to_date():
    script = Path(__file__).resolve().parent.parent / "scripts" / "gen_risk_words.py"
    r = subprocess.run([sys.executable, str(script), "--check"])
    assert r.returncode == 0, "run: python scripts/gen_risk_words.py"
