#!/usr/bin/env python3
"""Import completed downloads through OfflineAcademy's existing scan endpoint."""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request


def scan(base_url, attempts=3, timeout=180):
    endpoint = base_url.rstrip('/') + '/api/scan'
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(
                endpoint, data=b'{"fullScan":false}',
                headers={'Content-Type': 'application/json'}, method='POST',
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                result = json.load(response)
            if result.get('success') is not True or result.get('errors'):
                print('OfflineAcademy scan reported errors: ' + json.dumps(result.get('errors') or result.get('error')), file=sys.stderr, flush=True)
                return 1
            print('OfflineAcademy scan complete: %s new courses, %s new lessons (%sms).' % (
                result.get('coursesCreated', 0), result.get('lessonsCreated', 0), result.get('duration', 0)), flush=True)
            return 0
        except urllib.error.HTTPError as error:
            retryable = error.code in (409, 429) or error.code >= 500
            print('OfflineAcademy scan returned HTTP %s (attempt %s/%s).' % (error.code, attempt + 1, attempts), file=sys.stderr, flush=True)
            if not retryable:
                return 1
        except (OSError, ValueError) as error:
            print('OfflineAcademy scan unavailable (attempt %s/%s): %s' % (attempt + 1, attempts, error), file=sys.stderr, flush=True)
        if attempt + 1 < attempts:
            time.sleep(10)
    return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default=os.environ.get('OFFLINEACADEMY_URL', 'http://127.0.0.1:6969'))
    args = parser.parse_args()
    # ExecStopPost also runs on cancellation, signals, or startup failure. Only
    # scan after a normal downloader exit, including partial-download failures.
    if (os.environ.get('SERVICE_RESULT', 'success') not in {'success', 'exit-code'}
            or os.environ.get('EXIT_CODE', 'exited') != 'exited'
            or os.environ.get('EXIT_STATUS', '0') not in {'0', '1', '2', '3'}):
        print('OfflineAcademy scan skipped: downloader did not finish normally.', flush=True)
        return 0
    return scan(args.url)


if __name__ == '__main__':
    sys.exit(main())
