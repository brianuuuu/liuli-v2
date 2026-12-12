"""Synthetic regression tests: no user data or external services."""
import copy
import unittest
from datetime import date, timedelta
from compute_indicators import compute


def fixture(n=800):
    days, day = [], date(2022, 1, 3)
    while len(days) < n:
        if day.weekday() < 5:
            days.append(day.isoformat())
        day += timedelta(days=1)
    bars = [{'date': d, 'open': 10+i*.01, 'close': 10+i*.01,
             'high': 11+i*.01, 'low': 9+i*.01, 'volume': 100}
            for i, d in enumerate(days)]
    return {'price_basis': 'qfq', 'as_of_date': days[-1], 'bars': bars,
            'benchmark': [{'date': d, 'close': 1000+i} for i, d in enumerate(days)]}


class Indicators(unittest.TestCase):
    def last(self, data):
        return compute(data, 1)['snapshots'][-1]

    def test_ma_and_window_exclusion(self):
        data = fixture(40)
        data['bars'][-1].update(open=30, close=30, high=35, low=29, volume=1000)
        row = self.last(data)
        self.assertAlmostEqual(row['ma5'], (10.35+10.36+10.37+10.38+30)/5)
        self.assertAlmostEqual(row['previous10_close_high'], 10.38)
        self.assertAlmostEqual(row['previous20_high'], 11.38)
        self.assertEqual(row['volume_ratio'], 10)

    def test_atr_is_simple_mean_and_includes_gap(self):
        data = fixture(16)
        data['bars'][-1].update(open=20, high=21, low=19, close=20)
        expected = (13*2+(21-10.14))/14
        self.assertAlmostEqual(self.last(data)['atr14'], expected)

    def test_rs_same_endpoints(self):
        data = fixture(30)
        row = self.last(data)
        self.assertAlmostEqual(row['rs20'], 10.29/10.09-1029/1009)
        self.assertEqual(row['rs20_context']['start_date'], data['bars'][9]['date'])

    def test_rs_missing_start_never_shifts(self):
        data = fixture(30)
        del data['bars'][9]
        self.assertIsNone(self.last(data)['rs20'])

    def test_missing_middle_reported(self):
        data = fixture(30)
        del data['bars'][12]
        result = compute(data, 1)
        self.assertIsNotNone(result['snapshots'][0]['rs20'])
        self.assertIn('stock_missing_benchmark_sessions_review_before_signals', result['warnings'])

    def test_short_history_and_exact_ma250_boundary(self):
        self.assertIsNone(self.last(fixture(14))['atr14'])
        self.assertIsNone(self.last(fixture(269))['ma250_change20'])
        self.assertIsNotNone(self.last(fixture(270))['ma250_change20'])

    def test_no_future_leakage(self):
        full = fixture(100)
        cut = copy.deepcopy(full)
        cut['as_of_date'] = full['bars'][79]['date']
        expected = copy.deepcopy(cut)
        expected['bars'] = expected['bars'][:80]
        expected['benchmark'] = expected['benchmark'][:80]
        self.assertEqual(compute(cut), compute(expected))

    def test_zero_and_missing_volume(self):
        data = fixture(30)
        for bar in data['bars']:
            bar['volume'] = 0
        self.assertIsNone(self.last(data)['volume_ratio'])
        data['bars'][-1]['volume'] = None
        self.assertIn('missing_volume', compute(data)['warnings'])

    def test_duplicate_and_invalid_values(self):
        data = fixture(30)
        data['bars'].append(copy.deepcopy(data['bars'][-1]))
        with self.assertRaises(ValueError):
            compute(data)
        for bad in (-1, float('nan'), float('inf'), True):
            data = fixture(30)
            data['bars'][-1]['close'] = bad
            with self.assertRaises(ValueError):
                compute(data)

    def test_percentile_ties_and_window(self):
        data = fixture(800)
        for bar in data['bars']:
            bar.update(open=10, close=10, high=11, low=9)
        row = self.last(data)
        self.assertEqual(row['bias60_sample_count'], 500)
        self.assertEqual(row['bias60_pct'], 0.5)

    def test_tail_sorted_and_asof_warning(self):
        data = fixture(50)
        data['bars'].reverse()
        self.assertEqual(len(compute(data, 3)['snapshots']), 3)
        data['as_of_date'] = '2026-11-12'
        self.assertIn('stock_latest_date_differs_from_requested_asof', compute(data)['warnings'])


if __name__ == '__main__':
    unittest.main()
