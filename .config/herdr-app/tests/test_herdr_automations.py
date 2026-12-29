from datetime import datetime
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
AUTO = runpy.run_path(str(ROOT / 'scripts/herdr-automations'))['main'].__globals__


class Schedule(unittest.TestCase):
    def test_reads_steps_ranges_lists_and_day_names(self):
        self.assertEqual(AUTO['field']('*/15', 0, 59), {0, 15, 30, 45})
        self.assertEqual(AUTO['field']('1-5', 0, 6), {1, 2, 3, 4, 5})
        self.assertEqual(AUTO['field']('mon-fri', 0, 6), {1, 2, 3, 4, 5})
        self.assertEqual(AUTO['field']('0,7', 0, 6), {0})
        with self.assertRaises(ValueError):
            AUTO['parse']('61 * * * *')
        with self.assertRaises(ValueError):
            AUTO['parse']('* * *')

    def test_matches_weekdays_at_a_time(self):
        monday = datetime(2026, 12, 28, 8, 30)
        self.assertTrue(AUTO['matches']('30 8 * * 1-5', monday))
        self.assertFalse(AUTO['matches']('30 8 * * 1-5', datetime(2026, 12, 27, 8, 30)))
        self.assertFalse(AUTO['matches']('30 8 * * 1-5', monday.replace(minute=31)))

    def test_either_day_field_matches_when_both_are_set(self):
        # The 1st of the month or any Friday.
        self.assertTrue(AUTO['matches']('0 9 1 * 5', datetime(2027, 1, 1, 9, 0)))
        self.assertTrue(AUTO['matches']('0 9 1 * 5', datetime(2027, 1, 8, 9, 0)))
        self.assertFalse(AUTO['matches']('0 9 1 * 5', datetime(2027, 1, 7, 9, 0)))

    def test_finds_the_next_run(self):
        after = datetime(2026, 12, 31, 17, 0)
        self.assertEqual(AUTO['next_run']('30 8 * * 1-5', after), datetime(2027, 1, 1, 8, 30))
        self.assertEqual(AUTO['next_run']('0 9 * * mon', after), datetime(2027, 1, 4, 9, 0))
        self.assertEqual(AUTO['next_run']('*/15 * * * *', datetime(2026, 12, 29, 23, 50)), datetime(2026, 12, 30, 0, 0))

    def test_finds_a_leap_day_years_away_at_once(self):
        self.assertEqual(AUTO['next_run']('0 9 29 2 *', datetime(2026, 3, 1)), datetime(2028, 2, 29, 9, 0))


