from pathlib import Path
import runpy
import subprocess
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
HOOK = runpy.run_path(str(ROOT / "scripts/claude-osc7577"), run_name="claude_osc7577")


class ClaudeResumeReportTests(unittest.TestCase):
    def owner(self, rows):
        def ps(args, **_):
            return subprocess.CompletedProcess(args, 0, stdout=rows.get(args[-1], ""))
        with mock.patch("subprocess.run", ps):
            return HOOK["claude_process"](30)

    def test_signs_the_report_the_way_the_protocol_does(self):
        self.assertEqual(
            HOOK["report"](74877, "s1", "/tmp", "dummy-token-replace-me", 1795543200),
            "\033]7577;pid=74877:time=1795543200:argv=Y2xhdWRl,LS1yZXN1bWU=,czE=:cwd=L3RtcA=="
            ":mac=ca763bbc92948930f18e9faf27ae2eb78ce38837113440c6472e37e029a7d632\033\\",
        )

    def test_finds_claude_above_the_hook_shell(self):
        self.assertEqual(self.owner({"30": "20 ? sh -c hook", "20": "10 pts/3 claude --resume x"}), (20, "/dev/pts/3"))

    def test_reports_nothing_without_a_terminal_or_claude(self):
        self.assertIsNone(self.owner({"30": "20 ? /usr/bin/claude -p hi"}))
        self.assertIsNone(self.owner({"30": "1 pts/3 zsh"}))


if __name__ == "__main__":
    unittest.main()
