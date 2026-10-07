import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { opusRtpArgs, TEST_TONE_ARGS } from '../src/ffmpeg.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

// Runs the real argument list with the local ffmpeg: the test tone must give RTP Opus,
// 20 ms per packet (960 ticks at 48 kHz), with the requested payload type and SSRC.
test('test tone -> RTP Opus 20 ms', { skip: !hasFfmpeg && 'ffmpeg absent' }, async () => {
    const socket = dgram.createSocket('udp4');
    await new Promise<void>(r => socket.bind(0, '127.0.0.1', r));
    const packets: Buffer[] = [];
    socket.on('message', p => packets.push(p));

    const ssrc = 0x7ffffffe; // upper bound of what session.ts generates
    const ffmpeg = spawn('ffmpeg', opusRtpArgs(TEST_TONE_ARGS, 98, ssrc, socket.address().port), { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    ffmpeg.stderr.on('data', d => stderr += d);
    const code = await new Promise(r => ffmpeg.on('exit', r));
    await new Promise(r => setTimeout(r, 100));
    socket.close();

    assert.equal(code, 0, stderr);
    assert.equal(stderr.trim(), '');
    assert.ok(packets.length >= 95 && packets.length <= 105, `packets: ${packets.length}`);

    for (let i = 0; i < packets.length; i++) {
        const p = packets[i];
        assert.equal(p[0] >> 6, 2);
        assert.equal(p[1] & 0x7f, 98);
        assert.equal(p.readUInt32BE(8), ssrc);
        if (i > 0) assert.equal((p.readUInt32BE(4) - packets[i - 1].readUInt32BE(4)) >>> 0, 960);
        assert.equal(p[12] & 0x03, 0, 'one Opus frame per packet');
    }

    // beeps: loud and silent packets alternate (silence encodes much smaller)
    const sizes = packets.map(p => p.length);
    assert.ok(Math.max(...sizes) > 2 * Math.min(...sizes), `sizes ${Math.min(...sizes)}..${Math.max(...sizes)}`);
});