class Runs(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        state = self.dir.name
        self.patch = mock.patch.dict(AUTO, {
            'STATE': state,
            'CONFIG': os.path.join(state, 'automations.json'),
            'RUNS': os.path.join(state, 'runs.jsonl'),
            'DIRS': os.path.join(state, 'project-dirs.json'),
            'WORKTREES': os.path.join(state, 'wt'),
        })
        self.patch.start()
        self.repo = os.path.join(state, 'repo')
        os.makedirs(self.repo)
        Path(AUTO['DIRS']).write_text(json.dumps({'github.com/o/r': self.repo}))
        Path(AUTO['CONFIG']).write_text(json.dumps({'automations': [
            {'id': 'a1', 'project': 'github.com/o/r', 'schedule': '30 8 * * *', 'prompt': 'Run the tests', 'name': 'Nightly tests'},
            {'id': 'a2', 'project': 'github.com/o/r', 'schedule': '30 8 * * *', 'prompt': 'x', 'paused': True},
        ]}))
        self.calls = []

        # Live terminals and their labels, as hc get has them.
        self.terminals = {'t1': {'project': 'github.com/o/r', 'herdr.space': 'sp42'}, 'm/t2': {'project': 'github.com/o/r', 'herdr.space': 'sp7'}}

        def sh(*args, cwd=None, check=True):
            self.calls.append(args)
            if args[:2] == ('hc', 'ls'):
                wanted = [a.split('=', 1) for a in args[4::2]]
                return json.dumps({'terminals': [{'address': a} for a, labels in self.terminals.items() if all(labels.get(k) == v for k, v in wanted)]})
            if args[:2] == ('hc', 'get'):
                return json.dumps({'address': args[2], 'labels': self.terminals[args[2]]})
            if args[:2] == ('hc', 'run'):
                return json.dumps({'address': 't9'})
            return ''
        self.sh = mock.patch.dict(AUTO, {'sh': sh})
        self.sh.start()

    def tearDown(self):
        self.sh.stop()
        self.patch.stop()
        self.dir.cleanup()

    def test_starts_a_due_automation_once_in_a_worktree_in_the_projects_space(self):
        now = datetime(2026, 12, 29, 8, 30)
        started = AUTO['tick'](now)
        self.assertEqual([s['result'] for s in started], ['started'])
        worktree = [c for c in self.calls if 'worktree' in c][0]
        self.assertIn('origin/HEAD', worktree)
        self.assertIn('auto/nightly-tests-20261229-0830', worktree)
        run = [c for c in self.calls if c[:2] == ('hc', 'run')][0]
        self.assertIn('herdr.space=sp42', run)
        self.assertIn('project=github.com/o/r', run)
        self.assertIn('automation=a1:20261229-0830', run)
        send = [c for c in self.calls if c[:2] == ('hc', 'send')][0]
        self.assertEqual(send[2], 't9')
        self.assertTrue(send[3].startswith("claude 'Run the tests"))
        self.assertIn('automation.result=nothing', send[3])
        # The same minute again starts nothing.
        self.assertEqual(AUTO['tick'](now), [])

    def test_opens_in_any_space_when_the_project_has_no_terminal_here(self):
        self.terminals = {'t3': {'herdr.space': 'sp9'}}
        AUTO['tick'](datetime(2026, 12, 29, 8, 30))
        run = [c for c in self.calls if c[:2] == ('hc', 'run')][0]
        self.assertIn('herdr.space=sp9', run)

    def test_skips_everything_while_paused(self):
        config = json.loads(Path(AUTO['CONFIG']).read_text())
        Path(AUTO['CONFIG']).write_text(json.dumps({**config, 'paused': True}))
        self.assertEqual(AUTO['tick'](datetime(2026, 12, 29, 8, 30)), [])

    def test_records_an_error_for_a_project_without_a_folder_here(self):
        Path(AUTO['DIRS']).write_text('{}')
        started = AUTO['tick'](datetime(2026, 12, 29, 8, 30))
        self.assertEqual(started[0]['result'], 'error')
        self.assertEqual(AUTO['listing'](datetime(2026, 12, 29, 9, 0))['automations'][0]['runs'][0]['result'], 'error')

    def test_lists_next_runs_and_schedule_errors(self):
        config = json.loads(Path(AUTO['CONFIG']).read_text())
        config['automations'].append({'id': 'bad', 'project': 'p', 'schedule': 'nope', 'prompt': 'x'})
        Path(AUTO['CONFIG']).write_text(json.dumps(config))
        out = AUTO['listing'](datetime(2026, 12, 29, 9, 0))
        self.assertEqual(out['automations'][0]['next'], int(datetime(2026, 12, 30, 8, 30).timestamp()))
        self.assertIsNotNone(out['automations'][2]['schedule_error'])


    def config(self):
        return json.loads(Path(AUTO['CONFIG']).read_text())

    def test_saves_a_new_automation_under_a_free_id(self):
        AUTO['change']('save', json.dumps({'project': 'github.com/o/r', 'schedule': '0 9 * * mon', 'prompt': ' Bump deps ', 'name': 'Nightly tests'}))
        added = self.config()['automations'][-1]
        self.assertEqual(added, {'project': 'github.com/o/r', 'schedule': '0 9 * * mon', 'prompt': 'Bump deps', 'name': 'Nightly tests', 'id': 'nightly-tests'})

    def test_refuses_a_missing_field_or_a_bad_schedule_with_a_message(self):
        for auto, message in (({'schedule': '* * * * *', 'prompt': 'x'}, 'Pick a project.'),
                              ({'project': 'p', 'schedule': '61 * * * *', 'prompt': 'x'}, 'out of range'),
                              ({'project': 'p', 'schedule': '0 0 31 2 *', 'prompt': 'x'}, 'never comes up')):
            with self.assertRaisesRegex(ValueError, message):
                AUTO['change']('save', json.dumps(auto))
        self.assertEqual(len(self.config()['automations']), 2)

    def test_an_edit_replaces_the_automation_and_keeps_it_paused(self):
        AUTO['change']('save', json.dumps({'id': 'a2', 'project': 'github.com/o/r', 'schedule': '0 7 * * *', 'prompt': 'y', 'name': ''}))
        self.assertEqual(self.config()['automations'][1], {'id': 'a2', 'project': 'github.com/o/r', 'schedule': '0 7 * * *', 'prompt': 'y', 'paused': True})

    def test_pauses_resumes_and_deletes(self):
        AUTO['change']('pause', 'a1')
        AUTO['change']('resume', 'a2')
        AUTO['change']('pause', 'all')
        config = self.config()
        self.assertEqual([a['paused'] for a in config['automations']], [True, False])
        self.assertTrue(config['paused'])
        AUTO['change']('delete', 'a1')
        self.assertEqual([a['id'] for a in self.config()['automations']], ['a2'])

    def test_closes_a_run_with_nothing_to_do_and_removes_its_worktree(self):
        AUTO['tick'](datetime(2026, 12, 29, 8, 30))
        log = AUTO['runs']()
        self.terminals['t9'] = {'automation': 'a1:20261229-0830', 'automation.result': 'nothing'}
        self.terminals['t8'] = {'automation': 'a1:20261228-0830'}
        done = []
        with mock.patch.object(AUTO['subprocess'], 'run', lambda args, **kw: done.append(tuple(args))):
            AUTO['tidy'](log)
        self.assertIn(('hc', 'kill', 't9'), done)
        self.assertFalse(any('t8' in c for c in done))
        self.assertTrue(any('worktree' in c and 'remove' in c for c in done))
        self.assertIn('auto/nightly-tests-20261229-0830', [c[-1] for c in done if 'branch' in c])
        self.assertEqual(AUTO['runs']()[-1]['result'], 'nothing')


if __name__ == '__main__':
    unittest.main()
