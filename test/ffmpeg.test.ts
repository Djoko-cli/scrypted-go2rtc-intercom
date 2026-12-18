import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { eldRtpArgs, opusRtpArgs, TEST_TONE_ARGS } from '../src/ffmpeg.ts';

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

// AAC-ELD for the cameras without Opus: 16 kHz mono, frames of 480 samples (-frame_length, 512 without it),
// a global header (libfdk_aac refuses RTP without it), one frame per RTP packet (-muxdelay 0: ffmpeg groups
// up to 0.7 s of frames otherwise), and the bitrate asked (libfdk_aac adds SBR below 28 kbit/s)
test('eldRtpArgs: AAC-ELD 16 kHz mono in frames of 480, one frame per packet, at the bitrate asked', () => {
    assert.deepEqual(eldRtpArgs(['-re', '-i', 'x'], 0, 1234, 5004, 32), [
        '-hide_banner', '-loglevel', 'error',
        '-fflags', '+nobuffer', '-flags', 'low_delay', '-analyzeduration', '0', '-probesize', '32',
        '-re', '-i', 'x',
        '-vn', '-sn', '-dn',
        '-acodec', 'libfdk_aac', '-profile:a', 'aac_eld', '-ar', '16000', '-ac', '1',
        '-frame_length', '480', '-flags', '+global_header', '-b:a', '32k',
        '-payload_type', '0', '-ssrc', '1234', '-muxdelay', '0',
        '-f', 'rtp', 'rtp://127.0.0.1:5004?pkt_size=1200',
    ]);
    const args = eldRtpArgs([], 0, 1, 2, 24);
    assert.equal(args[args.indexOf('-b:a') + 1], '24k');
});
