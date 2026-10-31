import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { pcmUdpArgs, TEST_TONE_UDP_ARGS } from '../src/ffmpeg.ts';
import { startUdpVoice } from '../src/udp.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const noFfmpeg = !hasFfmpeg && 'ffmpeg absent';

// a fake talkd: records every datagram with its arrival time
async function fakeTalkd() {
    const socket = dgram.createSocket('udp4');
    await new Promise<void>(r => socket.bind(0, '127.0.0.1', r));
    const packets: { data: Buffer, at: number }[] = [];
    socket.on('message', data => packets.push({ data, at: Date.now() }));
    return { port: socket.address().port, packets, close: () => socket.close() };
}

function voice(port: number, inputArguments = TEST_TONE_UDP_ARGS, ffmpegPath = 'ffmpeg') {
    const logs: string[] = [];
    const s = startUdpVoice({ host: '127.0.0.1', port, inputArguments, ffmpegPath, log: m => logs.push(m) });
    return { ...s, logs };
}

// largest absolute sample of a s16le packet
function peak(p: Buffer): number {
    let max = 0;
    for (let i = 0; i + 1 < p.length; i += 2) max = Math.max(max, Math.abs(p.readInt16LE(i)));
    return max;
}

test('arguments: s16le 16 kHz mono, 640-byte datagrams to the target', () => {
    const args = pcmUdpArgs(['-i', 'x'], '192.0.2.10', 1986);
    const i = args.indexOf('-i');
    assert.deepEqual(args.slice(i, i + 2), ['-i', 'x']);
    assert.deepEqual(args.slice(-14), [
        '-vn', '-sn', '-dn', '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', '-af', 'aresample=16000,asetnsamples=n=320', '-f', 's16le',
        'udp://192.0.2.10:1986?pkt_size=640',
    ]);
});

test('test tone -> about 100 datagrams of 640 bytes (20 ms each), beeps and silence', { skip: noFfmpeg }, async () => {
    const talkd = await fakeTalkd();
    const s = voice(talkd.port);
    await s.ready;
    await s.stopped; // ffmpeg ends after 2 s
    await new Promise(r => setTimeout(r, 100));
    talkd.close();

    const sizes = talkd.packets.map(p => p.data.length);
    // 2 s of tone = 100 frames of 20 ms; the resampler delay may cost the last one
    assert.ok(talkd.packets.length >= 98 && talkd.packets.length <= 101, `datagrams: ${talkd.packets.length}`);
    assert.ok(sizes.every(n => n === 640), `sizes: ${[...new Set(sizes)].join(', ')}`);
    // arealtime: real time from the first datagram, no initial burst (talkd keeps 200 ms at most)
    const span = talkd.packets.at(-1)!.at - talkd.packets[0].at;
    assert.ok(span > 1700 && span < 2500, `span ${span} ms`);
    const first10 = talkd.packets[9].at - talkd.packets[0].at;
    assert.ok(first10 > 120, `first 10 datagrams in ${first10} ms: burst`);
    const peaks = talkd.packets.map(p => peak(p.data));
    assert.ok(Math.max(...peaks) > 2000, `loud beeps (peak ${Math.max(...peaks)}, the lavfi sine is at 1/8 of full scale)`);
    assert.ok(Math.min(...peaks) < 100, 'silent gaps');
    assert.ok(!s.logs.some(m => m.startsWith('ffmpeg:')), s.logs.join('\n'));
});

test('stop kills ffmpeg at once: no datagram afterwards', { skip: noFfmpeg }, async () => {
    const talkd = await fakeTalkd();
    const long = ['-re', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30'];
    const s = voice(talkd.port, long);
    await s.ready;
    await new Promise(r => setTimeout(r, 500));
    s.stop();
    await s.stopped;
    // datagrams already sent when ffmpeg was killed may still be in flight
    await new Promise(r => setTimeout(r, 100));
    const count = talkd.packets.length;
    await new Promise(r => setTimeout(r, 300));
    talkd.close();
    assert.ok(count > 10, `datagrams before stop: ${count}`);
    assert.equal(talkd.packets.length, count, 'nothing after stop');
    assert.ok(s.logs.includes('intercom: arrêt'), s.logs.join('\n'));
});

test('stop is idempotent', { skip: noFfmpeg }, async () => {
    const talkd = await fakeTalkd();
    const s = voice(talkd.port);
    await s.ready;
    s.stop();
    s.stop();
    await s.stopped;
    talkd.close();
    assert.equal(s.logs.filter(m => m === 'intercom: arrêt').length, 1);
});

test('ffmpeg not found: ready rejects and the session stops', async () => {
    const talkd = await fakeTalkd();
    const s = voice(talkd.port, TEST_TONE_UDP_ARGS, '/nonexistent/ffmpeg');
    await assert.rejects(s.ready, /ENOENT/);
    await s.stopped;
    talkd.close();
});

test('a dropped session never leaves an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const talkd = await fakeTalkd();
    voice(talkd.port, TEST_TONE_UDP_ARGS, '/nonexistent/ffmpeg'); // ready never awaited
    await new Promise(r => setTimeout(r, 300));
    process.off('unhandledRejection', onUnhandled);
    talkd.close();
    assert.deepEqual(unhandled, []);
});
