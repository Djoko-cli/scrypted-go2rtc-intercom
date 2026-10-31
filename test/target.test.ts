import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTarget } from '../src/target.ts';

test('rtsp:// stays a go2rtc backchannel', () => {
    const url = 'rtsp://127.0.0.1:8554/cam?backchannel=1';
    assert.deepEqual(parseTarget(url), { kind: 'rtsp', url });
});

test('udp://host:port is a raw PCM target (talkd)', () => {
    assert.deepEqual(parseTarget('udp://192.0.2.10:1986'), { kind: 'udp', host: '192.0.2.10', port: 1986 });
    assert.deepEqual(parseTarget('udp://192.0.2.10:1986/'), { kind: 'udp', host: '192.0.2.10', port: 1986 });
    assert.deepEqual(parseTarget('udp://mac.local:1986'), { kind: 'udp', host: 'mac.local', port: 1986 });
    assert.deepEqual(parseTarget('udp://[fd00::1]:1986'), { kind: 'udp', host: '[fd00::1]', port: 1986 });
});

test('invalid udp:// targets are refused with a message', () => {
    for (const [url, why] of [
        ['udp://192.0.2.10', /port/],
        ['udp://192.0.2.10:0', /port/],
        ['udp://192.0.2.10:70000', /invalide/],
        ['udp://user:pass@192.0.2.10:1986', /identifiants/],
        ['udp://192.0.2.10:1986/talk', /chemin/],
        ['udp://192.0.2.10:1986?pkt_size=320', /paramètre/],
        ['udp://192.0.2.10:1986#x', /paramètre/],
        ['udp://:1986', /invalide|hôte/],
        ['udp://192.0.2.10:1986 ', /espace/],
    ] as const) {
        assert.throws(() => parseTarget(url), why, url);
    }
});

test('other schemes are refused', () => {
    assert.throws(() => parseTarget('http://192.0.2.10:1986'), /rtsp:\/\/ ou udp:\/\//);
    assert.throws(() => parseTarget('nonsense'), /invalide/);
});

test('rtsp:// keeps its own checks', () => {
    assert.throws(() => parseTarget('rtsp://user:pass@127.0.0.1:8554/cam'), /identifiants/);
});
