import importlib.util
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

spec = importlib.util.spec_from_file_location('download_hook', Path(__file__).with_name('scan-after-download.py'))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)


def response(**changes):
    return io.BytesIO(json.dumps({'success': True, 'errors': [], 'lessonsCreated': 2, **changes}).encode())


class DownloadHookTests(unittest.TestCase):
    @patch.object(hook.time, 'sleep')
    @patch.object(hook.urllib.request, 'urlopen')
    def test_retries_temporary_failure_and_posts_quick_scan(self, urlopen, sleep):
        urlopen.side_effect = [HTTPError('http://localhost/api/scan', 503, 'unavailable', {}, None), response()]
        self.assertEqual(hook.scan('http://localhost:6969/'), 0)
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, 'http://localhost:6969/api/scan')
        self.assertEqual(request.method, 'POST')
        self.assertEqual(json.loads(request.data), {'fullScan': False})
        sleep.assert_called_once_with(10)

    @patch.object(hook.urllib.request, 'urlopen', return_value=response(errors=['Course root unavailable']))
    def test_scan_errors_are_failures(self, urlopen):
        self.assertEqual(hook.scan('http://localhost'), 1)

    @patch.object(hook.time, 'sleep')
    @patch.object(hook.urllib.request, 'urlopen', side_effect=URLError('connection refused'))
    def test_unavailable_platform_fails_after_three_attempts(self, urlopen, sleep):
        self.assertEqual(hook.scan('http://localhost'), 1)
        self.assertEqual(urlopen.call_count, 3)

    @patch.object(hook.urllib.request, 'urlopen', side_effect=HTTPError('http://localhost', 404, 'not found', {}, None))
    def test_permanent_errors_do_not_retry(self, urlopen):
        self.assertEqual(hook.scan('http://localhost'), 1)
        self.assertEqual(urlopen.call_count, 1)

    @patch('sys.argv', ['scan-after-download.py'])
    @patch.object(hook, 'scan', return_value=0)
    def test_normal_partial_exit_scans_but_cancellation_skips(self, scan):
        with patch.dict(os.environ, {'SERVICE_RESULT': 'exit-code', 'EXIT_CODE': 'exited', 'EXIT_STATUS': '1'}):
            self.assertEqual(hook.main(), 0)
        scan.assert_called_once()
        scan.reset_mock()
        for code, status in [('killed', 'TERM'), ('exited', '130'), ('exited', '203')]:
            with patch.dict(os.environ, {'EXIT_CODE': code, 'EXIT_STATUS': status}):
                self.assertEqual(hook.main(), 0)
        with patch.dict(os.environ, {'SERVICE_RESULT': 'timeout', 'EXIT_CODE': 'exited', 'EXIT_STATUS': '1'}):
            self.assertEqual(hook.main(), 0)
        scan.assert_not_called()


if __name__ == '__main__':
    unittest.main()
