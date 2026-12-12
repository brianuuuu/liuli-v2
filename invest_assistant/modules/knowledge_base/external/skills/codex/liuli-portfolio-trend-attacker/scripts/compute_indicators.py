#!/usr/bin/env python3
"""Deterministic indicators only; no network, trading gates or recommendations."""
import argparse
import json
import math
from datetime import date
from pathlib import Path
from statistics import fmean


def valid_date(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError('date must be YYYY-MM-DD')
    return value


def number(value, field, positive=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f'{field} must be a number')
    if not math.isfinite(value) or value < 0 or (positive and value == 0):
        raise ValueError(f'invalid {field}')
    return float(value)


def clean(rows, asof, full):
    out, seen = [], set()
    for row in rows:
        day = valid_date(row['date'])
        if day in seen:
            raise ValueError(f'duplicate date: {day}')
        seen.add(day)
        if day > asof:
            continue
        item = {'date': day, 'close': number(row['close'], 'close', True)}
        if full:
            for key in ('open', 'high', 'low'):
                item[key] = number(row[key], key, True)
            vol = row.get('volume')
            item['volume'] = None if vol is None else number(vol, 'volume')
            if not (item['low'] <= min(item['open'], item['close'])
                    <= max(item['open'], item['close']) <= item['high']):
                raise ValueError(f'inconsistent OHLC: {day}')
        out.append(item)
    return sorted(out, key=lambda x: x['date'])


def average(values, end, count):
    if end + 1 < count:
        return None
    window = values[end-count+1:end+1]
    return None if len(window) != count or any(v is None for v in window) else fmean(window)


def ratio(value, denominator):
    return None if value is None or denominator is None or denominator == 0 else value / denominator


def compute(payload, tail=3):
    if payload.get('price_basis') not in ('qfq', 'index'):
        raise ValueError('price_basis must be verified qfq or index')
    if tail < 1:
        raise ValueError('tail must be positive')
    asof = valid_date(payload['as_of_date'])
    bars = clean(payload['bars'], asof, True)
    bench = clean(payload.get('benchmark', []), asof, False)
    if not bars:
        raise ValueError('no bars on or before as_of_date')
    close = [r['close'] for r in bars]
    vol = [r['volume'] for r in bars]
    stock_by_date = {r['date']: r for r in bars}
    bench_pos = {r['date']: i for i, r in enumerate(bench)}
    mas = {n: [average(close, i, n) for i in range(len(bars))]
           for n in (5, 10, 20, 60, 250)}
    tr = [None] + [max(bars[i]['high']-bars[i]['low'],
                       abs(bars[i]['high']-close[i-1]),
                       abs(bars[i]['low']-close[i-1])) for i in range(1, len(bars))]
    bias60 = [None if ma is None else c/ma-1 for c, ma in zip(close, mas[60])]

    def returns(day, n):
        pos = bench_pos.get(day)
        if pos is None or pos < n:
            return {'rs': None, 'stock_return': None, 'benchmark_return': None,
                    'start_date': None, 'missing_stock_dates': []}
        start = bench[pos-n]['date']
        missing = [r['date'] for r in bench[pos-n:pos+1] if r['date'] not in stock_by_date]
        base = stock_by_date.get(start)
        br = bench[pos]['close']/bench[pos-n]['close']-1
        sr = None if base is None else stock_by_date[day]['close']/base['close']-1
        return {'rs': None if sr is None else sr-br, 'stock_return': sr,
                'benchmark_return': br, 'start_date': start, 'missing_stock_dates': missing}

    snapshots = []
    for i in range(max(0, len(bars)-tail), len(bars)):
        c, day = close[i], bars[i]['date']
        samples = [v for v in bias60[:i+1] if v is not None][-500:]
        pct = None
        if len(samples) >= 2:
            x = bias60[i]
            pct = (sum(v < x for v in samples)+(sum(v == x for v in samples)-1)/2)/(len(samples)-1)
        r5, r20 = returns(day, 5), returns(day, 20)
        ma250_lag = mas[250][i-20] if i >= 20 else None
        ma20_lag5 = mas[20][i-5] if i >= 5 else None
        atr = average(tr, i, 14)
        maxclose = max(close[i-19:i+1]) if i >= 19 else None
        row = {'date': day, 'close': c, 'bar_count': i+1}
        row.update({f'ma{n}': mas[n][i] for n in mas})
        row.update({
            'ma20_lag5': ma20_lag5,
            'ma20_lag1': mas[20][i-1] if i else None,
            'ma250_change20': None if ma250_lag is None else mas[250][i]/ma250_lag-1,
            'bias20': None if mas[20][i] is None else c/mas[20][i]-1,
            'bias60': bias60[i], 'bias60_pct': pct, 'bias60_sample_count': len(samples),
            'previous10_close_high': max(close[i-10:i]) if i >= 10 else None,
            'previous20_high': max(r['high'] for r in bars[i-20:i]) if i >= 20 else None,
            'volume_ratio': ratio(vol[i], average(vol, i-1, 20)),
            'volume_ratio5': ratio(vol[i], average(vol, i-1, 5)),
            'recent5_volume_vs_prior5': ratio(average(vol, i, 5), average(vol, i-5, 5)),
            'atr14': atr, 'rs5': r5['rs'], 'rs20': r20['rs'],
            'return5': r5['stock_return'], 'return20': r20['stock_return'],
            'rs5_context': r5, 'rs20_context': r20,
            'close20_high': maxclose,
            'drawdown_from_close20_high': None if maxclose is None else c/maxclose-1,
            'distance_ma20_atr': None if mas[20][i] is None else ratio(c-mas[20][i], atr),
        })
        snapshots.append(row)
    warnings = []
    if bars[-1]['date'] != asof:
        warnings.append('stock_latest_date_differs_from_requested_asof')
    if not bench or bench[-1]['date'] != asof:
        warnings.append('benchmark_missing_or_not_current')
    if any(r['volume'] is None for r in bars):
        warnings.append('missing_volume')
    if any(r['volume'] == 0 for r in bars):
        warnings.append('zero_volume_requires_suspension_or_data_review')
    if any(s['rs20_context']['missing_stock_dates'] for s in snapshots):
        warnings.append('stock_missing_benchmark_sessions_review_before_signals')
    return {'requested_as_of_date': asof, 'data_as_of_date': bars[-1]['date'],
            'price_basis': payload['price_basis'], 'bar_count': len(bars),
            'benchmark_count': len(bench), 'warnings': warnings, 'snapshots': snapshots}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True)
    parser.add_argument('--output')
    parser.add_argument('--tail', type=int, default=3)
    args = parser.parse_args()
    result = compute(json.loads(Path(args.input).read_text(encoding='utf-8')), args.tail)
    output = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
    if args.output:
        Path(args.output).write_text(output, encoding='utf-8')
    else:
        print(output, end='')


if __name__ == '__main__':
    main()
