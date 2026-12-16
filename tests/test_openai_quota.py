import io
from pathlib import Path
import sys
import time
import unittest
import urllib.error
from unittest.mock import Mock, MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'gui-manager'))
import openai_manager


class OpenAiQuotaTests(unittest.TestCase):
    def test_missing_windows_are_unknown_and_exhausted_window_is_zero(self):
        result = openai_manager._parse_usage_payload({'rate_limit': {}}, {})
        self.assertEqual(result['primary'], {})
        self.assertEqual(result['secondary'], {})
        result = openai_manager._parse_usage_payload({'rate_limit': {
            'primary_window': {'used_percent': 100, 'limit_window_seconds': 18000},
            'secondary_window': {'used_percent': 20, 'limit_window_seconds': 604800},
        }}, {})
        self.assertEqual(result['window_5h']['remaining_percent'], 0)
        self.assertEqual(result['window_weekly']['remaining_percent'], 80)

    @patch('openai_manager._get_http_opener')
    @patch('openai_manager.refresh_openai_token')
    def test_repeated_unauthorized_response_retries_only_once(self, refresh, opener):
        account = {'access': 'test', 'expires': int(time.time() * 1000) + 3600000}
        refresh.return_value = (True, account)
        opener.return_value.open.side_effect = urllib.error.HTTPError('https://example.test', 401, 'Unauthorized', {}, io.BytesIO())
        result = openai_manager.fetch_openai_usage(account)
        self.assertEqual(opener.return_value.open.call_count, 2)
        refresh.assert_called_once()
        self.assertEqual(result, {'status': 'error', 'primary': {}, 'secondary': {}})

    @patch('openai_manager._get_http_opener')
    def test_failed_refresh_labels_cached_quota_as_stale(self, opener):
        opener.return_value.open.side_effect = TimeoutError()
        account = {'expires': int(time.time() * 1000) + 3600000,
                   'quota': {'status': 'ok', 'primary': {'remaining_percent': 0}, 'last_checked': 123}}
        result = openai_manager.fetch_openai_usage(account)
        self.assertEqual(result['status'], 'stale')
        self.assertEqual(result['primary']['remaining_percent'], 0)
        self.assertEqual(result['last_checked'], 123)

    def test_auto_rotate_skips_disabled_and_non_candidate_accounts(self):
        active = {
            'id': 'acc_1',
            'accountId': 'acc_1',
            'email': 'a1@test.com',
            'is_active': True,
            'enabled': True,
            'candidate': True,
            'quota': {'limit_reached': True, 'primary': {'remaining_percent': 0}, 'secondary': {'remaining_percent': 0}},
        }
        # Disabled account should be skipped
        disabled_acc = {
            'id': 'acc_2',
            'accountId': 'acc_2',
            'email': 'a2@test.com',
            'is_active': False,
            'enabled': False,
            'candidate': True,
            'quota': {'limit_reached': False, 'primary': {'remaining_percent': 100}, 'secondary': {'remaining_percent': 100}},
        }
        # Non-candidate (standalone) account should be skipped
        standalone_acc = {
            'id': 'acc_3',
            'accountId': 'acc_3',
            'email': 'a3@test.com',
            'is_active': False,
            'enabled': True,
            'candidate': False,
            'quota': {'limit_reached': False, 'primary': {'remaining_percent': 100}, 'secondary': {'remaining_percent': 100}},
        }
        # Eligible candidate
        eligible_acc = {
            'id': 'acc_4',
            'accountId': 'acc_4',
            'email': 'a4@test.com',
            'is_active': False,
            'enabled': True,
            'candidate': True,
            'quota': {'limit_reached': False, 'primary': {'remaining_percent': 100}, 'secondary': {'remaining_percent': 100}},
        }

        accounts = [active, disabled_acc, standalone_acc, eligible_acc]
        for item in accounts:
            item['quota']['status'] = 'ok'
        with patch('openai_manager.set_active_openai_account', return_value=True):
            rotated, msg = openai_manager.check_and_auto_rotate_openai(accounts)
            self.assertTrue(rotated)
            self.assertTrue(eligible_acc['is_active'])
            self.assertFalse(standalone_acc['is_active'])
            self.assertFalse(disabled_acc['is_active'])

    def test_auto_rotate_honors_allowed_false_with_remaining_percent(self):
        active = {
            'id': 'acc_1', 'accountId': 'acc_1', 'is_active': True,
            'quota': {'allowed': False, 'limit_reached': False,
                      'primary': {'remaining_percent': 5, 'used_percent': 95},
                      'secondary': {'remaining_percent': 50, 'used_percent': 50}},
        }
        candidate = {
            'id': 'acc_2', 'accountId': 'acc_2', 'is_active': False,
            'enabled': True, 'candidate': True,
            'quota': {'allowed': True, 'limit_reached': False,
                      'primary': {'remaining_percent': 100, 'used_percent': 0},
                      'secondary': {'remaining_percent': 100, 'used_percent': 0}},
        }
        for item in (active, candidate):
            item['quota']['status'] = 'ok'
        with patch('openai_manager.set_active_openai_account', return_value=True):
            rotated, _message = openai_manager.check_and_auto_rotate_openai([active, candidate])
        self.assertTrue(rotated)
        self.assertTrue(candidate['is_active'])

    def test_auto_rotate_skips_candidate_marked_as_limited(self):
        active = {
            'id': 'acc_1', 'accountId': 'acc_1', 'is_active': True,
            'quota': {'limit_reached': True,
                      'primary': {'remaining_percent': 0, 'used_percent': 100},
                      'secondary': {'remaining_percent': 50, 'used_percent': 50}},
        }
        limited = {
            'id': 'acc_2', 'accountId': 'acc_2', 'is_active': False,
            'enabled': True, 'candidate': True,
            'quota': {'limit_reached': True, 'allowed': True,
                      'primary': {'remaining_percent': 80, 'used_percent': 20},
                      'secondary': {'remaining_percent': 80, 'used_percent': 20}},
        }
        eligible = {
            'id': 'acc_3', 'accountId': 'acc_3', 'is_active': False,
            'enabled': True, 'candidate': True,
            'quota': {'limit_reached': False, 'allowed': True,
                      'primary': {'remaining_percent': 100, 'used_percent': 0},
                      'secondary': {'remaining_percent': 100, 'used_percent': 0}},
        }
        for item in (active, limited, eligible):
            item['quota']['status'] = 'ok'
        with patch('openai_manager.set_active_openai_account', return_value=True) as activate:
            rotated, _message = openai_manager.check_and_auto_rotate_openai([active, limited, eligible])
        self.assertTrue(rotated)
        activate.assert_called_once_with('acc_3')
        self.assertTrue(eligible['is_active'])

    def test_rotation_needs_fresh_quota_on_both_accounts(self):
        active = {'id': 'first', 'is_active': True, 'quota': {'status': 'stale', 'limit_reached': True}}
        candidate = {'id': 'second', 'quota': {'status': 'error'}}
        with patch('openai_manager.set_active_openai_account') as activate:
            self.assertFalse(openai_manager.check_and_auto_rotate_openai([active, candidate])[0])
            active['quota']['status'] = 'ok'
            self.assertFalse(openai_manager.check_and_auto_rotate_openai([active, candidate])[0])
            activate.assert_not_called()

    def test_refresh_all_saves_quotas_before_rotation_and_returns_notice(self):
        accounts = [{'id': 'acc_1', 'accountId': 'acc_1', 'is_active': True}]
        calls = []

        def save(rows):
            calls.append(('save', rows))
            return True

        def rotate(rows):
            calls.append(('rotate', rows))
            return True, 'switched'

        with patch('openai_manager.load_openai_accounts', return_value=accounts), \
             patch('openai_manager.fetch_openai_usage', return_value={'status': 'ok'}), \
             patch('openai_manager.save_openai_accounts', side_effect=save), \
             patch('openai_manager.check_and_auto_rotate_openai', side_effect=rotate):
            loaded, message = openai_manager.refresh_all_openai_accounts()
        self.assertEqual(message, 'switched')
        self.assertEqual([name for name, _rows in calls], ['save', 'rotate'])

    @patch('openai_manager._get_http_opener')
    def test_openai_model_generation_success(self, mock_opener):
        import health_checker

        sse_stream = (
            b'event: response.output_text.delta\r\n'
            b'data: {"type":"response.output_text.delta","delta":"Hello from ChatGPT"}\r\n\r\n'
            b'event: response.completed\r\n'
            b'data: {"type":"response.completed"}\r\n\r\n'
        )
        fake_resp = MagicMock()
        fake_resp.readline.side_effect = sse_stream.splitlines(keepends=True) + [b'']
        fake_resp.__enter__.return_value = fake_resp
        mock_opener.return_value.open.return_value = fake_resp

        account = {'access': 'test-token', 'accountId': 'acc-123', 'email': 'test@test.com', 'expires': int(time.time() * 1000) + 3600000}
        res = health_checker.test_openai_model_generation(account, model='gpt-5.6-sol', timeout=5)
        self.assertTrue(res['ok'])
        self.assertEqual(res['status'], 'active')
        self.assertIn('Hello from ChatGPT', res['response_text'])
        self.assertIn('gpt-5.6-sol', res['message'])

    @patch('openai_manager._get_http_opener')
    def test_overload_after_queue_is_not_an_account_failure(self, opener):
        import health_checker
        stream = (b': keep-alive\n\n' * 260 + b'data: {"type":"keepalive"}\n\n'
                  b'data: {"type":"error","error":{"code":"server_is_overloaded"}}\n\n')
        opener.return_value.open.return_value = io.BytesIO(stream)
        account = {'access': 'test', 'accountId': 'acc', 'expires': int(time.time() * 1000) + 3600000}
        result = health_checker.test_openai_model_generation(account)
        self.assertEqual(result['status'], 'overloaded')

    def test_quota_refresh_preserves_auth_and_concurrent_locks(self):
        for error, deadline in [('401 expired', 1), ('403 forbidden', 1), ('429', 2)]:
            target = {'id': 'a', 'last_error': error, 'rateLimitedUntil': deadline}
            before = dict(target, rateLimitedUntil=1)
            with patch('openai_manager.load_openai_accounts', side_effect=[[before], [target]]), \
                 patch('openai_manager.fetch_openai_usage', return_value={'status': 'ok', 'allowed': True}), \
                 patch('openai_manager.save_openai_accounts', return_value=True), \
                 patch('openai_manager.check_and_auto_rotate_openai', return_value=(False, '')):
                loaded, _ = openai_manager.refresh_all_openai_accounts()
            self.assertEqual(loaded[0]['last_error'], error)
            self.assertEqual(loaded[0]['rateLimitedUntil'], deadline)

    @patch('openai_manager._get_http_opener')
    def test_queued_codex_overload_is_not_a_quota_or_empty_success(self, opener):
        import health_checker
        response = opener.return_value.open.return_value.__enter__.return_value
        response.readline.side_effect = [b': keepalive', b'data: {"type":"response.metadata"}',
            b'data: {"type":"error","error":{"code":"server_is_overloaded"}}', b'']
        result = health_checker.test_openai_model_generation({'access': 'fixture', 'expires': 9999999999999})
        self.assertFalse(result['ok'])
        self.assertEqual(result['status'], 'overloaded')
        self.assertEqual(health_checker._openai_generation_error_status('You exceeded your current quota'), 'rate_limited')

    def test_refresh_all_clears_stale_locks_when_usage_recovers(self):
        accounts = [{
            'id': 'acc_1',
            'accountId': 'acc_1',
            'is_active': True,
            'rateLimitedUntil': '2026-12-07T00:00:00Z',
            'locked_until': 9999999999,
            'last_error': '429 rate limited',
        }]
        fresh_quota = {
            'status': 'ok',
            'allowed': True,
            'limit_reached': False,
            'primary': {'remaining_percent': 80, 'used_percent': 20},
            'secondary': {'remaining_percent': 90, 'used_percent': 10},
        }
        with patch('openai_manager.load_openai_accounts', return_value=accounts), \
             patch('openai_manager.fetch_openai_usage', return_value=fresh_quota), \
             patch('openai_manager.save_openai_accounts', return_value=True), \
             patch('openai_manager.check_and_auto_rotate_openai', return_value=(False, '')):
            loaded, _ = openai_manager.refresh_all_openai_accounts()
        self.assertNotIn('rateLimitedUntil', loaded[0])
        self.assertNotIn('locked_until', loaded[0])
        self.assertNotIn('last_error', loaded[0])

    def test_is_openai_quota_error_and_codex_tool_schema_sanitizer(self):
        self.assertTrue(openai_manager.is_openai_quota_error(429, ''))
        self.assertTrue(openai_manager.is_openai_quota_error(503, 'You exceeded your current quota'))
        self.assertTrue(openai_manager.is_openai_quota_error(413, '{"code":"rate_limit_exceeded"}'))
        self.assertFalse(openai_manager.is_openai_quota_error(500, 'Internal server error'))

        payload = {
            'tools': [{
                'type': 'function',
                'name': 'artifact',
                'parameters': {
                    'type': 'object',
                    'required': ['tags', 'uniqueItems'],
                    'properties': {
                        'tags': {'type': 'array', 'items': {'type': 'string'}, 'uniqueItems': True},
                        'name': {'type': 'string', 'pattern': r'^[^\p{Cc}]+$'},
                        'ok_pattern': {'type': 'string', 'pattern': '^[a-z]+$'},
                        'uniqueItems': {'type': 'boolean', 'default': {'uniqueItems': True}},
                    },
                    '$defs': {
                        'UniqueList': {'type': 'array', 'items': {'type': 'string'}, 'uniqueItems': False},
                    },
                },
            }],
        }
        cleaned = openai_manager.sanitize_codex_tools_payload(payload)
        params = cleaned['tools'][0]['parameters']
        self.assertEqual(params['required'], ['tags', 'uniqueItems'])
        self.assertNotIn('uniqueItems', params['properties']['tags'])
        self.assertNotIn('pattern', params['properties']['name'])
        self.assertEqual(params['properties']['ok_pattern']['pattern'], '^[a-z]+$')
        self.assertEqual(params['properties']['uniqueItems']['default'], {'uniqueItems': True})
        self.assertNotIn('uniqueItems', params['$defs']['UniqueList'])
        # Unchanged payload keeps identity (copy-on-write)
        unchanged = {'tools': [{'type': 'function', 'name': 'ok', 'parameters': {'type': 'object', 'properties': {'a': {'type': 'string'}}}}]}
        self.assertIs(openai_manager.sanitize_codex_tools_payload(unchanged), unchanged)


if __name__ == '__main__':
    unittest.main()
