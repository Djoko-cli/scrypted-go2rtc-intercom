import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { TEST_TONE_ARGS } from '../src/ffmpeg.ts';
import { startBackchannel } from '../src/session.ts';
import { fakeGo2rtc } from './fake-go2rtc.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const noFfmpeg = !hasFfmpeg && 'ffmpeg absent';

function session(port: number, inputArguments = TEST_TONE_ARGS, ffmpegPath = 'ffmpeg') {
    const logs: string[] = [];
    const s = startBackchannel({ url: `rtsp://127.0.0.1:${port}/cam?backchannel=1`, inputArguments, ffmpegPath, log: m => logs.push(m) });
    return { ...s, logs };
}

test('relays the whole test tone, then TEARDOWN', { skip: noFfmpeg }, async () => {
    const srv = await fakeGo2rtc();
    const s = session(srv.port);
    await s.ready;
    await s.stopped; // ffmpeg ends after 2 s, then the drain delay
    const got = await srv.received;

    assert.deepEqual(got.errors, []);
    assert.deepEqual(got.methods, ['OPTIONS', 'DESCRIBE', 'SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(got.setupUrl, `rtsp://127.0.0.1:${srv.port}/cam?backchannel=1/trackID=2`);
    assert.equal(got.frames.length, 100, 'no packet lost at the end');
    assert.ok(got.frames.every(f => f[1] === 4 && (f[5] & 0x7f) === 98));
    srv.close();
});

test('stop during the handshake aborts it before ffmpeg', async () => {
    const srv = await fakeGo2rtc({ setupDelayMs: 3000 });
    const s = session(srv.port);
    const t0 = Date.now();
    setTimeout(s.stop, 200);
    await assert.rejects(s.ready);
    assert.ok(Date.now() - t0 < 1000, 'ready rejected at once');
    assert.ok(!s.logs.some(m => m.includes('lancement de ffmpeg')), s.logs.join('\n'));
    const got = await srv.received;
    assert.ok(!got.methods.includes('PLAY'));
    srv.close();
});

test('ffmpeg not found: ready rejects and the session stops', async () => {
    const srv = await fakeGo2rtc();
    const s = session(srv.port, TEST_TONE_ARGS, '/nonexistent/ffmpeg');
    await assert.rejects(s.ready, /ENOENT/);
    await s.stopped;
    const got = await srv.received;
    assert.equal(got.methods.at(-1), 'TEARDOWN');
    srv.close();
});

test('go2rtc drops the connection: ffmpeg is killed and the session stops', { skip: noFfmpeg }, async () => {
    const srv = await fakeGo2rtc({ closeAfterPlayMs: 500 });
    const long = ['-re', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30'];
    const s = session(srv.port, long);
    await s.ready;
    const t0 = Date.now();
    await s.stopped;
    assert.ok(Date.now() - t0 < 2000, 'stopped soon after the drop');
    const got = await srv.received;
    assert.ok(got.frames.length > 5 && got.frames.length < 60, `frames ${got.frames.length}`);
    srv.close();
});

test('stop is idempotent', { skip: noFfmpeg }, async () => {
    const srv = await fakeGo2rtc();
    const s = session(srv.port);
    await s.ready;
    s.stop();
    s.stop();
    await s.stopped;
    assert.equal(s.logs.filter(m => m === 'intercom: arrêt').length, 1);
    srv.close();
});

test('a dropped session never leaves an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const srv = await fakeGo2rtc();
    const s = session(srv.port);
    s.stop(); // superseded at once, nobody awaits ready
    await s.stopped;
    await new Promise(r => setTimeout(r, 300));
    process.off('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandled, []);
    srv.close();
});

test('stop during the UDP bind: ready rejects instead of hanging', async () => {
    const srv = await fakeGo2rtc();
    let s: ReturnType<typeof session>;
    const bind = dgram.Socket.prototype.bind;
    // stop() lands right after bind() is called, before its callback
    dgram.Socket.prototype.bind = function (this: dgram.Socket, ...args: any[]) {
        const r = (bind as any).apply(this, args);
        s.stop();
        return r;
    } as any;
    try {
        s = session(srv.port);
        const outcome = await Promise.race([
            s.ready.then(() => 'resolved', () => 'rejected'),
            new Promise(r => setTimeout(() => r('pending'), 2000)),
        ]);
        assert.equal(outcome, 'rejected');
    } finally {
        dgram.Socket.prototype.bind = bind;
        srv.close();
    }
});

test('picks the sendonly audio track that offers Opus', { skip: noFfmpeg }, async () => {
    const sdp = [
        'v=0', 'm=video 0 RTP/AVP 96', 'a=rtpmap:96 H264/90000', 'a=control:trackID=0', 'a=recvonly',
        'm=audio 0 RTP/AVP 8', 'a=rtpmap:8 PCMA/8000', 'a=control:trackID=1', 'a=sendonly',
        'm=audio 0 RTP/AVP 0', 'a=rtpmap:0 OPUS/48000/2', 'a=control:trackID=2', 'a=sendonly', '',
    ].join('\r\n');
    const srv = await fakeGo2rtc({ sdp });
    const s = session(srv.port);
    await s.ready;
    s.stop();
    const got = await srv.received;
    assert.ok(got.setupUrl.endsWith('/trackID=2'), got.setupUrl);
    assert.ok(s.logs.some(m => m.includes('PT 0')), s.logs.join('\n'));
    srv.close();
});

const FAKE_FFMPEG = fileURLToPath(new URL('./fake-ffmpeg.mjs', import.meta.url));

// go2rtc's answer for a HomeKit camera without Opus (Aqara G4): the backchannel is AAC-ELD 16 kHz,
// written MPEG4-GENERIC, payload type 0, no fmtp
const ELD_SDP = [
    'v=0', 'm=video 0 RTP/AVP 96', 'a=rtpmap:96 H264/90000', 'a=control:trackID=0', 'a=recvonly',
    'm=audio 0 RTP/AVP 97', 'a=rtpmap:97 MPEG4-GENERIC/16000/1', 'a=control:trackID=1', 'a=recvonly',
    'm=audio 0 RTP/AVP 0', 'a=rtpmap:0 MPEG4-GENERIC/16000/1', 'a=control:trackID=2', 'a=sendonly', '',
].join('\r\n');

test('AAC-ELD: picks MPEG4-GENERIC/16000, runs the ffmpeg given with the AAC-ELD arguments, relays its packets', async () => {
    const argsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'intercom-eld-')), 'args.json');
    process.env.FAKE_FFMPEG_ARGS = argsFile;
    try {
        const srv = await fakeGo2rtc({ sdp: ELD_SDP });
        const logs: string[] = [];
        const s = startBackchannel({
            url: `rtsp://127.0.0.1:${srv.port}/cam?backchannel=1`, inputArguments: TEST_TONE_ARGS, ffmpegPath: FAKE_FFMPEG,
            encoder: 'aac-eld', eldBitrateKbps: 32, log: m => logs.push(m),
        });
        await s.ready;
        await s.stopped; // the fake ffmpeg sends 5 packets, then exits
        const got = await srv.received;
        srv.close();

        assert.deepEqual(got.errors, []);
        assert.ok(got.setupUrl.endsWith('/trackID=2'), got.setupUrl);
        assert.equal(got.frames.length, 5);
        assert.ok(got.frames.every(f => f[1] === 4 && (f[5] & 0x7f) === 0), 'interleaved channel 4, payload type 0');

        const args: string[] = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
        assert.equal(args[args.indexOf('-acodec') + 1], 'libfdk_aac');
        assert.equal(args[args.indexOf('-profile:a') + 1], 'aac_eld');
        assert.equal(args[args.indexOf('-b:a') + 1], '32k');
        assert.equal(args[args.indexOf('-payload_type') + 1], '0');
        assert.ok(logs.some(m => m.includes('PT 0') && m.includes('AAC-ELD')), logs.join('\n'));
    } finally {
        delete process.env.FAKE_FFMPEG_ARGS;
    }
});

test('AAC-ELD: a backchannel without MPEG4-GENERIC at 16 kHz is refused, with what it offers', async () => {
    const at48k = ELD_SDP.replace('a=rtpmap:0 MPEG4-GENERIC/16000/1', 'a=rtpmap:0 MPEG4-GENERIC/48000/1');
    for (const [sdp, offered] of [[undefined, 'opus'], [at48k, 'mpeg4-generic']] as [string | undefined, string][]) {
        const srv = await fakeGo2rtc({ sdp });
        const s = startBackchannel({
            url: `rtsp://127.0.0.1:${srv.port}/cam?backchannel=1`, inputArguments: TEST_TONE_ARGS, ffmpegPath: FAKE_FFMPEG,
            encoder: 'aac-eld', log: () => { },
        });
        await assert.rejects(s.ready, (e: Error) => /AAC-ELD 16 kHz/.test(e.message) && e.message.includes(offered));
        await s.stopped;
        srv.close();
    }
});
